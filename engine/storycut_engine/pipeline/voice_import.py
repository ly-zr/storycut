"""Importing a ready voice-over (ADR 0074).

`voice.import` takes one audio file the user recorded or made elsewhere, recognizes it with
word timings and cuts it into one file per paragraph, so the rest of StoryCut (storyboard,
subtitles, assembly) works as with generated voice-over.

- With the script's paragraphs, the recognized words are matched to the whole script text
  (`align_words`): each paragraph gets the audio from its first to its last word.
- Without them, the paragraphs are made from the recognized text: sentences grouped into
  paragraphs of 40-90 words, broken at pauses.

Cuts fall in the middle of the silence between paragraphs, so no breath is cut short.
The web engine mirrors this in app/src/web/pipeline/voiceImport.ts.
"""

from __future__ import annotations

import asyncio
import itertools
import re
import subprocess
import wave
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..ffmpeg import find_tool
from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..proc import NO_WINDOW
from ..providers.stt import RecognizedWord, SttProvider
from .align import _WORD, align_words, audio_path
from .voice import project_folder

IMPORT_DIR = "generated/voice/imported"
MIN_WORDS = 40
MAX_WORDS = 90
PAUSE_US = 700_000
_SENTENCE_END = re.compile(r"[.!?…][\"'»”)]*$")


