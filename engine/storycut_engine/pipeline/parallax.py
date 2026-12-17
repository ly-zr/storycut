"""2.5D parallax (ADR 0053): a still picture turned into a clip where near things move more.

`image.parallax` takes a picture of the project and the clip's length, size and motion:
1. Depth Anything gives how near each point is (cached per picture in `cache/depth/`).
2. The picture is cropped to the frame's shape around the clip's point of interest and split by
   depth into 2-4 layers: the farthest is opaque, each nearer one has a soft-edged mask.
3. Under each nearer layer the farther plate is filled in (push-pull inpainting), so the gap
   a moving near layer leaves shows a plausible background, not the near thing again.
4. Every frame moves the layers by their nearness: a push-in grows near layers faster, a pan
   shifts them further. The camera moves at a constant speed, as Ken Burns does (ADR 0007).
5. Frames are encoded in-process (PyAV, H.264, a key frame every second) into
   `media/parallax_<key>.mp4`. The key covers the picture's bytes and every setting, so the
   same request gives the same file and is not made twice.

The clip on the timeline becomes an ordinary video, so the preview, the exact preview and the
render show the same frames (CLAUDE.md, §4). Runs on the CPU: no video memory.
"""

from __future__ import annotations

import hashlib
import io
import itertools
import json
import logging
import math
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..providers.base import ProviderError
from ..providers.depth import DepthEstimator
from ..render.export import run_in_thread
from .media import MEDIA_DIR
from .voice import project_folder

log = logging.getLogger(__name__)

# Bump when the frames change, so clips are made again.
PARALLAX_VERSION = 2
DEPTH_DIR = "cache/depth"
Pattern = Literal["zoom_in", "zoom_out", "pan_left", "pan_right", "pan_up", "pan_down", "drift"]
Strength = Literal["low", "medium", "high"]
STRENGTHS: dict[str, float] = {"low": 0.6, "medium": 1.0, "high": 1.5}
# The frame shows the middle 1/OVERSCAN of the stage, so a far layer never shows its edge.
OVERSCAN = 1.1
# Quantiles of depth that split the picture into layers (far → near).
SPLITS: dict[int, tuple[float, ...]] = {
    2: (0.6,),
    3: (0.45, 0.8),
    4: (0.35, 0.6, 0.82),
}
# Half-width of a layer's soft edge, in depth units (0..1).
FEATHER = 0.03
MAX_IMAGE_BYTES = 80 * 1024 * 1024
# Frames drawn at once; the encoder has its own threads.
FRAME_THREADS = 4
FRAME_BATCH = 8
IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp", ".gif"}

Report = Callable[[float, str], None]
Stop = Callable[[], bool]


class ParallaxParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    # The picture, inside the project folder.
    path: str = Field(min_length=1, max_length=300)
    duration_us: int = Field(ge=200_000, le=120_000_000)
    width: int = Field(1920, ge=64, le=3840)
    height: int = Field(1080, ge=64, le=2160)
    fps: int = Field(30, ge=1, le=120)
    pattern: Pattern = "zoom_in"
    strength: Strength = "medium"
    layers: int = Field(3, ge=2, le=4)
    # The point of the picture kept in view (the Ken Burns centre), in fractions of it.
    center: tuple[float, float] = (0.5, 0.5)


class ParallaxCancelledError(Exception):
    pass


# -- geometry --------------------------------------------------------------------------------
def crop_box(
    size: tuple[int, int], aspect: float, center: tuple[float, float]
) -> tuple[float, float, float, float]:
    """The largest box of the frame's shape inside the picture, around the centre (fractions)."""
    width, height = size
    if width / height > aspect:
        box_w, box_h = aspect * height / width, 1.0
    else:
        box_w, box_h = 1.0, width / aspect / height
    left = min(max(center[0] - box_w / 2, 0.0), 1.0 - box_w)
    top = min(max(center[1] - box_h / 2, 0.0), 1.0 - box_h)
    return left, top, left + box_w, top + box_h


def stage_size(width: int, height: int) -> tuple[int, int]:
    return math.ceil(width * OVERSCAN), math.ceil(height * OVERSCAN)


