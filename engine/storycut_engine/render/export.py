"""`render.export`: the timeline of a project as a video file (docs/export.md, ADR 0008).

1. The sound of the whole video is mixed and normalised once (audio.py).
2. The picture is rendered in parts of PART_SECONDS: every part is a separate file encoded
   from frames drawn by the compositor. A part's file name is a hash of everything it shows,
   so a part that did not change is reused, and an interrupted export continues from the
   last finished part.
3. The parts are joined without re-encoding (concat), the sound and chapters are added.
4. On request, the stems: voice, music and effects mixed apart as WAV files (ADR 0067).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import subprocess
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..ffmpeg import find_tool
from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..pipeline.voice import project_folder
from ..proc import NO_WINDOW
from ..project.migrations import migrate
from ..project.schema import Asset, Clip, Project
from ..project.store import PROJECT_FILE
from . import audio, ducking
from . import sounds as graphic_sounds
from .compositor import MainTrackRenderer, RenderError, asset_path, frame_count, frame_time
from .encode import (
    CPU,
    PRESETS,
    Encoder,
    Preset,
    is_nvenc,
    oriented,
    pick_encoder,
    video_args,
)
from .filters import look_of
from .geometry import clip_end
from .gpu import gpu_decode_problem
from .gpu_compose import gpu_compose_problem, gpu_compositor
from .graphics import GraphicsError, GraphicsRenderer, keep_only
from .subtitles import SubtitleRenderer, to_srt

log = logging.getLogger(__name__)

# Bump when the drawing changes, so that cached parts are drawn again.
RENDER_VERSION = 1
PART_SECONDS = 180
CACHE_DIR = "cache/render"
RENDERS_DIR = "renders"
STEMS_DIR = "stems"

Report = Callable[[float, str], None]
Stop = Callable[[], bool]


class ExportParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    # audio_voice / audio_mix: only the sound, as a WAV file (ADR 0098).
    preset: str = Field(
        "youtube_1080p",
        pattern=r"^(youtube_1080p|youtube_1440p|youtube_4k|master|draft_720p|audio_voice|audio_mix)$",
    )
    encoder: str = Field("auto", pattern=r"^(auto|h264_nvenc|libx264)$")
    name: str | None = Field(None, max_length=120)
    # Clip id -> key of the graphics frames the interface drew for this render (ADR 0018).
    graphics: dict[str, str] = Field(default_factory=dict)
    # Clip id -> key of the sound file of a graphic the interface wrote (ADR 0030).
    sounds: dict[str, str] = Field(default_factory=dict)
    # Also write the voice, music and effects as separate WAV files (ADR 0067).
    stems: bool = False
    # File of the audio-only presets (ADR 0098): 24-bit WAV or MP3 320 kbit/s.
    audio_format: str = Field("wav", pattern=r"^(wav|mp3)$")
    # "Fade in and out" (ADR 0091): the video starts from black and ends in black. Off by
    # default: the timeline itself has no fades at its ends any more.
    fade: bool = False


_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(10))}
_RESERVED |= {f"LPT{i}" for i in range(10)}


def _has_video(clips: list[Clip], assets: dict[str, Asset]) -> bool:
    """Whether a clip of the main track is a video (pictures need no video decoding)."""
    return any((a := assets.get(c.asset_id or "")) is not None and a.kind == "video" for c in clips)


def safe_name(title: str) -> str:
    """A file name Windows accepts, made from the project title."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", title)
    name = re.sub(r"\s+", " ", name).strip().strip(".").strip()[:80].strip()
    if not name:
        name = "video"
    if name.upper().split(".")[0] in _RESERVED:
        name = f"_{name}"
    return name


def load_project(folder: Path) -> Project:
    data = json.loads((folder / PROJECT_FILE).read_text(encoding="utf-8"))
    return Project.model_validate(migrate(data))


def main_clips(project: Project) -> list[Clip]:
    clips: list[Clip] = []
    for track in project.timeline.tracks:
        if track.kind == "main_video" and not track.hidden:
            clips.extend(c for c in track.clips if c.asset_id is not None)
    return sorted(clips, key=lambda c: c.start_us)