class ImportParagraph(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    text: str = Field(min_length=1, max_length=5000)


class VoiceImportParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    path: str = Field(min_length=1)
    language: str = Field(pattern=r"^(en|ru|es|de)$")
    paragraphs: list[ImportParagraph] = Field(default_factory=list, max_length=5000)


def paragraphs_from_words(recognized: list[RecognizedWord]) -> list[list[RecognizedWord]]:
    """Recognized words grouped into paragraphs: whole sentences, 40-90 words, broken at pauses."""
    sentences: list[list[RecognizedWord]] = [[]]
    for word in recognized:
        sentences[-1].append(word)
        if _SENTENCE_END.search(word.text):
            sentences.append([])
    sentences = [s for s in sentences if s]
    paragraphs: list[list[RecognizedWord]] = []
    current: list[RecognizedWord] = []
    for index, sentence in enumerate(sentences):
        current.extend(sentence)
        following = sentences[index + 1] if index + 1 < len(sentences) else None
        if following is None:
            break
        pause = following[0].start_us - sentence[-1].end_us
        long_enough = len(current) >= MIN_WORDS and pause >= PAUSE_US
        if long_enough or (
            len(current) + len(following) > MAX_WORDS and len(current) >= MIN_WORDS / 2
        ):
            paragraphs.append(current)
            current = []
    if current:
        paragraphs.append(current)
    return paragraphs


def plan_parts(
    recognized: list[RecognizedWord],
    paragraphs: list[ImportParagraph],
    duration_us: int,
) -> list[dict[str, Any]]:
    """Paragraph texts with their audio spans [start, end) and word timings from the span start."""
    if not recognized:
        raise ValueError("no speech was recognized in the audio")
    spans: list[tuple[str | None, str, list[dict[str, Any]], float]] = []
    if paragraphs:
        texts = [p.text for p in paragraphs]
        owners = [i for i, text in enumerate(texts) for _ in _WORD.findall(text)]
        words, match = align_words("\n".join(texts), recognized)
        grouped: list[list[dict[str, Any]]] = [[] for _ in texts]
        for owner, word in zip(owners, words, strict=True):
            grouped[owner].append(word)
        spans = [(p.id, p.text, grouped[i], match) for i, p in enumerate(paragraphs)]
    else:
        for group in paragraphs_from_words(recognized):
            text = " ".join(w.text for w in group).strip()
            timed = [{"text": w.text, "start_us": w.start_us, "end_us": w.end_us} for w in group]
            spans.append((None, text, timed, 1.0))
    end_of_audio = max(duration_us, recognized[-1].end_us)
    # Cut points: the middle of the silence between one paragraph's last word and the next's first.
    cuts = [0]
    for (_, _, before, _), (_, _, after, _) in itertools.pairwise(spans):
        last = before[-1]["end_us"] if before else cuts[-1]
        first = after[0]["start_us"] if after else last
        cuts.append(max(cuts[-1], (last + max(last, first)) // 2))
    cuts.append(end_of_audio)
    parts: list[dict[str, Any]] = []
    for index, (pid, text, words, match) in enumerate(spans):
        start, end = cuts[index], max(cuts[index], cuts[index + 1])
        relative = [
            {
                "text": w["text"],
                "start_us": min(max(0, w["start_us"] - start), end - start),
                "end_us": min(max(0, w["end_us"] - start), end - start),
            }
            for w in words
        ]
        parts.append(
            {
                "id": pid,
                "text": text,
                "start_us": start,
                "end_us": end,
                "words": relative,
                "match": round(match, 3),
            }
        )
    return parts


def _probe_duration_us(ffmpeg: Path, path: Path) -> int:
    """The audio's duration from FFmpeg's banner (no ffprobe needed)."""
    result = subprocess.run(
        [str(ffmpeg), "-hide_banner", "-i", str(path)],
        capture_output=True,
        text=True,
        timeout=60,
        creationflags=NO_WINDOW,
    )
    found = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", result.stderr)
    if not found:
        return 0
    h, m, s = found.groups()
    return round((int(h) * 3600 + int(m) * 60 + float(s)) * 1_000_000)


def cut_audio(
    ffmpeg: Path, source: Path, cuts_us: list[int], out_dir: Path, stem: str
) -> list[Path]:
    """Cuts the audio at `cuts_us` (inner points) into WAV files, in one FFmpeg process."""
    out_dir.mkdir(parents=True, exist_ok=True)
    pattern = out_dir / f"{stem}_%04d.wav"
    command = [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-i", str(source), "-vn"]
    command += ["-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le"]
    if cuts_us:
        times = ",".join(f"{t / 1_000_000:.6f}" for t in cuts_us)
        command += ["-f", "segment", "-segment_times", times, "-reset_timestamps", "1"]
    else:
        command += ["-f", "segment", "-segment_time", "999999"]
    command.append(str(pattern))
    result = subprocess.run(
        command, capture_output=True, text=True, timeout=3600, creationflags=NO_WINDOW
    )
    if result.returncode != 0:
        raise ValueError(f"FFmpeg could not cut the audio: {result.stderr[-500:]}")
    return sorted(out_dir.glob(f"{stem}_*.wav"))


def _wav_duration_us(path: Path) -> int:
    with wave.open(str(path)) as audio:
        return round(audio.getnframes() * 1_000_000 / audio.getframerate())


def settle_parts(parts: list[dict[str, Any]], paths: list[str], files: list[Path]) -> None:
    """The segment muxer cuts at packet boundaries, not exactly at the asked times: each part
    gets its file's real span, and its word times move by the difference."""
    at = 0
    for part, path, file in zip(parts, paths, files, strict=False):
        duration = _wav_duration_us(file)
        shift = part["start_us"] - at
        part["words"] = [
            {
                "text": w["text"],
                "start_us": min(max(0, w["start_us"] + shift), duration),
                "end_us": min(max(0, w["end_us"] + shift), duration),
            }
            for w in part["words"]
        ]
        part.update(path=path, start_us=at, end_us=at + duration, duration_us=duration)
        at += duration


def make_import_handler(stt: SttProvider, ffmpeg_dir: Path | None) -> Any:
    async def run(ctx: JobContext) -> dict[str, Any]:
        params = VoiceImportParams(**ctx.params)
        folder = project_folder(params.directory)
        source = audio_path(folder, params.path)
        ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
        if ffmpeg is None:
            raise ValueError("FFmpeg is not found: it is needed to cut the voice-over")
        reason = stt.unavailable_reason()
        if reason:
            raise ValueError(reason)
        duration_us = await asyncio.to_thread(_probe_duration_us, ffmpeg, source)

        def progress(fraction: float, message: str) -> None:
            ctx.progress(0.85 * fraction, message)

        prompt = " ".join(p.text for p in params.paragraphs)[:800] or None
        recognized = await stt.transcribe(source, params.language, prompt=prompt, progress=progress)
        ctx.check_cancelled()
        parts = plan_parts(recognized, params.paragraphs, duration_us)
        ctx.progress(0.9, f"{len(parts)} paragraph(s)")
        stem = re.sub(r"[^A-Za-z0-9_-]", "_", ctx.job_id)[:40]
        files = await asyncio.to_thread(
            cut_audio,
            ffmpeg,
            source,
            [p["start_us"] for p in parts[1:]],
            folder / IMPORT_DIR,
            stem,
        )
        if len(files) < len(parts):
            raise ValueError(f"FFmpeg made {len(files)} file(s) for {len(parts)} paragraph(s)")
        settle_parts(parts, [file.relative_to(folder).as_posix() for file in files], files)
        ctx.progress(1.0, f"{len(parts)} paragraph(s)")
        return {"duration_us": parts[-1]["end_us"], "parts": parts}

    return run


def register_voice_import(queue: JobQueue, stt: SttProvider, ffmpeg_dir: Path | None) -> None:
    # Whisper may sit on the GPU: one model at a time (docs/architecture.md).
    queue.register("voice.import", make_import_handler(stt, ffmpeg_dir), JobPool.GPU)
