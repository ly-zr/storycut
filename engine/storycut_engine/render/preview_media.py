"""Media for the editor: proxies, timeline thumbnails and audio waveforms (ADR 0010).

- Proxies are light copies for the preview: pictures fit in 1280 px (JPEG), videos are
  re-encoded to 540p all-intra H.264, so seeking is instant. The final render always reads
  the originals.
- Thumbnails (small JPEG frames) and waveforms (peaks per 10 ms) are cached on disk in the
  project's `cache/` folder. A cache file name is a hash of the source path, its size and
  modification time and the request, so a changed source gets a new entry.

Thumbnails and waveforms are decoded in-process with Pillow and PyAV: on Windows a new
FFmpeg process costs seconds of security scanning, and the timeline asks for hundreds.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import os
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps
from pydantic import BaseModel, ConfigDict, Field

from ..ffmpeg import find_tool
from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..pipeline.voice import project_folder
from ..proc import NO_WINDOW
from .gpu import gpu_decode

log = logging.getLogger(__name__)

PROXY_DIR = "proxies"
THUMB_DIR = "cache/thumbs"
WAVE_DIR = "cache/waves"
# Bump when the output changes, so cached files are made again.
CACHE_VERSION = 1

PROXY_IMAGE_MAX = 1280
PROXY_VIDEO_HEIGHT = 540
# Pictures browsers show as they are; anything else (TIFF...) always gets a proxy.
BROWSER_IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"}
THUMB_HEIGHTS = (48, 72, 96, 144)
PEAKS_PER_SECOND = 100
# Waveforms of very long files are cut here (3 hours).
MAX_WAVE_SECONDS = 3 * 3600


class MediaError(Exception):
    """A source cannot be read or decoded."""


def project_file(directory: str, path: str) -> tuple[Path, Path]:
    """The project folder and a file inside it; refuses paths that leave the folder."""
    folder = project_folder(directory)
    target = (folder / path).resolve()
    if not target.is_relative_to(folder):
        raise PermissionError("path is outside the project")
    if not target.is_file():
        raise FileNotFoundError(path)
    return folder, target


def _key(source: Path, *request: object) -> str:
    stat = source.stat()
    data = repr((CACHE_VERSION, str(source), stat.st_size, stat.st_mtime_ns, request))
    return hashlib.sha1(data.encode()).hexdigest()[:20]


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def _jpeg(picture: Image.Image, quality: int = 82) -> bytes:
    from io import BytesIO

    out = BytesIO()
    picture.convert("RGB").save(out, "JPEG", quality=quality, optimize=True)
    return out.getvalue()


def _video_frame(source: Path, at_us: int) -> Image.Image:
    """The frame of a video at a time (the last one past the end), decoded with PyAV."""
    try:
        import av  # faster-whisper's dependency, bundled with the engine
    except ImportError as exc:  # pragma: no cover - only when the bundle is broken
        raise MediaError(f"PyAV is not available: {exc}") from exc
    try:
        with av.open(str(source)) as container:
            stream = container.streams.video[0]
            stream.thread_type = "AUTO"
            base = stream.time_base
            if at_us > 0 and base:
                container.seek(int(at_us / 1e6 / base), stream=stream, backward=True)
            picked = None
            for frame in container.decode(stream):
                picked = frame
                if frame.time is None or frame.time * 1e6 >= at_us:
                    break
            if picked is None:
                raise MediaError("no video frames")
            return picked.to_image()
    except (av.error.FFmpegError, IndexError, OSError) as exc:
        raise MediaError(f"cannot decode {source.name}: {exc}") from exc


def thumbnail(folder: Path, source: Path, kind: str, at_us: int, height: int) -> Path:
    """A small JPEG frame of a picture or video, cached in cache/thumbs/."""
    height = min((h for h in THUMB_HEIGHTS if h >= height), default=THUMB_HEIGHTS[-1])
    at_us = max(0, at_us) if kind == "video" else 0
    # Video frames are cached per 0.5 s, enough for a timeline.
    at_us = at_us // 500_000 * 500_000
    out = folder / THUMB_DIR / f"{_key(source, kind, at_us, height)}.jpg"
    if out.is_file():
        return out
    if kind == "video":
        picture = _video_frame(source, at_us)
    else:
        try:
            with Image.open(source) as opened:
                opened.draft("RGB", (height * 4, height))  # fast JPEG downscale on load
                picture = ImageOps.exif_transpose(opened).convert("RGB")
        except OSError as exc:
            raise MediaError(f"cannot read {source.name}: {exc}") from exc
    width = max(1, round(picture.width * height / max(1, picture.height)))
    picture = picture.resize((min(width, height * 4), height), Image.Resampling.BILINEAR)
    _atomic_write(out, _jpeg(picture, 78))
    return out


def peaks_from_samples(
    samples: np.ndarray, sample_rate: int, rate: int = PEAKS_PER_SECOND
) -> bytes:
    """Peaks of mono float samples (-1..1): one byte 0..255 per 1/rate second.

    The same function is in app/src/lib/peaks.ts (web version and tests).
    """
    if samples.size == 0 or sample_rate <= 0:
        return b""
    count = int(np.ceil(samples.size * rate / sample_rate))
    edges = (np.arange(count + 1) * sample_rate / rate).astype(np.int64)
    edges[-1] = samples.size
    magnitude = np.abs(samples.astype(np.float32))
    # Maximum of every bucket; empty buckets (rounding) get 0.
    starts = np.minimum(edges[:-1], samples.size - 1)
    peaks = np.maximum.reduceat(magnitude, starts)
    peaks[edges[1:] <= edges[:-1]] = 0
    return np.clip(np.round(peaks * 255), 0, 255).astype(np.uint8).tobytes()


def _decode_mono(source: Path) -> tuple[np.ndarray, int]:
    try:
        import av
    except ImportError as exc:  # pragma: no cover
        raise MediaError(f"PyAV is not available: {exc}") from exc
    rate = 8000  # peaks need little: 8 kHz keeps decoding fast
    try:
        with av.open(str(source)) as container:
            stream = container.streams.audio[0]
            resampler = av.AudioResampler(format="flt", layout="mono", rate=rate)
            chunks: list[np.ndarray] = []
            total = 0
            limit = MAX_WAVE_SECONDS * rate
            for frame in container.decode(stream):
                for out in resampler.resample(frame):
                    data = out.to_ndarray().reshape(-1)
                    chunks.append(data)
                    total += data.size
                if total >= limit:
                    break
            for out in resampler.resample(None):
                chunks.append(out.to_ndarray().reshape(-1))
    except (av.error.FFmpegError, IndexError, OSError) as exc:
        raise MediaError(f"cannot decode {source.name}: {exc}") from exc
    samples = np.concatenate(chunks)[:limit] if chunks else np.zeros(0, np.float32)
    return samples, rate


def waveform(folder: Path, source: Path) -> dict[str, Any]:
    """Peaks of an audio (or video) file, cached in cache/waves/."""
    out = folder / WAVE_DIR / f"{_key(source, PEAKS_PER_SECOND)}.bin"
    if out.is_file():
        data = out.read_bytes()
    else:
        samples, rate = _decode_mono(source)
        data = peaks_from_samples(samples, rate)
        _atomic_write(out, data)
    return {"rate": PEAKS_PER_SECOND, "peaks": base64.b64encode(data).decode("ascii")}


# -- proxies --------------------------------------------------------------------------------
def proxy_name(path: str, suffix: str) -> str:
    """proxies/<stem>-<hash>.<suffix>: unique per source path, readable in the folder."""
    stem = Path(path).stem[:60] or "media"
    digest = hashlib.sha1(path.encode()).hexdigest()[:8]
    return f"{PROXY_DIR}/{stem}-{digest}.{suffix}"


def needs_image_proxy(source: Path, width: int | None, height: int | None) -> bool:
    if source.suffix.lower() not in BROWSER_IMAGES:
        return True
    if width is None or height is None:
        try:
            with Image.open(source) as opened:
                width, height = opened.size
        except OSError:
            return False
    return max(width, height) > PROXY_IMAGE_MAX


def make_image_proxy(folder: Path, path: str) -> str:
    source = folder / path
    rel = proxy_name(path, "jpg")
    out = folder / rel
    if out.is_file() and out.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return rel
    try:
        with Image.open(source) as opened:
            opened.draft("RGB", (PROXY_IMAGE_MAX, PROXY_IMAGE_MAX))
            picture = ImageOps.exif_transpose(opened).convert("RGB")
    except OSError as exc:
        raise MediaError(f"cannot read {path}: {exc}") from exc
    picture.thumbnail((PROXY_IMAGE_MAX, PROXY_IMAGE_MAX), Image.Resampling.LANCZOS)
    _atomic_write(out, _jpeg(picture, 85))
    return rel


def video_proxy_command(ffmpeg: Path, source: Path, out: Path, gpu: bool = False) -> list[str]:
    """540p all-intra H.264 (every frame a keyframe), AAC sound kept for later tracks.

    With `gpu` the source is decoded by NVDEC (ADR 0121); FFmpeg's plain `-hwaccel cuda`
    falls back to the CPU decoder by itself for a codec the GPU cannot read.
    """
    decode = ["-hwaccel", "cuda"] if gpu else []
    return [
        str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y", *decode, "-i", str(source),
        "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", f"scale=-2:'min({PROXY_VIDEO_HEIGHT},ih)':flags=bilinear,format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-tune", "fastdecode", "-crf", "26",
        "-g", "1", "-keyint_min", "1",
        "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(out),
    ]  # fmt: skip


def make_video_proxy(folder: Path, path: str, ffmpeg: Path, stop: Callable[[], bool]) -> str:
    source = folder / path
    rel = proxy_name(path, "mp4")
    out = folder / rel
    if out.is_file() and out.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return rel
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.stem}.tmp.mp4")
    proc = subprocess.Popen(
        video_proxy_command(ffmpeg, source, tmp, gpu_decode(ffmpeg)),
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=NO_WINDOW,
    )  # fmt: skip
    try:
        while True:
            try:
                _, err = proc.communicate(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                if stop():
                    proc.kill()
                    proc.communicate()
                    tmp.unlink(missing_ok=True)
                    raise InterruptedError("cancelled") from None
    finally:
        if proc.poll() is None:
            proc.kill()
    if proc.returncode != 0:
        tmp.unlink(missing_ok=True)
        tail = err.decode("utf-8", "replace").strip()[-400:]
        raise MediaError(f"proxy of {path} failed: {tail}")
    os.replace(tmp, out)
    return rel


class ProxyAsset(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    kind: str = Field(pattern=r"^(image|video)$")
    path: str = Field(min_length=1, max_length=500)
    width: int | None = None
    height: int | None = None


class ProxyParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    assets: list[ProxyAsset] = Field(min_length=1, max_length=2000)


def make_proxies(
    folder: Path,
    params: ProxyParams,
    ffmpeg_dir: Path | None,
    report: Callable[[float, str], None],
    stop: Callable[[], bool],
) -> dict[str, Any]:
    """Proxies of assets: {asset_id: proxy path | None (the original is light enough)}."""
    proxies: dict[str, str | None] = {}
    errors: dict[str, str] = {}
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    total = len(params.assets)
    for index, asset in enumerate(params.assets):
        if stop():
            raise InterruptedError("cancelled")
        report(index / total, f"{index + 1}/{total} {Path(asset.path).name}")
        try:
            _, source = project_file(str(folder), asset.path)
            if asset.kind == "image":
                light = not needs_image_proxy(source, asset.width, asset.height)
                proxies[asset.id] = None if light else make_image_proxy(folder, asset.path)
            elif ffmpeg is None:
                errors[asset.id] = "FFmpeg not found"
            else:
                proxies[asset.id] = make_video_proxy(folder, asset.path, ffmpeg, stop)
        except (MediaError, OSError, PermissionError) as exc:
            log.warning("Proxy of %s failed: %s", asset.path, exc)
            errors[asset.id] = str(exc)[:300]
    report(1.0, f"{total} file(s)")
    return {"proxies": proxies, "errors": errors}


def register_preview_media(queue: JobQueue, ffmpeg_dir: Path | None) -> None:
    from .export import run_in_thread

    async def handler(ctx: JobContext) -> dict[str, Any]:
        params = ProxyParams(**ctx.params)
        folder = project_folder(params.directory)
        return await run_in_thread(
            ctx, lambda report, stop: make_proxies(folder, params, ffmpeg_dir, report, stop)
        )

    queue.register("media.proxy", handler, JobPool.CPU)


# -- trimming a long video into a new asset (ADR 0083) --------------------------------------
# Archive films run for an hour; a scene needs seconds. `media.trim` cuts a fragment into a new
# file in media/, re-encoded so the cut is frame-exact (stream copy cuts only at keyframes).

MIN_TRIM_US = 200_000


class TrimParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    path: str = Field(min_length=1, max_length=500)
    start_us: int = Field(ge=0)
    end_us: int = Field(gt=0)


def trim_name(path: str, start_us: int, end_us: int) -> str:
    stem = Path(path).stem[:60]
    return f"media/{stem}_cut_{start_us // 1000}-{end_us // 1000}.mp4"


def trim_command(ffmpeg: Path, source: Path, out: Path, start_us: int, end_us: int) -> list[str]:
    return [
        str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y",
        "-ss", f"{start_us / 1e6:.3f}", "-i", str(source), "-t", f"{(end_us - start_us) / 1e6:.3f}",
        "-map", "0:v:0", "-map", "0:a:0?",
        "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out),
    ]  # fmt: skip


def trim_video(
    folder: Path,
    params: TrimParams,
    ffmpeg_dir: Path | None,
    report: Callable[[float, str], None],
    stop: Callable[[], bool],
) -> dict[str, Any]:
    from ..pipeline.library import ImportFailed, probe

    if params.end_us - params.start_us < MIN_TRIM_US:
        raise MediaError("the fragment is too short")
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    if ffmpeg is None:
        raise MediaError("FFmpeg not found")
    _, source = project_file(str(folder), params.path)
    rel = trim_name(params.path, params.start_us, params.end_us)
    out = folder / rel
    if not out.is_file():
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(f".{out.stem}.tmp.mp4")
        report(0.1, Path(params.path).name)
        proc = subprocess.Popen(
            trim_command(ffmpeg, source, tmp, params.start_us, params.end_us),
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=NO_WINDOW,
        )  # fmt: skip
        try:
            while True:
                try:
                    _, err = proc.communicate(timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    if stop():
                        proc.kill()
                        proc.communicate()
                        tmp.unlink(missing_ok=True)
                        raise InterruptedError("cancelled") from None
        finally:
            if proc.poll() is None:
                proc.kill()
        if proc.returncode != 0:
            tmp.unlink(missing_ok=True)
            tail = err.decode("utf-8", "replace").strip()[-400:]
            raise MediaError(f"trim of {params.path} failed: {tail}")
        os.replace(tmp, out)
    try:
        info = probe(out, "video")
    except ImportFailed as exc:
        raise MediaError(str(exc)) from exc
    report(1.0, rel)
    return {"path": rel, "kind": "video", **info}


def register_trim(queue: JobQueue, ffmpeg_dir: Path | None) -> None:
    from .export import run_in_thread

    async def handler(ctx: JobContext) -> dict[str, Any]:
        params = TrimParams(**ctx.params)
        folder = project_folder(params.directory)
        return await run_in_thread(
            ctx, lambda report, stop: trim_video(folder, params, ffmpeg_dir, report, stop)
        )

    queue.register("media.trim", handler, JobPool.CPU)