FADE_IN_US = 500_000
FADE_OUT_US = 1_500_000


def add_end_fades(clips: list[Clip]) -> None:
    """The export option "Fade in and out": the first main clip fades in, the last fades out.

    Same lengths as app/src/web/render/export.ts and the old automatic fades of assembly.
    """
    if not clips:
        return
    first = min(clips, key=lambda c: c.start_us)
    last = max(clips, key=clip_end)
    first.fade_in_us = max(first.fade_in_us, FADE_IN_US)
    last.fade_out_us = max(last.fade_out_us, FADE_OUT_US)


def timeline_duration(project: Project) -> int:
    ends = [clip_end(c) for t in project.timeline.tracks for c in t.clips]
    return max([project.timeline.duration_us, *ends])


def _hash(data: Any) -> str:
    text = json.dumps(data, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:24]


def graphics_of(
    project: Project,
    folder: Path,
    size: tuple[int, int],
    keys: dict[str, str],
    t0: int | None = None,
    t1: int | None = None,
) -> GraphicsRenderer | None:
    """Graphics of the render (between t0 and t1 when given); RenderError when not prepared."""
    window = (t0, t1) if t0 is not None and t1 is not None else None
    try:
        return GraphicsRenderer.of(project, folder, size, keys, window)
    except GraphicsError as exc:
        raise RenderError(str(exc)) from exc


@dataclass
class Part:
    index: int
    first: int  # frames
    last: int
    path: Path


def drawing_key(folder: Path, project: Project, shown: list[Clip], extra: dict[str, Any]) -> str:
    """A hash of everything frames of `shown` clips depend on: the clips, their files and LUTs."""
    files: dict[str, Any] = {}
    for clip in shown:
        asset = project.assets.get(clip.asset_id or "")
        if asset is None:
            continue
        path = asset_path(folder, asset)
        stat = path.stat()
        files[asset.id] = [asset.path, asset.kind, stat.st_size, stat.st_mtime_ns]
        lut = look_of(clip.filters).lut_path
        lut_file = (folder / lut) if lut else None
        if lut and lut_file is not None and lut_file.is_file():
            lut_stat = lut_file.stat()
            files[f"lut:{lut}"] = [lut_stat.st_size, lut_stat.st_mtime_ns]
    key = {
        **extra,
        "version": RENDER_VERSION,
        "clips": [c.model_dump(mode="json") for c in shown],
        "files": files,
    }
    return _hash(key)


def plan_parts(
    folder: Path,
    project: Project,
    clips: list[Clip],
    preset: Preset,
    encoder: Encoder,
    duration_us: int,
    cache: Path,
    subtitles: SubtitleRenderer | None = None,
    graphics: GraphicsRenderer | None = None,
) -> list[Part]:
    fps = project.settings.fps
    frames = frame_count(duration_us, fps)
    step = PART_SECONDS * fps
    parts: list[Part] = []
    for index, first in enumerate(range(0, frames, step)):
        last = min(frames, first + step)
        t0, t1 = frame_time(first, fps), frame_time(last, fps)
        shown = [c for c in clips if c.start_us < t1 and clip_end(c) > t0]
        what = {
            "preset": preset.id,
            "encoder": encoder,
            "fps": fps,
            "size": [preset.width, preset.height],
            "frames": [first, last],
        }
        shown_subtitles = subtitles.key(t0, t1) if subtitles is not None else None
        if shown_subtitles is not None:
            what["subtitles"] = shown_subtitles
        shown_graphics = graphics.key(t0, t1) if graphics is not None else None
        if shown_graphics is not None:
            what["graphics"] = shown_graphics
        key = drawing_key(folder, project, shown, what)
        parts.append(Part(index, first, last, cache / f"part_{key}.{preset.container}"))
    return parts


def _ffmpeg_failed(what: str, log_file: Path) -> RenderError:
    try:
        tail = log_file.read_text("utf-8", "replace").strip()[-600:]
    except OSError:
        tail = ""
    return RenderError(f"{what} failed: {tail}" if tail else f"{what} failed")


