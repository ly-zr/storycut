"""Animated photos by mask (ADR 0105): clouds drift, water ripples, fire flickers.

`image.cinemagraph` takes a picture of the project, the clip's length, size and a kind:
1. The picture is cropped to the frame's shape around the clip's point of interest.
2. A soft mask of the moving part is found from colour and position alone, no neural net:
   clouds are bright, greyish or blue and high in the picture, water is blue or dark and low,
   fire is saturated orange-yellow anywhere. `area` (fractions) limits the mask by hand.
3. Inside the mask the picture flows in a seamless loop: two copies shifted along the flow,
   cross-faded so the loop's end equals its start. Water adds ripples, fire a flicker.
4. The whole frame keeps a slow push-in, so no frame is static (roadmap 2026-12-16).
5. Frames are encoded like parallax clips into `media/cinemagraph_<key>.mp4`; the key covers
   the picture's bytes and every setting.

The clip on the timeline becomes an ordinary video, so preview and render match (CLAUDE.md,
§4). CPU only: no video memory.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

import numpy as np
from PIL import Image, ImageFilter
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..render.export import run_in_thread
from .media import MEDIA_DIR
from .parallax import (
    ParallaxCancelledError,
    crop_box,
    encode,
    frame_count,
    open_picture,
    read_picture,
)
from .voice import project_folder

log = logging.getLogger(__name__)

# Bump when the frames change, so clips are made again.
CINEMAGRAPH_VERSION = 1
Kind = Literal["clouds", "water", "fire"]
Strength = Literal["low", "medium", "high"]
STRENGTHS: dict[str, float] = {"low": 0.6, "medium": 1.0, "high": 1.5}
# Seconds of one flow loop; ripples and flicker make whole cycles inside it.
LOOP_SECONDS = 4.0
# The camera's push-in over the clip.
PUSH = 0.05
# A mask smaller than this share of the frame counts as "nothing found".
MIN_SHARE = 0.02

Report = Callable[[float, str], None]
Stop = Callable[[], bool]


class CinemagraphParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    path: str = Field(min_length=1, max_length=300)
    duration_us: int = Field(ge=200_000, le=120_000_000)
    width: int = Field(1920, ge=64, le=3840)
    height: int = Field(1080, ge=64, le=2160)
    fps: int = Field(30, ge=1, le=120)
    kind: Kind = "clouds"
    strength: Strength = "medium"
    center: tuple[float, float] = (0.5, 0.5)
    # Optional part of the frame the movement stays in: left, top, right, bottom (fractions).
    area: tuple[float, float, float, float] | None = None


class NothingToAnimateError(ValueError):
    pass


# -- mask ------------------------------------------------------------------------------------
def smoothstep(low: float, high: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - low) / (high - low), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def colour_mask(rgb: np.ndarray, kind: str) -> np.ndarray:
    """How much each pixel looks like the kind (0..1), from colour and height in the frame."""
    hsv = np.asarray(Image.fromarray(rgb).convert("HSV"), dtype=np.float32) / 255.0
    hue, sat, val = hsv[..., 0] * 360.0, hsv[..., 1], hsv[..., 2]
    height = rgb.shape[0]
    y = (np.arange(height, dtype=np.float32) / max(height - 1, 1))[:, None]
    blue = smoothstep(0.0, 1.0, 1.0 - np.abs(hue - 210.0) / 45.0) * smoothstep(0.08, 0.2, sat)
    grey = 1.0 - smoothstep(0.2, 0.4, sat)
    if kind == "clouds":
        prior = 1.0 - smoothstep(0.3, 0.65, y)
        return prior * smoothstep(0.4, 0.6, val) * np.maximum(blue, grey)
    if kind == "water":
        prior = smoothstep(0.35, 0.7, y)
        return prior * np.maximum(blue, grey * (1.0 - smoothstep(0.75, 0.95, val)))
    # fire: red through yellow, saturated and bright.
    # Hue runs red (0) → orange → yellow (~55); deep reds just under 360 count too.
    warm = np.where(hue >= 340.0, 1.0, 1.0 - smoothstep(35.0, 58.0, hue))
    return warm * smoothstep(0.45, 0.7, sat) * smoothstep(0.6, 0.85, val)


def area_mask(shape: tuple[int, int], area: tuple[float, float, float, float]) -> np.ndarray:
    h, w = shape
    left, top, right, bottom = area
    out = np.zeros((h, w), dtype=np.float32)
    x0, x1 = round(min(left, right) * w), round(max(left, right) * w)
    y0, y1 = round(min(top, bottom) * h), round(max(top, bottom) * h)
    out[y0:y1, x0:x1] = 1.0
    return out


def find_mask(
    rgb: np.ndarray, kind: str, area: tuple[float, float, float, float] | None
) -> np.ndarray:
    """The soft mask of the moving part at the picture's size.

    Found on a small copy (fast, and small specks fall away), then blurred and stretched back.
    Without a hit, clouds and water fall back to the sky or the lower band; fire needs fire.
    """
    h, w = rgb.shape[:2]
    small_w = 320
    small_h = max(1, round(small_w * h / w))
    small = np.asarray(Image.fromarray(rgb).resize((small_w, small_h), Image.Resampling.BOX))
    mask = colour_mask(small, kind)
    if area is not None:
        mask = mask * area_mask(mask.shape, area)
    if float(mask.mean()) < MIN_SHARE:
        if kind == "fire":
            raise NothingToAnimateError("no fire found in the picture")
        y = (np.arange(small_h, dtype=np.float32) / max(small_h - 1, 1))[:, None]
        band = 1.0 - smoothstep(0.25, 0.4, y) if kind == "clouds" else smoothstep(0.65, 0.8, y)
        mask = np.repeat(band, small_w, axis=1)
        if area is not None:
            mask = mask * area_mask(mask.shape, area)
        if float(mask.mean()) < MIN_SHARE / 4:
            raise NothingToAnimateError("the chosen area is empty")
    image = Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8))
    image = image.filter(ImageFilter.GaussianBlur(4)).resize((w, h), Image.Resampling.BILINEAR)
    return np.asarray(image, dtype=np.float32) / 255.0


# -- motion ----------------------------------------------------------------------------------
def sample(rgb: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> np.ndarray:
    """Bilinear lookup of rgb (float) at the given coordinates, edges repeated."""
    h, w = rgb.shape[:2]
    xs = np.clip(xs, 0.0, w - 1.001)
    ys = np.clip(ys, 0.0, h - 1.001)
    x0 = xs.astype(np.int32)
    y0 = ys.astype(np.int32)
    fx = (xs - x0)[..., None]
    fy = (ys - y0)[..., None]
    top = rgb[y0, x0] * (1 - fx) + rgb[y0, x0 + 1] * fx
    bottom = rgb[y0 + 1, x0] * (1 - fx) + rgb[y0 + 1, x0 + 1] * fx
    return top * (1 - fy) + bottom * fy


def flow_offsets(
    kind: str, strength: float, phase: float, xs: np.ndarray, ys: np.ndarray, size: tuple[int, int]
) -> list[tuple[float, np.ndarray, np.ndarray]]:
    """(weight, dx, dy) of the copies that make the frame at loop phase 0..1.

    Each copy is shifted along the flow by a growing amount; the second starts one loop behind
    and takes over as the first fades, so phase 1 gives exactly phase 0's picture.
    """
    w, h = size
    tau = 2 * math.pi
    out = []
    for weight, lag in ((1.0 - phase, phase), (phase, phase - 1.0)):
        if kind == "clouds":
            dx = np.full_like(xs, -lag * 0.04 * strength * w)
            dy = np.zeros_like(ys)
        elif kind == "water":
            dx = -lag * 0.015 * strength * w + 2.0 * strength * np.sin(
                tau * (ys / 23.0 + 2 * phase)
            )
            dy = 1.2 * strength * np.sin(tau * (xs / 61.0 + ys / 17.0 - 3 * phase))
        else:
            dx = 2.5 * strength * np.sin(tau * (ys / 37.0 + 3 * phase)) * np.ones_like(xs)
            dy = lag * 0.05 * strength * h + np.zeros_like(xs)
        out.append((weight, dx, dy))
    return out


def flicker(kind: str, strength: float, phase: float) -> float:
    """Brightness of the moving part: fire breathes, the rest stays."""
    if kind != "fire":
        return 1.0
    tau = 2 * math.pi
    wave = 0.6 * math.sin(tau * 4 * phase) + 0.4 * math.sin(tau * 7 * phase + 1.3)
    return 1.0 + 0.07 * strength * wave


class Animator:
    """Draws frames: the animated picture inside the mask, then the camera's push-in."""

    def __init__(self, picture: np.ndarray, mask: np.ndarray, kind: str, strength: float) -> None:
        self.base = picture.astype(np.float32)
        self.kind = kind
        self.strength = strength
        h, w = mask.shape
        rows = np.flatnonzero(mask.max(axis=1) > 0.01)
        cols = np.flatnonzero(mask.max(axis=0) > 0.01)
        self.box = (int(rows[0]), int(rows[-1]) + 1, int(cols[0]), int(cols[-1]) + 1)
        y0, y1, x0, x1 = self.box
        self.mask = mask[y0:y1, x0:x1, None]
        self.ys, self.xs = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        self.size = (w, h)

    def picture(self, phase: float) -> np.ndarray:
        y0, y1, x0, x1 = self.box
        moved = np.zeros((y1 - y0, x1 - x0, 3), dtype=np.float32)
        for weight, dx, dy in flow_offsets(
            self.kind, self.strength, phase, self.xs, self.ys, self.size
        ):
            moved += weight * sample(self.base, self.xs + dx, self.ys + dy)
        moved *= flicker(self.kind, self.strength, phase)
        out = self.base.copy()
        out[y0:y1, x0:x1] = out[y0:y1, x0:x1] * (1 - self.mask) + moved * self.mask
        return out

    def frame(self, phase: float, t: float) -> Image.Image:
        image = Image.fromarray(np.clip(self.picture(phase), 0, 255).astype(np.uint8))
        w, h = self.size
        zoom = 1.0 + PUSH * t
        bw, bh = w / zoom, h / zoom
        box = ((w - bw) / 2, (h - bh) / 2, (w + bw) / 2, (h + bh) / 2)
        return image.resize((w, h), Image.Resampling.BILINEAR, box=box)


