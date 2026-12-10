"""Image-to-video (experimental, ADR 0061): a picture clip brought to life by a video model.

`image.animate` takes a picture of the project, the clip's length, size and frame rate and a
prompt of what moves:
1. The picture is cropped to the model's 16:9 size around the clip's point of interest (the
   Ken Burns centre) and sent to the first enabled video generator (Wan 2.2 in ComfyUI).
2. The model makes up to 5 s at 24 fps. The engine downloads it and writes the clip's own
   video (PyAV, H.264, the project's size and frame rate) into `media/animate_<key>.mp4`:
   a clip longer than the model's video plays it slowed down (at most twice), so the video
   always covers the clip.
3. The key covers the picture's bytes, the prompt, the seed, the model and every setting, so
   the same request with the same seed gives the same file and is not made again.

The clip on the timeline becomes an ordinary video, as with the parallax (ADR 0053), so the
preview, the exact preview and the render show the same frames. Generation holds the GPU.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import random
from pathlib import Path
from typing import Any, Literal

import httpx
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..models import ModelManager
from ..providers.base import ProviderError
from ..providers.video import VideoGenerators, frames_for
from ..providers.video.wan import FPS, MAX_FRAMES, SIZES
from ..render.export import run_in_thread
from .images import SpendMeter
from .media import MEDIA_DIR
from .parallax import (
    ParallaxCancelledError,
    Report,
    Stop,
    crop_box,
    encode,
    frame_count,
    open_picture,
    read_picture,
)
from .voice import project_folder

log = logging.getLogger(__name__)

# Bump when the written video changes, so clips are made again.
ANIMATE_VERSION = 1
# A clip may be at most twice as long as the model's longest video (slow motion beyond that
# looks broken).
MAX_STRETCH = 2.0
MAX_DURATION_US = int(MAX_FRAMES / FPS * MAX_STRETCH * 1_000_000)
# "Boomerang": the video plays forward, then back, so one generation covers twice as long.
MAX_BOOMERANG_US = int((2 * MAX_FRAMES - 1) / FPS * MAX_STRETCH * 1_000_000)
MAX_VIDEO_BYTES = 500 * 1024 * 1024
RAW_DIR = "cache/animate"
# What every prompt adds: documentary footage, calm motion.
MOTION_TAIL = "subtle natural motion, slow cinematic camera movement, documentary footage"


class AnimateParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    # The picture, inside the project folder.
    path: str = Field(min_length=1, max_length=300)
    duration_us: int = Field(ge=500_000, le=MAX_BOOMERANG_US)
    width: int = Field(1920, ge=64, le=3840)
    height: int = Field(1080, ge=64, le=2160)
    fps: int = Field(30, ge=1, le=120)
    # What moves in the picture (English works best); the motion tail is added.
    prompt: str = Field("", max_length=1500)
    # Empty: a new random seed (another variant).
    seed: int | None = Field(None, ge=0, le=2**32 - 1)
    size: Literal["hd", "draft"] = "hd"
    # Forward, then back: twice as long from one generation (calm motion: smoke, water, flags).
    boomerang: bool = False
    # The point of the picture kept in view (the Ken Burns centre), in fractions of it.
    center: tuple[float, float] = (0.5, 0.5)
    # A generator other than the first enabled one, e.g. a paid one for one clip (ADR 0071).
    provider: str | None = Field(None, max_length=64)
    model: str = Field("", max_length=200)
    # The most a paid generator may spend on this clip, in USD.
    budget_usd: float | None = Field(None, ge=0, le=1000)


def full_motion_prompt(prompt: str) -> str:
    head = " ".join(prompt.split()).rstrip(" ,.")
    return f"{head}, {MOTION_TAIL}" if head else MOTION_TAIL


def start_picture(
    picture: Image.Image, size: tuple[int, int], center: tuple[float, float]
) -> bytes:
    """The first frame for the model: the picture cropped to its shape and size, as PNG."""
    width, height = size
    box = crop_box(picture.size, width / height, center)
    pw, ph = picture.size
    cropped = picture.crop(
        (round(box[0] * pw), round(box[1] * ph), round(box[2] * pw), round(box[3] * ph))
    ).resize(size, Image.Resampling.LANCZOS)
    out = io.BytesIO()
    cropped.save(out, format="PNG")
    return out.getvalue()


def clip_key(digest: str, params: AnimateParams, prompt: str, seed: int, model: str) -> str:
    fields = params.model_dump(exclude={"directory", "path", "prompt", "seed"})
    text = json.dumps(
        {
            "v": ANIMATE_VERSION,
            "picture": digest,
            "prompt": prompt,
            "seed": seed,
            "model": model,
            **fields,
        },
        sort_keys=True,
    )
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def source_index(index: int, count: int, frames: int, source_fps: float, fps: int) -> int:
    """The model's frame shown at the clip's frame `index` of `count`.

    In real time while the model's video is long enough; a longer clip stretches it evenly.
    """
    if count * source_fps <= frames * fps:
        return min(frames - 1, int(index * source_fps / fps))
    return min(frames - 1, index * frames // count)


def play_order(frames: int, boomerang: bool) -> list[int]:
    """The model's frames in the order they are shown: forward, then back for a boomerang."""
    forward = list(range(frames))
    return forward + forward[-2::-1] if boomerang and frames > 1 else forward