def render_part(
    renderer: MainTrackRenderer,
    ffmpeg: Path,
    preset: Preset,
    encoder: Encoder,
    fps: int,
    part: Part,
    on_frame: Callable[[int], None],
    stop: Stop,
) -> None:
    tmp = part.path.with_name(part.path.stem + ".tmp" + part.path.suffix)
    log_file = part.path.with_suffix(".log")
    cmd = [str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y"]
    cmd += ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{preset.width}x{preset.height}"]
    cmd += ["-r", str(fps), "-i", "-", *video_args(preset, encoder, fps), "-an", str(tmp)]
    with open(log_file, "wb") as err:
        proc = subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stderr=err, stdout=subprocess.DEVNULL,
            creationflags=NO_WINDOW,
        )  # fmt: skip
        assert proc.stdin is not None
        try:
            for done, frame in enumerate(renderer.frames(part.first, part.last, stop), 1):
                proc.stdin.write(frame)
                on_frame(done)
            proc.stdin.close()
            code = proc.wait()
        except (BrokenPipeError, OSError) as exc:
            proc.kill()
            proc.wait()
            raise _ffmpeg_failed(f"encoding ({encoder})", log_file) from exc
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    if code != 0:
        raise _ffmpeg_failed(f"encoding ({encoder})", log_file)
    os.replace(tmp, part.path)
    log_file.unlink(missing_ok=True)


def _escape_meta(text: str) -> str:
    return re.sub(r"([=;#\\\n])", r"\\\1", text)


def chapters_metadata(project: Project, duration_us: int) -> str:
    """FFmpeg metadata with the title and the chapter markers (YouTube reads mp4 chapters)."""
    lines = [";FFMETADATA1", f"title={_escape_meta(project.title)}"]
    marks = sorted(
        (m for m in project.timeline.markers if m.kind == "chapter" and m.at_us < duration_us),
        key=lambda m: m.at_us,
    )
    for i, mark in enumerate(marks):
        start = 0 if i == 0 else mark.at_us // 1000
        end = (marks[i + 1].at_us if i + 1 < len(marks) else duration_us) // 1000
        if end <= start:
            continue
        lines += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={start}", f"END={end}"]
        lines.append(f"title={_escape_meta(mark.label or str(i + 1))}")
    return "\n".join(lines) + "\n"


def join_parts(
    ffmpeg: Path, parts: list[Part], sound: Path, meta: Path, duration_us: int, out: Path
) -> None:
    listing = out.with_name(out.stem + ".parts.txt")
    listing.write_text(
        "".join("file '{}'\n".format(p.path.as_posix().replace("'", "'\\''")) for p in parts),
        encoding="utf-8",
    )
    tmp = out.with_name(out.stem + ".tmp" + out.suffix)
    cmd = [str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y"]
    cmd += ["-f", "concat", "-safe", "0", "-i", str(listing), "-i", str(sound), "-i", str(meta)]
    cmd += ["-map", "0:v", "-map", "1:a", "-map_metadata", "2", "-map_chapters", "2"]
    cmd += ["-c", "copy", "-t", f"{duration_us / 1e6:.6f}", "-movflags", "+faststart", str(tmp)]
    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=3600, creationflags=NO_WINDOW
    )
    listing.unlink(missing_ok=True)
    if result.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RenderError(f"joining the parts failed: {result.stderr.strip()[-400:]}")
    try:
        os.replace(tmp, out)
    except PermissionError as exc:
        tmp.unlink(missing_ok=True)
        raise RenderError(
            f"{out.name} is open in another program: close it and export again"
        ) from exc


