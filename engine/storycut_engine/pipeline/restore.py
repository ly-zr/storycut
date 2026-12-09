"""Photo restoration (ADR 0054): small archive pictures made sharp enough for the frame.

`image.upscale` takes a picture of the project, the frame's size and how far the clip zooms in:
1. The size the picture needs is the frame "covered" at that zoom (Ken Burns, ADR 0007); a
   picture already that large is left as it is (`needed: false`).
2. Otherwise Real-ESRGAN makes it four times larger, and Lanczos brings it down to the size
   needed (at most four times the original).
3. The result is a new picture in `media/upscaled_<key>.jpg`. The key covers the picture's
   bytes, the size and the model, so the same request gives the same file.

The clip then shows an ordinary picture: preview and render need nothing new (CLAUDE.md, §4).
Runs on the CPU: no video memory.
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable
from typing import Any

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..providers.base import ProviderError
from ..providers.upscale import UpscaleCancelledError, Upscaler
from ..render.export import run_in_thread
from .media import MEDIA_DIR
from .parallax import open_picture, read_picture
from .voice import project_folder

log = logging.getLogger(__name__)

# Bump when the pictures change, so they are made again.
UPSCALE_VERSION = 1
# A picture within 5 % of the size needed is sharp enough.
ENOUGH = 1.05
JPEG_QUALITY = 94

Report = Callable[[float, str], None]
Stop = Callable[[], bool]


class UpscaleParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    path: str = Field(min_length=1, max_length=300)
    # The frame (project resolution).
    width: int = Field(1920, ge=64, le=3840)
    height: int = Field(1080, ge=64, le=2160)
    # How far the clip zooms in at most (Ken Burns zoom times the clip's own scale).
    zoom: float = Field(1.0, ge=1.0, le=4.0)


def wanted_factor(size: tuple[int, int], frame: tuple[int, int], zoom: float) -> float:
    """How many times larger the picture must be to fill the frame at the zoom."""
    width, height = size
    return max(frame[0] / width, frame[1] / height) * zoom


def target_size(size: tuple[int, int], factor: float, scale: int) -> tuple[int, int]:
    factor = min(factor, float(scale))
    return max(1, round(size[0] * factor)), max(1, round(size[1] * factor))


def picture_key(digest: str, size: tuple[int, int], model: str) -> str:
    text = json.dumps(
        {"v": UPSCALE_VERSION, "picture": digest, "size": list(size), "model": model},
        sort_keys=True,
    )
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def make_handler(upscalers: dict[str, Upscaler]) -> Callable[[JobContext], Any]:
    async def upscale(ctx: JobContext) -> dict[str, Any]:
        params = UpscaleParams(**ctx.params)
        folder = project_folder(params.directory)
        if not upscalers:
            raise ValueError("no upscale model")
        model = next(iter(upscalers.values()))
        source, data = read_picture(folder, params.path)
        picture = open_picture(data)
        factor = wanted_factor(picture.size, (params.width, params.height), params.zoom)
        base = {"source": params.path, "model": model.info.name, "from": list(picture.size)}
        if factor <= ENOUGH:
            ctx.progress(1.0, "ready")
            return {**base, "needed": False, "factor": round(factor, 3)}
        size = target_size(picture.size, factor, model.scale)
        digest = hashlib.sha256(data).hexdigest()
        out = folder / MEDIA_DIR / f"upscaled_{picture_key(digest, size, model.info.id)}.jpg"
        result = {
            **base,
            "needed": True,
            "path": f"{MEDIA_DIR}/{out.name}",
            "width": size[0],
            "height": size[1],
            "factor": round(size[0] / picture.width, 3),
        }
        if out.is_file() and out.stat().st_size > 0:
            ctx.progress(1.0, "ready")
            return {**result, "reused": True}

        def model_progress(part: float, message: str) -> None:
            ctx.progress(0.05 * part, message)

        try:
            await model.ensure(model_progress, ctx.check_cancelled)
        except ProviderError as exc:
            raise ValueError(f"upscale model: {exc.message}") from exc
        out.parent.mkdir(parents=True, exist_ok=True)

        def work(report: Report, stop: Stop) -> dict[str, Any]:
            def tiles(part: float, message: str) -> None:
                report(0.05 + 0.9 * part, message)

            larger = model.upscale(picture, tiles, stop)
            if larger.size != size:
                larger = larger.resize(size, Image.Resampling.LANCZOS)
            part = out.with_name(out.name + ".part")
            try:
                larger.save(part, "JPEG", quality=JPEG_QUALITY, subsampling=0)
                part.replace(out)
            finally:
                part.unlink(missing_ok=True)
            report(1.0, "ready")
            return {**result, "reused": False}

        try:
            made = await run_in_thread(ctx, work)
        except UpscaleCancelledError:
            ctx.check_cancelled()
            raise
        log.info(
            "Upscaled %s %dx%d → %s %dx%d",
            source.name,
            picture.width,
            picture.height,
            out.name,
            *size,
        )
        return made

    return upscale


def register_restore(queue: JobQueue, upscalers: dict[str, Upscaler]) -> None:
    # The model runs on the CPU: no video memory.
    queue.register("image.upscale", make_handler(upscalers), JobPool.CPU)


__all__ = ["UpscaleParams", "register_restore", "target_size", "wanted_factor"]
