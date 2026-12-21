"""Word timings of the voice-over (after step 5).

`voice.align` runs speech recognition over voice fragments and maps the recognized words onto
the fragment text as written in the script. The script keeps its own spelling, punctuation and
numbers ("1453" stays "1453" even if the voice said it in words); recognition only supplies
times. Script words the recognizer missed or heard differently get times interpolated from
their neighbours, so every script word has a timing (ADR 0005).
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..providers.stt import RecognizedWord, SttProvider
from .voice import project_folder

_WORD = re.compile(r"\S+")
_NOT_WORD = re.compile(r"[\W_]+", re.UNICODE)


def normalize(word: str) -> str:
    # Cyrillic yo and ye are the same letter for matching.
    return _NOT_WORD.sub("", word.lower().replace("\u0451", "\u0435"))


def _spread(words: list[str], start_us: int, end_us: int) -> list[tuple[int, int]]:
    """Splits [start, end] between words in proportion to their length."""
    weights = [max(1, len(normalize(w)) or 1) for w in words]
    total = sum(weights)
    span = max(0, end_us - start_us)
    out: list[tuple[int, int]] = []
    at = start_us
    for index, weight in enumerate(weights):
        nxt = end_us if index == len(words) - 1 else at + round(span * weight / total)
        out.append((at, nxt))
        at = nxt
    return out


def align_words(text: str, recognized: list[RecognizedWord]) -> tuple[list[dict[str, Any]], float]:
    """Timings for every word of `text`; returns the words and the share matched exactly."""
    script = _WORD.findall(text)
    if not script:
        return [], 1.0
    if not recognized:
        return [], 0.0
    keys = [normalize(w) for w in script]
    heard = [normalize(w.text) for w in recognized]
    times: list[tuple[int, int] | None] = [None] * len(script)
    matched = 0
    matcher = SequenceMatcher(None, keys, heard, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(i2 - i1):
                word = recognized[j1 + offset]
                times[i1 + offset] = (word.start_us, word.end_us)
            matched += i2 - i1
        elif tag == "replace":
            spans = _spread(script[i1:i2], recognized[j1].start_us, recognized[j2 - 1].end_us)
            times[i1:i2] = spans
        # "delete" (not heard) is interpolated below; "insert" (heard, not written) is dropped.

    # Fill runs of unheard words between their neighbours' times.
    end_of_audio = recognized[-1].end_us
    index = 0
    while index < len(script):
        if times[index] is not None:
            index += 1
            continue
        run_end = index
        while run_end < len(script) and times[run_end] is None:
            run_end += 1
        before = times[index - 1][1] if index > 0 and times[index - 1] else 0
        after = times[run_end][0] if run_end < len(script) and times[run_end] else end_of_audio
        times[index:run_end] = _spread(script[index:run_end], before, max(before, after))
        index = run_end

    words: list[dict[str, Any]] = []
    last_end = 0
    for word, span in zip(script, times, strict=True):
        assert span is not None
        start = max(span[0], last_end)
        end = max(span[1], start)
        words.append({"text": word, "start_us": start, "end_us": end})
        last_end = end
    return words, matched / len(script)


class AlignItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    path: str = Field(min_length=1)
    # Empty: plain transcription (subtitles of a voice clip without script text, ADR 0126):
    # the recognized words come back as they were heard.
    text: str = Field(default="", max_length=5000)


class AlignParams(BaseModel):
    # The interface also sends what it needs to apply the result (paragraph id, asset ids).
    model_config = ConfigDict(extra="ignore")

    directory: str
    language: str = Field(pattern=r"^(en|ru|es|de)$")
    items: list[AlignItem] = Field(min_length=1, max_length=300)


def audio_path(folder: Path, relative: str) -> Path:
    path = (folder / relative).resolve()
    if not path.is_relative_to(folder):
        raise ValueError(f"path is outside the project: {relative}")
    if not path.is_file():
        raise ValueError(f"audio file not found: {relative}")
    return path


def make_align_handler(stt: SttProvider) -> Any:
    async def align(ctx: JobContext) -> dict[str, Any]:
        params = AlignParams(**ctx.params)
        folder = project_folder(params.directory)
        reason = stt.unavailable_reason()
        if reason:
            raise ValueError(reason)
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        total = len(params.items)
        for index, item in enumerate(params.items):
            if item.id in done:
                continue
            path = audio_path(folder, item.path)

            def progress(fraction: float, message: str, index: int = index) -> None:
                ctx.progress((index + fraction) / total, f"{index + 1}/{total} · {message}")

            progress(0.0, "")
            recognized = await stt.transcribe(
                path, params.language, prompt=item.text or None, progress=progress
            )
            ctx.check_cancelled()
            if item.text.strip():
                words, match = align_words(item.text, recognized)
            else:
                words = [
                    {"text": w.text, "start_us": w.start_us, "end_us": w.end_us}
                    for w in recognized
                    if w.text.strip()
                ]
                match = 1.0
            done[item.id] = {"id": item.id, "words": words, "match": round(match, 3)}
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} fragment(s)")
        return {"items": [done[item.id] for item in params.items]}

    return align


def register_align(queue: JobQueue, stt: SttProvider) -> None:
    # Whisper may sit on the GPU: one model at a time (docs/architecture.md).
    queue.register("voice.align", make_align_handler(stt), JobPool.GPU)