def export(
    folder: Path,
    params: ExportParams,
    ffmpeg_dir: Path | None,
    report: Report,
    stop: Stop,
) -> dict[str, Any]:
    """The whole export; runs in a worker thread."""
    if params.preset in AUDIO_PRESETS:
        return export_audio(folder, params, ffmpeg_dir, report, stop)
    started = time.monotonic()
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    if ffmpeg is None:
        raise RenderError("FFmpeg was not found")
    ffprobe = find_tool("ffprobe", ffmpeg_dir)
    project = load_project(folder)
    preset = oriented(PRESETS[params.preset], project.settings.resolution)
    fps = project.settings.fps
    duration = timeline_duration(project)
    clips = main_clips(project)
    if duration <= 0 or not clips:
        raise RenderError("the timeline is empty: assemble the video first")
    if params.fade:
        add_end_fades(clips)
    cache = folder / CACHE_DIR
    cache.mkdir(parents=True, exist_ok=True)
    name = safe_name(params.name or project.title)
    out_dir = folder / RENDERS_DIR / name
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{name}{preset.suffix}.{preset.container}"

    size = (preset.width, preset.height)
    subtitles = SubtitleRenderer.of(project, size)
    graphics = graphics_of(project, folder, size, params.graphics)
    # Video clips are decoded and scaled on the GPU where it works (ADR 0121).
    videos = _has_video(clips, project.assets)
    decode_note = gpu_decode_problem(ffmpeg) if videos else None
    gpu = videos and decode_note is None
    # Frames are sampled, faded and mixed on the GPU where PyTorch sees CUDA (ADR 0122).
    compositor = gpu_compositor(size)
    renderer = MainTrackRenderer(
        folder, clips, project.assets, size, fps, ffmpeg, ffprobe,
        subtitles=subtitles, graphics=graphics, gpu=gpu, compositor=compositor,
    )  # fmt: skip
    renderer.check_sources()

    # 1. Sound.
    items = audio.audio_items(project, folder, params.sounds)
    duck = ducking.points(ducking.speech_spans(project.timeline))
    sound_key = _hash(
        {
            "items": [i.key() for i in items],
            "duration": duration,
            "kbps": preset.audio_kbps,
            "pcm": preset.pcm,
            # The curve matters only when something ducks.
            "duck": duck if any(i.duck < 1 for i in items) else [],
        }
    )
    sound = cache / f"audio_{sound_key}.{'wav' if preset.pcm else 'm4a'}"
    # The first loudness pass, kept for the gain of the stems.
    measured_file = cache / f"loudness_{sound_key}.json"
    measured: dict[str, str] | None = None
    if sound.is_file() and measured_file.is_file():
        measured = json.loads(measured_file.read_text(encoding="utf-8")) or None
    elif not measured_file.is_file():
        sound.unlink(missing_ok=True)
    if not sound.is_file():
        mix_file = cache / f"mix_{sound_key}.flac"
        measured = audio.mix(
            ffmpeg,
            folder,
            items,
            duration,
            mix_file,
            lambda f: report(0.06 * f, "audio"),
            stop,
            duck,
        )
        report(0.06, "loudness")
        tmp = sound.with_name(sound.stem + ".tmp" + sound.suffix)
        audio.encode_aac(ffmpeg, mix_file, tmp, preset.audio_kbps, measured, preset.pcm)
        os.replace(tmp, sound)
        measured_file.write_text(json.dumps(measured or {}), encoding="utf-8")
        mix_file.unlink(missing_ok=True)
    report(0.08, "audio")

    # 2. Picture, part by part.
    encoder, encoder_note = pick_encoder(ffmpeg, params.encoder, preset.codec)
    while True:
        parts = plan_parts(
            folder, project, clips, preset, encoder, duration, cache, subtitles, graphics
        )
        total = parts[-1].last
        reused = 0
        try:
            for part in parts:
                if stop():
                    raise RenderError("stopped")
                base = part.first
                label = f"{part.index + 1}/{len(parts)}"
                if part.path.is_file():
                    reused += 1
                    report(0.08 + 0.89 * part.last / total, label)
                    continue

                def on_frame(
                    done: int, base: int = base, label: str = label, total: int = total
                ) -> None:
                    report(0.08 + 0.89 * (base + done) / total, label)

                render_part(renderer, ffmpeg, preset, encoder, fps, part, on_frame, stop)
            break
        except RenderError as exc:
            if not is_nvenc(encoder) or params.encoder == "h264_nvenc" or stop():
                raise
            # NVENC can refuse mid-way (driver, another app holding the encoder): all parts
            # must share one encoder to be joined, so start over on the CPU.
            fallback = CPU[preset.codec]
            log.warning("NVENC failed, rendering with %s instead: %s", fallback, exc)
            encoder, encoder_note = fallback, str(exc)[:300]

    # 3. Joining.
    report(0.97, "joining")
    meta = cache / "chapters.txt"
    meta.write_text(chapters_metadata(project, duration), encoding="utf-8")
    join_parts(ffmpeg, parts, sound, meta, duration, out)
    meta.unlink(missing_ok=True)

    # The subtitles as a file for YouTube, next to the video.
    srt = to_srt(project)
    srt_file = out.with_suffix(".srt")
    if srt:
        srt_file.write_text(srt, encoding="utf-8", newline="\n")
    else:
        srt_file.unlink(missing_ok=True)

    # 4. Stems.
    if params.stems:
        report(0.98, "stems")
    stems = (
        write_stems(ffmpeg, folder, items, duration, duck, measured, out_dir, name, cache, stop)
        if params.stems
        else []
    )

    # Keep the parts of this export (for re-rendering after small edits), drop older ones.
    keep = {p.path.name for p in parts} | {sound.name, measured_file.name}
    for old in cache.iterdir():
        if old.is_file() and old.name not in keep:
            old.unlink(missing_ok=True)
    keep_only(folder, set(graphics.keys.values()) if graphics is not None else set())
    graphic_sounds.keep_only(folder, set(params.sounds.values()))

    return {
        "path": out.relative_to(folder).as_posix(),
        "absolute_path": str(out),
        "preset": preset.id,
        "encoder": encoder,
        "encoder_note": encoder_note,
        "decode": "gpu" if gpu else "cpu",
        "decode_note": decode_note,
        "compose": "gpu" if compositor is not None else "cpu",
        "compose_note": gpu_compose_problem(),
        "duration_us": duration,
        "size_bytes": out.stat().st_size,
        "parts": len(parts),
        "reused_parts": reused,
        "seconds": round(time.monotonic() - started, 1),
        "subtitles_path": srt_file.relative_to(folder).as_posix() if srt else None,
        "stems": [p.relative_to(folder).as_posix() for p in stems],
    }