def model_duration_us(params: AnimateParams) -> int:
    """How much video the model has to make: half the clip for a boomerang."""
    return params.duration_us // 2 if params.boomerang else params.duration_us


def read_frames(path: Path) -> tuple[list[Image.Image], float]:
    """All frames of the model's video and its frame rate."""
    import av

    try:
        with av.open(str(path)) as container:
            stream = container.streams.video[0]
            rate = float(stream.average_rate or FPS)
            frames = [frame.to_image() for frame in container.decode(stream)]
    except (av.error.FFmpegError, IndexError, ValueError) as exc:  # type: ignore[attr-defined]
        raise ValueError(f"the generated video cannot be read: {exc}") from exc
    if not frames:
        raise ValueError("the generated video has no frames")
    return frames, rate or FPS


def write_clip(params: AnimateParams, raw: Path, out: Path, report: Report, stop: Stop) -> int:
    """The clip's video from the model's frames: its size, frame rate and length."""
    report(0.86, "frames")
    source, rate = read_frames(raw)
    if stop():
        raise ParallaxCancelledError
    width, height = params.width - params.width % 2, params.height - params.height % 2
    count = frame_count(params.duration_us, params.fps)
    cache: dict[int, Image.Image] = {}
    order = play_order(len(source), params.boomerang)

    def frame(index: int) -> Image.Image:
        src = order[source_index(index, count, len(order), rate, params.fps)]
        image = cache.get(src)
        if image is None:
            image = source[src]
            if image.size != (width, height):
                image = image.resize((width, height), Image.Resampling.LANCZOS)
            cache.clear()  # frames come in order: keep only the last one
            cache[src] = image
        return image

    def encode_report(part: float, message: str) -> None:
        # encode() reports 0.2..1 of its own work.
        report(0.88 + 0.12 * max(0.0, part - 0.2) / 0.8, message)

    encode(frame, count, out, params.fps, (width, height), encode_report, stop)
    return count