# -- clip ------------------------------------------------------------------------------------
def clip_key(digest: str, params: CinemagraphParams) -> str:
    fields = params.model_dump(exclude={"directory", "path"})
    text = json.dumps({"v": CINEMAGRAPH_VERSION, "picture": digest, **fields}, sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def loop_frames(fps: int) -> int:
    return max(2, round(LOOP_SECONDS * fps))


def prepare(params: CinemagraphParams, picture: Image.Image) -> Animator:
    width, height = params.width - params.width % 2, params.height - params.height % 2
    box = crop_box(picture.size, width / height, params.center)
    pw, ph = picture.size
    cropped = picture.crop(
        (round(box[0] * pw), round(box[1] * ph), round(box[2] * pw), round(box[3] * ph))
    ).resize((width, height), Image.Resampling.LANCZOS)
    rgb = np.asarray(cropped.convert("RGB"))
    mask = find_mask(rgb, params.kind, params.area)
    return Animator(rgb, mask, params.kind, STRENGTHS[params.strength])


def make_clip(
    params: CinemagraphParams, picture: Image.Image, out: Path, report: Report, stop: Stop
) -> int:
    report(0.05, "mask")
    animator = prepare(params, picture)
    if stop():
        raise ParallaxCancelledError
    count = frame_count(params.duration_us, params.fps)
    loop = loop_frames(params.fps)

    def frame(index: int) -> Image.Image:
        t = index / (count - 1) if count > 1 else 0.0
        return animator.frame((index % loop) / loop, t)

    encode(frame, count, out, params.fps, animator.size, report, stop)
    return count


def make_handler() -> Callable[[JobContext], Any]:
    async def cinemagraph(ctx: JobContext) -> dict[str, Any]:
        params = CinemagraphParams(**ctx.params)
        folder = project_folder(params.directory)
        source, data = read_picture(folder, params.path)
        digest = hashlib.sha256(data).hexdigest()
        out = folder / MEDIA_DIR / f"cinemagraph_{clip_key(digest, params)}.mp4"
        width, height = params.width - params.width % 2, params.height - params.height % 2
        count = frame_count(params.duration_us, params.fps)
        result = {
            "path": f"{MEDIA_DIR}/{out.name}",
            "width": width,
            "height": height,
            "duration_us": round(count * 1_000_000 / params.fps),
            "frames": count,
            "source": params.path,
            "kind": params.kind,
        }
        if out.is_file() and out.stat().st_size > 0:
            ctx.progress(1.0, "ready")
            return {**result, "reused": True}
        picture = open_picture(data)
        out.parent.mkdir(parents=True, exist_ok=True)

        def work(report: Report, stop: Stop) -> dict[str, Any]:
            make_clip(params, picture, out, report, stop)
            return {**result, "reused": False}

        try:
            made = await run_in_thread(ctx, work)
        except ParallaxCancelledError:
            ctx.check_cancelled()
            raise
        log.info("Cinemagraph %s (%s) → %s (%d frames)", source.name, params.kind, out.name, count)
        return made

    return cinemagraph


def register_cinemagraph(queue: JobQueue) -> None:
    queue.register("image.cinemagraph", make_handler(), JobPool.CPU)