# Audio-only presets (ADR 0098): the stem of the timeline they keep (None: everything) and the
# suffix of the file name.
AUDIO_PRESETS: dict[str, tuple[str | None, str]] = {
    "audio_voice": ("voice", "_voice"),
    "audio_mix": (None, "_audio"),
}


def export_audio(
    folder: Path,
    params: ExportParams,
    ffmpeg_dir: Path | None,
    report: Report,
    stop: Stop,
) -> dict[str, Any]:
    """Only the sound, for another video editor (ADR 0098).

    A 24-bit WAV or 320 kbit/s MP3 file at 48 kHz, the full length of the timeline (it lines
    up with the picture when placed at 0:00), normalised to -14 LUFS like the video's mix.
    `audio_voice` keeps the voice-over track alone, `audio_mix` everything the video would
    sound like.
    """
    started = time.monotonic()
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    if ffmpeg is None:
        raise RenderError("FFmpeg was not found")
    project = load_project(folder)
    duration = timeline_duration(project)
    if duration <= 0:
        raise RenderError("the timeline is empty: assemble the video first")
    stem, suffix = AUDIO_PRESETS[params.preset]
    items = audio.audio_items(project, folder, params.sounds)
    if stem is not None:
        items = [item for item in items if item.stem == stem]
    if not items:
        raise RenderError(
            "there is no voice-over on the timeline" if stem else "the timeline has no sound"
        )
    duck = ducking.points(ducking.speech_spans(project.timeline))
    cache = folder / CACHE_DIR
    cache.mkdir(parents=True, exist_ok=True)
    name = safe_name(params.name or project.title)
    out_dir = folder / RENDERS_DIR / name
    out_dir.mkdir(parents=True, exist_ok=True)
    mp3 = params.audio_format == "mp3"
    out = out_dir / f"{name}{suffix}.{params.audio_format}"

    mix_file = cache / f"mix_{params.preset}.flac"
    tmp = out.with_name(f"{out.stem}.tmp{out.suffix}")
    try:
        measured = audio.mix(
            ffmpeg, folder, items, duration, mix_file,
            lambda f: report(0.85 * f, "audio"), stop, duck,
        )  # fmt: skip
        report(0.85, "loudness")
        audio.encode_aac(ffmpeg, mix_file, tmp, 320, measured, pcm=not mp3, mp3=mp3)
        try:
            os.replace(tmp, out)
        except PermissionError as exc:
            raise RenderError(
                f"{out.name} is open in another program: close it and export again"
            ) from exc
    finally:
        mix_file.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)

    srt = to_srt(project)
    srt_file = out.with_suffix(".srt")
    if srt:
        srt_file.write_text(srt, encoding="utf-8", newline="\n")
    else:
        srt_file.unlink(missing_ok=True)
    graphic_sounds.keep_only(folder, set(params.sounds.values()))
    return {
        "path": out.relative_to(folder).as_posix(),
        "absolute_path": str(out),
        "preset": params.preset,
        "encoder": "libmp3lame" if mp3 else "pcm_s24le",
        "encoder_note": None,
        "duration_us": duration,
        "size_bytes": out.stat().st_size,
        "parts": 0,
        "reused_parts": 0,
        "seconds": round(time.monotonic() - started, 1),
        "subtitles_path": srt_file.relative_to(folder).as_posix() if srt else None,
        "stems": [],
    }