def layer_motion(
    pattern: str, strength: float, nearness: float, t: float, width: int, height: int
) -> tuple[float, float, float]:
    """Scale and shift (pixels of the frame) of a layer at t (0..1) of the clip.

    Near layers grow and move more than far ones; the far plate stays within the overscan.
    """
    s = strength
    if pattern in ("zoom_in", "zoom_out"):
        e = t if pattern == "zoom_in" else 1.0 - t
        return 1.0 + e * s * (0.03 + 0.08 * nearness), 0.0, 0.0
    if pattern in ("pan_left", "pan_right"):
        # The view travels left: the picture moves right, near things faster.
        sign = 1.0 if pattern == "pan_left" else -1.0
        return 1.0, sign * (t - 0.5) * s * (0.02 + 0.06 * nearness) * width, 0.0
    if pattern in ("pan_up", "pan_down"):
        sign = 1.0 if pattern == "pan_up" else -1.0
        return 1.0, 0.0, sign * (t - 0.5) * s * (0.02 + 0.06 * nearness) * height
    # drift: a slow push-in, the quietest movement.
    return 1.0 + t * s * (0.01 + 0.035 * nearness), 0.0, 0.0


def source_box(
    scale: float, dx: float, dy: float, width: int, height: int, stage: tuple[int, int], pad: int
) -> tuple[float, float, float, float]:
    """The part of the padded layer the frame shows (left, top, right, bottom).

    A stage point P is drawn at C + scale * (P - C) + d, and the frame is the middle W x H of
    the stage, so the frame pixel x shows P = C + (x - W/2 - dx) / scale.
    """
    inv = 1.0 / scale
    left = stage[0] / 2 + pad - (width / 2 + dx) * inv
    top = stage[1] / 2 + pad - (height / 2 + dy) * inv
    return left, top, left + width * inv, top + height * inv


# -- layers ----------------------------------------------------------------------------------
def thresholds(depth: np.ndarray, layers: int) -> list[float]:
    return [float(q) for q in np.quantile(depth, SPLITS[layers])]


def soft_mask(depth: np.ndarray, threshold: float) -> np.ndarray:
    """1 where nearer than the threshold, 0 where farther, a smooth step between."""
    x = np.clip((depth - (threshold - FEATHER)) / (2 * FEATHER), 0.0, 1.0)
    return (x * x * (3 - 2 * x)).astype(np.float32)


def nearness_of(depth: np.ndarray, cuts: list[float]) -> list[float]:
    """How near each layer is (0 far .. 1 near): the median depth of its band."""
    edges = [-np.inf, *cuts, np.inf]
    out = []
    for low, high in itertools.pairwise(edges):
        band = depth[(depth >= low) & (depth < high)]
        out.append(float(np.median(band)) if band.size else (out[-1] if out else 0.0))
    return out


