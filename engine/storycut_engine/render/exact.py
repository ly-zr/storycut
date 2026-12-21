"""`render.exact`: the exact preview (docs/timeline.md#предпросмотр, ADR 0014).

A few seconds of the timeline drawn by the render itself (compositor.py) at the project's
resolution and encoded with libx264, so the interface can show it next to the WebGL preview
and any difference between the two is visible. No sound: the preview and the export mix it
from the same list of clips (audioMix.ts / audio.py), there is nothing to compare.

The file name is a hash of everything the frames depend on, so asking again for the same
range without changes returns the file at once. The newest KEEP files are kept.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..ffmpeg import find_tool
from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..pipeline.voice import project_folder
from .compositor import MainTrackRenderer, RenderError, frame_count, frame_time
from .encode import Preset
from .export import (
    Part,
    Report,
    Stop,
    drawing_key,
    graphics_of,
    load_project,
    main_clips,
    render_part,
    run_in_thread,
    timeline_duration,
)
from .geometry import clip_end
from .gpu import gpu_decode
from .subtitles import SubtitleRenderer

EXACT_DIR = "cache/exact"
KEEP = 4
MAX_SECONDS = 30


class ExactParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    start_us: int = Field(0, ge=0)
    duration_us: int = Field(6_000_000, gt=0, le=MAX_SECONDS * 1_000_000)
    graphics: dict[str, str] = Field(default_factory=dict)


def exact_preview(
    folder: Path, params: ExactParams, ffmpeg_dir: Path | None, report: Report, stop: Stop
) -> dict[str, Any]:
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    if ffmpeg is None:
        raise RenderError("FFmpeg was not found")
    project = load_project(folder)
    fps = project.settings.fps
    width, height = project.settings.resolution
    duration = timeline_duration(project)
    clips = main_clips(project)
    if duration <= 0 or not clips:
        raise RenderError("the timeline is empty: assemble the video first")
    total = frame_count(duration, fps)
    first = min(total - 1, params.start_us * fps // 1_000_000)
    last = min(total, first + frame_count(params.duration_us, fps))
    t0, t1 = frame_time(first, fps), frame_time(last, fps)
    shown = [c for c in clips if c.start_us < t1 and clip_end(c) > t0]
    preset = Preset("exact", width, height, 20_000, 30_000, 0, "p4", "veryfast", 14)
    what: dict[str, Any] = {
        "exact": True, "fps": fps, "size": [width, height], "frames": [first, last]
    }  # fmt: skip
    subtitles = SubtitleRenderer.of(project, (width, height))
    shown_subtitles = subtitles.key(t0, t1) if subtitles is not None else None
    if shown_subtitles is not None:
        what["subtitles"] = shown_subtitles
    graphics = graphics_of(project, folder, (width, height), params.graphics, t0, t1)
    shown_graphics = graphics.key(t0, t1) if graphics is not None else None
    if shown_graphics is not None:
        what["graphics"] = shown_graphics
    out_dir = folder / EXACT_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"exact_{drawing_key(folder, project, shown, what)}.mp4"
    if not out.is_file():
        renderer = MainTrackRenderer(
            folder,
            shown,
            project.assets,
            (width, height),
            fps,
            ffmpeg,
            find_tool("ffprobe", ffmpeg_dir),
            subtitles=subtitles,
            graphics=graphics,
            gpu=gpu_decode(ffmpeg),
        )
        renderer.check_sources()
        count = last - first

        def on_frame(done: int) -> None:
            report(done / count, f"{done}/{count}")

        render_part(
            renderer, ffmpeg, preset, "libx264", fps, Part(0, first, last, out), on_frame, stop
        )
    else:
        out.touch()
    old = sorted(
        (p for p in out_dir.glob("exact_*.mp4") if p != out),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for path in old[KEEP - 1 :]:
        path.unlink(missing_ok=True)
    return {"path": out.relative_to(folder).as_posix(), "start_us": t0, "end_us": t1}


def register_exact(queue: JobQueue, ffmpeg_dir: Path | None) -> None:
    async def handler(ctx: JobContext) -> dict[str, Any]:
        params = ExactParams(**ctx.params)
        folder = project_folder(params.directory)
        return await run_in_thread(
            ctx, lambda report, stop: exact_preview(folder, params, ffmpeg_dir, report, stop)
        )

    queue.register("render.exact", handler, JobPool.CPU)