def write_stems(
    ffmpeg: Path,
    folder: Path,
    items: list[audio.AudioItem],
    duration: int,
    duck: list[tuple[float, float]],
    measured: dict[str, str] | None,
    out_dir: Path,
    name: str,
    cache: Path,
    stop: Stop,
) -> list[Path]:
    """`<name>_voice.wav`, `_music.wav`, `_effects.wav` in `stems/` next to the video.

    Each stem is the full length of the video with the same gains, fades and ducking as the
    mix, so the three placed at 0:00 in an editor sound like the video. A stem without clips
    is not written (and an old file of it is removed).
    """
    stems_dir = out_dir / STEMS_DIR
    stems_dir.mkdir(parents=True, exist_ok=True)
    gain = audio.stem_gain(measured)
    written: list[Path] = []
    for stem in audio.STEMS:
        out = stems_dir / f"{name}_{stem}.wav"
        own = [item for item in items if item.stem == stem]
        if not own:
            out.unlink(missing_ok=True)
            continue
        mix_file = cache / f"stem_{stem}.flac"
        try:
            audio.mix(ffmpeg, folder, own, duration, mix_file, lambda _f: None, stop, duck)
            audio.write_stem(ffmpeg, mix_file, out, gain)
        finally:
            mix_file.unlink(missing_ok=True)
        written.append(out)
    return written


async def run_in_thread(
    ctx: JobContext, work: Callable[[Report, Stop], dict[str, Any]]
) -> dict[str, Any]:
    """Runs blocking work in a thread; its progress reaches the job from the event loop."""
    state: dict[str, Any] = {"value": 0.0, "message": ""}
    halt = threading.Event()

    def report(value: float, message: str) -> None:
        state["value"], state["message"] = value, message

    def stop() -> bool:
        return halt.is_set() or ctx.cancelled

    task = asyncio.ensure_future(asyncio.to_thread(work, report, stop))
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=0.3)
            ctx.progress(state["value"], state["message"])
        return task.result()
    except BaseException:
        halt.set()
        raise


def register_render(queue: JobQueue, ffmpeg_dir: Path | None) -> None:
    async def handler(ctx: JobContext) -> dict[str, Any]:
        params = ExportParams(**ctx.params)
        folder = project_folder(params.directory)
        return await run_in_thread(
            ctx, lambda report, stop: export(folder, params, ffmpeg_dir, report, stop)
        )

    # FFmpeg and the frame threads use the CPU (and NVENC, which needs almost no VRAM).
    queue.register("render.export", handler, JobPool.CPU)