def fill_holes(rgb: np.ndarray, known: np.ndarray) -> np.ndarray:
    """Push-pull inpainting: holes (known = 0) take the blurred colours around them.

    Each level halves the picture, averaging only known pixels; going back up, a pixel keeps
    its own colour as far as it is known and takes the coarser level's colour for the rest.
    """
    colour = rgb.astype(np.float32) * known[..., None]
    weight = known.astype(np.float32)
    pyramid: list[tuple[np.ndarray, np.ndarray]] = []
    while True:
        pyramid.append((colour, weight))
        h, w = weight.shape
        if h <= 1 and w <= 1:
            break
        ph, pw = h + h % 2, w + w % 2
        colour = np.pad(colour, ((0, ph - h), (0, pw - w), (0, 0)))
        weight = np.pad(weight, ((0, ph - h), (0, pw - w)))
        colour = colour.reshape(ph // 2, 2, pw // 2, 2, 3).mean(axis=(1, 3))
        weight = weight.reshape(ph // 2, 2, pw // 2, 2).mean(axis=(1, 3))
    colour, weight = pyramid[-1]
    filled = colour / np.maximum(weight, 1e-6)[..., None]
    for colour, weight in reversed(pyramid[:-1]):
        h, w = weight.shape
        up = filled.repeat(2, axis=0).repeat(2, axis=1)[:h, :w]
        filled = colour + up * (1.0 - np.minimum(weight, 1.0))[..., None]
    return filled


def plate(rgb: np.ndarray, cover: np.ndarray, blur: float) -> np.ndarray:
    """The picture with what the nearer layer covers filled in from the background around it.

    Only pixels the nearer layer hardly touches (cover < 0.3) give colour to the fill, and the
    fill replaces only what the nearer layer hides almost fully (cover > 0.9). In the soft edge
    both layers keep the original pixels, so they add up to the picture while still aligned.
    """
    take = np.clip((cover - 0.9) / 0.1, 0.0, 1.0)
    known = (cover < 0.3).astype(np.float32)
    if not take.any() or not known.any():
        return rgb
    filled = fill_holes(rgb, known)
    soft = Image.fromarray(np.clip(filled, 0, 255).astype(np.uint8))
    soft_arr = np.asarray(soft.filter(ImageFilter.GaussianBlur(blur)), dtype=np.float32)
    keep = (1.0 - take)[..., None]
    return rgb * keep + soft_arr * (1.0 - keep)


@dataclass
class Layer:
    image: Image.Image  # RGBA, padded with its own edge pixels
    nearness: float


def build_layers(
    picture: Image.Image, depth: np.ndarray, layers: int, stage: tuple[int, int], pad: int
) -> list[Layer]:
    """Far → near layers at the stage's size, padded by `pad` with repeated edges."""
    rgb_img = picture.convert("RGB").resize(stage, Image.Resampling.LANCZOS)
    rgb = np.asarray(rgb_img, dtype=np.float32)
    # The depth map is small (shorter side 518): stretched smoothly, its edges stay soft.
    near = Image.fromarray(depth.astype(np.float32)).resize(stage, Image.Resampling.BILINEAR)
    d = np.asarray(near, dtype=np.float32)
    cuts = thresholds(d, layers)
    nearness = nearness_of(d, cuts)
    masks = [np.ones_like(d)] + [soft_mask(d, cut) for cut in cuts]
    blur = max(2.0, stage[0] * 0.004)
    out: list[Layer] = []
    for index, mask in enumerate(masks):
        # What the next layer covers is filled from the background around it in this one.
        colour = plate(rgb, masks[index + 1], blur) if index + 1 < len(masks) else rgb
        pixels = np.clip(colour, 0, 255)
        if index:
            # The far plate is opaque; nearer ones carry their soft mask.
            pixels = np.dstack([pixels, mask * 255])
        pixels = np.pad(pixels.astype(np.uint8), ((pad, pad), (pad, pad), (0, 0)), mode="edge")
        out.append(Layer(Image.fromarray(pixels), nearness[index]))
    return out


def render_frame(
    layers: list[Layer],
    pattern: str,
    strength: float,
    t: float,
    width: int,
    height: int,
    stage: tuple[int, int],
    pad: int,
) -> Image.Image:
    frame: Image.Image | None = None
    for layer in layers:
        scale, dx, dy = layer_motion(pattern, strength, layer.nearness, t, width, height)
        moved = layer.image.resize(
            (width, height),
            Image.Resampling.BILINEAR,
            box=source_box(scale, dx, dy, width, height, stage, pad),
        )
        if frame is None:
            frame = moved.convert("RGBA")
        else:
            frame.alpha_composite(moved)
    assert frame is not None
    return frame.convert("RGB")


# -- files -----------------------------------------------------------------------------------
def read_picture(folder: Path, path: str) -> tuple[Path, bytes]:
    target = (folder / path).resolve()
    if not target.is_relative_to(folder.resolve()):
        raise ValueError(f"picture outside the project: {path}")
    if target.suffix.lower() not in IMAGE_TYPES or not target.is_file():
        raise ValueError(f"no picture {path}")
    if target.stat().st_size > MAX_IMAGE_BYTES:
        raise ValueError(f"picture too large: {path}")
    return target, target.read_bytes()


def open_picture(data: bytes) -> Image.Image:
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            return ImageOps.exif_transpose(image).convert("RGB")
    except (OSError, UnidentifiedImageError, ValueError, Image.DecompressionBombError) as exc:
        raise ValueError(f"the picture cannot be read: {exc}") from exc


def clip_key(digest: str, params: ParallaxParams, model: str) -> str:
    fields = params.model_dump(exclude={"directory", "path"})
    text = json.dumps(
        {"v": PARALLAX_VERSION, "picture": digest, "model": model, **fields}, sort_keys=True
    )
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def frame_count(duration_us: int, fps: int) -> int:
    """Enough frames to cover the clip: the video is never shorter than it."""
    return max(1, math.ceil(duration_us * fps / 1_000_000 - 1e-6))


def encode(
    frames: Callable[[int], Image.Image],
    count: int,
    out: Path,
    fps: int,
    size: tuple[int, int],
    report: Report,
    stop: Stop,
) -> None:
    """H.264 (libx264 inside PyAV), a key frame every second so the editor seeks fast."""
    import av

    part = out.with_name(out.name + ".part")
    try:
        with av.open(str(part), mode="w", format="mp4") as container:
            stream = container.add_stream("libx264", rate=fps)
            stream.width, stream.height = size
            stream.pix_fmt = "yuv420p"
            stream.codec_context.gop_size = fps
            stream.options = {"crf": "16", "preset": "fast"}
            # Pillow lets go of the GIL while it resamples: frames are drawn a few at a time.
            with ThreadPoolExecutor(FRAME_THREADS) as pool:
                for start in range(0, count, FRAME_BATCH):
                    if stop():
                        raise ParallaxCancelledError
                    batch = range(start, min(start + FRAME_BATCH, count))
                    for index, image in zip(batch, pool.map(frames, batch), strict=True):
                        for packet in stream.encode(av.VideoFrame.from_image(image)):
                            container.mux(packet)
                        report(0.2 + 0.8 * (index + 1) / count, f"{index + 1}/{count}")
            for packet in stream.encode():
                container.mux(packet)
        part.replace(out)
    finally:
        part.unlink(missing_ok=True)


def make_clip(
    params: ParallaxParams,
    picture: Image.Image,
    depth: np.ndarray,
    out: Path,
    report: Report,
    stop: Stop,
) -> int:
    """Renders the clip; returns the number of frames."""
    width, height = params.width - params.width % 2, params.height - params.height % 2
    box = crop_box(picture.size, width / height, params.center)
    pw, ph = picture.size
    cropped = picture.crop(
        (round(box[0] * pw), round(box[1] * ph), round(box[2] * pw), round(box[3] * ph))
    )
    dh, dw = depth.shape
    depth_crop = depth[
        round(box[1] * dh) : max(round(box[3] * dh), round(box[1] * dh) + 1),
        round(box[0] * dw) : max(round(box[2] * dw), round(box[0] * dw) + 1),
    ]
    stage = stage_size(width, height)
    pad = round(max(stage) * 0.1)
    report(0.12, "layers")
    layers = build_layers(cropped, depth_crop, params.layers, stage, pad)
    if stop():
        raise ParallaxCancelledError
    count = frame_count(params.duration_us, params.fps)
    strength = STRENGTHS[params.strength]

    def frame(index: int) -> Image.Image:
        t = index / (count - 1) if count > 1 else 0.0
        return render_frame(layers, params.pattern, strength, t, width, height, stage, pad)

    encode(frame, count, out, params.fps, (width, height), report, stop)
    return count


def depth_of(folder: Path, digest: str, depth: DepthEstimator, picture: Image.Image) -> np.ndarray:
    """The picture's nearness map, cached per picture and model (float16 .npy)."""
    cache = folder / DEPTH_DIR / f"{digest[:24]}-{depth.info.id}.npy"
    if cache.is_file():
        try:
            return np.load(cache).astype(np.float32)
        except (OSError, ValueError):
            log.warning("Depth cache %s is unreadable; making it again", cache.name)
    result = depth.estimate(picture)
    cache.parent.mkdir(parents=True, exist_ok=True)
    part = cache.with_name(cache.name + ".part.npy")
    np.save(part, result.astype(np.float16))
    part.replace(cache)
    return result


def make_handler(estimators: dict[str, DepthEstimator]) -> Callable[[JobContext], Any]:
    async def parallax(ctx: JobContext) -> dict[str, Any]:
        params = ParallaxParams(**ctx.params)
        folder = project_folder(params.directory)
        if not estimators:
            raise ValueError("no depth model")
        depth = next(iter(estimators.values()))
        source, data = read_picture(folder, params.path)
        digest = hashlib.sha256(data).hexdigest()
        key = clip_key(digest, params, depth.info.id)
        out = folder / MEDIA_DIR / f"parallax_{key}.mp4"
        width, height = params.width - params.width % 2, params.height - params.height % 2
        count = frame_count(params.duration_us, params.fps)
        result = {
            "path": f"{MEDIA_DIR}/{out.name}",
            "width": width,
            "height": height,
            "duration_us": round(count * 1_000_000 / params.fps),
            "frames": count,
            "model": depth.info.name,
            "source": params.path,
        }
        if out.is_file() and out.stat().st_size > 0:
            ctx.progress(1.0, "ready")
            return {**result, "reused": True}

        def model_progress(part: float, message: str) -> None:
            ctx.progress(0.1 * part, message)

        try:
            await depth.ensure(model_progress, ctx.check_cancelled)
        except ProviderError as exc:
            raise ValueError(f"depth model: {exc.message}") from exc
        picture = open_picture(data)
        out.parent.mkdir(parents=True, exist_ok=True)

        def work(report: Report, stop: Stop) -> dict[str, Any]:
            report(0.1, "depth")
            nearness = depth_of(folder, digest, depth, picture)
            if stop():
                raise ParallaxCancelledError
            make_clip(params, picture, nearness, out, report, stop)
            return {**result, "reused": False}

        try:
            made = await run_in_thread(ctx, work)
        except ParallaxCancelledError:
            ctx.check_cancelled()
            raise
        log.info("Parallax %s → %s (%d frames)", source.name, out.name, count)
        return made

    return parallax


def register_parallax(queue: JobQueue, estimators: dict[str, DepthEstimator]) -> None:
    # The depth model and the frames run on the CPU: no video memory.
    queue.register("image.parallax", make_handler(estimators), JobPool.CPU)