async def fetch_video(http: httpx.AsyncClient, url: str, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    size = 0
    try:
        async with http.stream("GET", url, timeout=300) as response:
            if response.status_code != 200:
                raise ProviderError(
                    "comfyui", "bad_response", f"video: HTTP {response.status_code}"
                )
            with part.open("wb") as file:
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_VIDEO_BYTES:
                        raise ProviderError("comfyui", "bad_response", "video too large")
                    file.write(chunk)
        part.replace(target)
    except httpx.HTTPError as exc:
        raise ProviderError("comfyui", "unavailable", f"video download: {exc}") from exc
    finally:
        part.unlink(missing_ok=True)


def make_handler(
    generators: VideoGenerators, http: httpx.AsyncClient, models: ModelManager | None
) -> Any:
    async def animate(ctx: JobContext) -> dict[str, Any]:
        params = AnimateParams(**ctx.params)
        folder = project_folder(params.directory)
        active = generators.pick(params.provider, params.model)
        if active is None:
            raise ValueError(
                "no video generator is enabled — open Settings → AI providers → Video generation"
            )
        provider, options = active
        if model_duration_us(params) > MAX_DURATION_US:
            raise ValueError(
                f"the clip is longer than {MAX_DURATION_US / 1e6:.0f} s — split it or play it"
                " forward and back"
            )
        source, data = read_picture(folder, params.path)
        digest = hashlib.sha256(data).hexdigest()
        seed = params.seed if params.seed is not None else random.randint(0, 2**31 - 1)
        prompt = full_motion_prompt(params.prompt)
        model = options.get("model") or provider.info.default_model or provider.info.id
        key = clip_key(digest, params, prompt, seed, model)
        out = folder / MEDIA_DIR / f"animate_{key}.mp4"
        width, height = params.width - params.width % 2, params.height - params.height % 2
        count = frame_count(params.duration_us, params.fps)
        result: dict[str, Any] = {
            "path": f"{MEDIA_DIR}/{out.name}",
            "width": width,
            "height": height,
            "duration_us": round(count * 1_000_000 / params.fps),
            "frames": count,
            "model": model,
            "seed": seed,
            "prompt": prompt,
            "source": params.path,
            "provider": provider.info.id,
            "cost_usd": None,
        }
        if out.is_file() and out.stat().st_size > 0:
            ctx.progress(1.0, "ready")
            return {**result, "reused": True}
        picture = open_picture(data)
        start = start_picture(picture, SIZES[params.size], params.center)
        raw = folder / RAW_DIR / f"{key}.mp4"
        if not (raw.is_file() and raw.stat().st_size > 0):
            if models is not None and provider.info.mode == "local":
                # The model runs in ComfyUI's process: free the VRAM our idle models hold.
                await models.unload_all()

            def progress(part: float, message: str) -> None:
                ctx.check_cancelled()
                ctx.progress(0.8 * part, message)

            meter = SpendMeter(provider, options, params.budget_usd)
            await meter.start()
            seconds = model_duration_us(params) / 1_000_000
            meter.price = meter.price * (10 if seconds > 5.05 else 5) if meter.paid_for else 0.0
            if (over := await meter.over_budget()) is not None:
                raise ValueError(over.replace("picture", "clip"))
            try:
                video = await provider.animate(
                    (f"{source.stem}.png", start),
                    prompt,
                    seed=seed,
                    frames=frames_for(model_duration_us(params)),
                    size=params.size,
                    options=options,
                    progress=progress,
                )
                ctx.check_cancelled()
                ctx.progress(0.82, "download")
                await fetch_video(http, video.download_url, raw)
                result["cost_usd"] = await meter.paid()
            except ProviderError as exc:
                raise ValueError(f"{exc.provider}: {exc.kind}: {exc.message}") from exc
            finally:
                # The next job may need the VRAM (Whisper, voices): ComfyUI lets its models go.
                await provider.free(options)
        out.parent.mkdir(parents=True, exist_ok=True)

        def work(report: Report, stop: Stop) -> dict[str, Any]:
            write_clip(params, raw, out, report, stop)
            return {**result, "reused": False}

        try:
            made = await run_in_thread(ctx, work)
        except ParallaxCancelledError:
            ctx.check_cancelled()
            raise
        # The model's own video is not needed once the clip is written.
        raw.unlink(missing_ok=True)
        log.info("Animated %s → %s (%d frames, seed %d)", source.name, out.name, count, seed)
        return made

    return animate


def register_animate(
    queue: JobQueue,
    generators: VideoGenerators,
    http: httpx.AsyncClient,
    models: ModelManager | None = None,
) -> None:
    # Generation holds the GPU: one heavy job at a time.
    queue.register("image.animate", make_handler(generators, http, models), JobPool.GPU)
