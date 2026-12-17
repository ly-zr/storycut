"""Frames of the main video track, drawn the way the canvas preview draws them.

A port of app/src/lib/compositor.ts on Pillow: the crop and Ken Burns window are cut out of
the picture with sub-pixel precision (`Image.resize` with a float box), colour filters follow
filters.py, the clip is then placed (scale, rotation, position: an affine `Image.transform`,
geometry.py), fades and transitions follow xfade's formulas (transitions.py). FFmpeg only
encodes the frames (ADR 0008).

Pictures are decoded once per clip and scaled down to the size the clip needs; video clips
are decoded by an FFmpeg process per clip. Frames are composed on a thread pool (Pillow and
numpy release the GIL) and handed out in order.
"""

from __future__ import annotations

import logging
import os
import subprocess
import threading
from collections import OrderedDict, deque
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from ..proc import NO_WINDOW
from ..project.schema import Asset, Clip
from .filters import FrameFilter, LutError, LutStore, look_of
from .fit import FIT_ASPECT, fit_background, fit_frame, is_blur_fit
from .geometry import (
    KenBurns,
    Placement,
    clip_end,
    clip_window,
    clips_at,
    fade_at,
    inverse_placement,
    ken_burns_of,
    normalize_transform,
    source_time,
)
from .gpu import decode_args as gpu_decode_args
from .gpu import scale_filter as gpu_scale_filter
from .gpu_compose import GpuCompositor
from .graphics import GraphicsRenderer
from .subtitles import SubtitleRenderer
from .transitions import from_clip_type, mask_shape, mix_weights, slide_offsets

log = logging.getLogger(__name__)

RESAMPLE = Image.Resampling.BICUBIC
MAX_CACHED_PICTURES = 12

Image.MAX_IMAGE_PIXELS = 400_000_000  # big archive scans are expected


class RenderError(Exception):
    pass


def frame_time(index: int, fps: int) -> int:
    """Timeline time of frame `index`, in microseconds."""
    return round(index * 1_000_000 / fps)


def frame_count(duration_us: int, fps: int) -> int:
    return max(1, -(-duration_us * fps // 1_000_000))


def asset_path(folder: Path, asset: Asset) -> Path:
    path = (folder / asset.path).resolve()
    if not path.is_relative_to(folder):
        raise RenderError(f"asset path is outside the project: {asset.path}")
    if not path.is_file():
        raise RenderError(f"missing file: {asset.path}")
    return path


def _cover_width(src_w: float, src_h: float, aspect: float) -> float:
    return src_h * aspect if src_w / src_h > aspect else src_w


def _needed_scale(
    w: float, h: float, out_w: int, aspect: float, detail: float, kept: tuple[float, float]
) -> float:
    """How much of a w x h source the closest window needs (the kept part after cropping)."""
    return min(1.0, out_w * detail / _cover_width(w * kept[0], h * kept[1], aspect))


def load_picture(
    path: Path,
    out_w: int,
    out_h: int,
    max_zoom: float,
    kept: tuple[float, float] = (1.0, 1.0),
) -> Image.Image:
    """Decodes a picture, scaled down to what the clip's closest window needs.

    `max_zoom` is the closest Ken Burns zoom times the clip's scale, `kept` the share of the
    width and height left after cropping. Windows are computed in the pixels of the returned
    image: view_rect scales with the picture, so the size it was decoded at does not change
    what the frame shows.
    """
    aspect = out_w / out_h
    with Image.open(path) as opened:
        if opened.format == "JPEG":
            # Let the JPEG decoder skip detail that would be thrown away anyway.
            w, h = opened.size
            need = _needed_scale(w, h, out_w, aspect, max_zoom, kept)
            opened.draft("RGB", (max(1, round(w * need)), max(1, round(h * need))))
        image = ImageOps.exif_transpose(opened.convert("RGB"))
    scale = _needed_scale(image.width, image.height, out_w, aspect, max_zoom, kept)
    if scale < 0.999:
        size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
        image = image.resize(size, Image.Resampling.LANCZOS)
    image.load()
    return image


class VideoReader:
    """Frames of a video clip from timeline time `start_us` on, one per output frame.

    With `gpu` the clip is decoded and scaled on the GPU (ADR 0121); when that process gives
    no frame at all (a codec NVDEC cannot read, say), the clip is read again on the CPU.
    """

    def __init__(
        self,
        ffmpeg: Path,
        path: Path,
        clip: Clip,
        start_us: int,
        fps: int,
        size: tuple[int, int],
        log_file: Path | None = None,
        gpu: bool = False,
    ) -> None:
        self.start_us = start_us
        self.fps = fps
        self.size = size
        self.gpu = gpu
        self._frame_bytes = size[0] * size[1] * 3
        self._index = -1
        self._last: bytes | None = None
        self._ffmpeg = ffmpeg
        self._path = path
        self._clip = clip
        self._proc = self._start(gpu)

    def command(self, gpu: bool) -> list[str]:
        seek = max(0.0, source_time(self._clip, self.start_us) / 1e6)
        w, h = self.size
        timing = f"setpts=(PTS-STARTPTS)/{self._clip.speed},fps={self.fps}"
        cmd = [str(self._ffmpeg), "-v", "error", "-nostdin"]
        if gpu:
            cmd += gpu_decode_args()
            vf = f"{timing},{gpu_scale_filter(w, h)},format=rgb24"
        else:
            vf = f"{timing},scale={w}:{h}:flags=bicubic,format=rgb24"
        cmd += ["-ss", f"{seek:.6f}", "-i", str(self._path)]
        return [*cmd, "-an", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]

    def _start(self, gpu: bool) -> subprocess.Popen[bytes]:
        return subprocess.Popen(
            self.command(gpu),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=NO_WINDOW,
        )

    def _read(self) -> bytes | None:
        if self._proc.stdout is None:
            return None
        data = self._proc.stdout.read(self._frame_bytes)
        if len(data) == self._frame_bytes:
            return data
        if self.gpu and self._index < 0:
            # Not one frame from the GPU: the same clip on the CPU.
            log.info("GPU decoding gave no frames for %s; decoding it on the CPU", self._path.name)
            self.close()
            self.gpu = False
            self._proc = self._start(False)
            return self._read()
        self._proc.stdout.close()
        self._proc.stdout = None
        return None

    def frame_at(self, t_us: int) -> bytes | None:
        """The frame shown at `t_us`; the last frame is held when the source ends."""
        want = round((t_us - self.start_us) * self.fps / 1_000_000)
        while self._index < want:
            data = self._read()
            if data is None:
                break
            self._last = data
            self._index += 1
        return self._last

    def close(self) -> None:
        if self._proc.poll() is None:
            self._proc.kill()
        self._proc.wait()


def probe_size(ffprobe: Path | None, path: Path) -> tuple[int, int]:
    if ffprobe is None:
        raise RenderError("ffprobe is needed to read video sizes")
    out = subprocess.run(
        [
            *(str(ffprobe), "-v", "error", "-select_streams", "v:0"),
            *("-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", str(path)),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        creationflags=NO_WINDOW,
    ).stdout.strip()
    try:
        w, h = (int(v) for v in out.split("x")[:2])
    except ValueError as exc:
        raise RenderError(f"cannot read the video size of {path.name}") from exc
    return w, h


@dataclass
class _Layer:
    """What one clip contributes to a frame: its picture (or video frame) and motion."""

    clip: Clip
    t: int
    image: Image.Image | None
    motion: KenBurns | None
    placement: Placement


class MainTrackRenderer:
    """Draws frames of the main video track at the output size."""

    def __init__(
        self,
        folder: Path,
        clips: list[Clip],
        assets: dict[str, Asset],
        size: tuple[int, int],
        fps: int,
        ffmpeg: Path,
        ffprobe: Path | None = None,
        workers: int | None = None,
        subtitles: SubtitleRenderer | None = None,
        graphics: GraphicsRenderer | None = None,
        gpu: bool = False,
        compositor: GpuCompositor | None = None,
    ) -> None:
        self.folder = folder
        # Frames sampled, faded and mixed on the GPU (ADR 0122).
        self.compositor = compositor
        # Video clips decoded and scaled on the GPU (ADR 0121).
        self.gpu = gpu
        self.subtitles = subtitles
        self.graphics = graphics
        self.clips = sorted(clips, key=lambda c: c.start_us)
        self._by_id = {c.id: c for c in self.clips}
        self.assets = assets
        self.w, self.h = size
        self.fps = fps
        self.ffmpeg = ffmpeg
        self.ffprobe = ffprobe
        self.workers = workers or max(2, min(8, (os.cpu_count() or 4) - 1))
        self._pictures: OrderedDict[tuple[str, float], Image.Image] = OrderedDict()
        self._videos: dict[str, VideoReader] = {}
        self._video_sizes: dict[str, tuple[int, int]] = {}
        self._black = Image.new("RGB", size)
        self._radial: np.ndarray | None = None
        self._lock = threading.Lock()
        self.luts = LutStore(folder)
        self._filter: FrameFilter | None = None
        # Blurred backgrounds of pictures (ADR 0088), by clip and decoded picture.
        self._backgrounds: OrderedDict[tuple[str, int], Image.Image] = OrderedDict()

    # -- sources ------------------------------------------------------------------------------
    def check_sources(self) -> None:
        """Fails early, with the file name, when a clip's file is missing."""
        for clip in self.clips:
            asset = self.assets.get(clip.asset_id or "")
            if asset is None:
                raise RenderError(f"clip {clip.id} refers to an unknown asset {clip.asset_id}")
            asset_path(self.folder, asset)
            lut = look_of(clip.filters).lut_path
            if lut is not None:
                try:
                    self.luts.load(lut)
                except LutError as exc:
                    raise RenderError(str(exc)) from exc

    def _picture(self, asset: Asset, motion: KenBurns | None, placement: Placement) -> Image.Image:
        detail = (motion.max_zoom if motion else 1.0) * max(1.0, placement.scale)
        kept = _kept(placement)
        key = (asset.id, detail, kept)
        found = self._pictures.get(key)
        if found is not None:
            self._pictures.move_to_end(key)
            return found
        image = load_picture(asset_path(self.folder, asset), self.w, self.h, detail, kept)
        self._pictures[key] = image
        while len(self._pictures) > MAX_CACHED_PICTURES:
            self._pictures.popitem(last=False)
        return image

    def _video_frame(
        self, clip: Clip, asset: Asset, motion: KenBurns | None, placement: Placement, t: int
    ) -> Image.Image:
        reader = self._videos.get(clip.id)
        if reader is None:
            path = asset_path(self.folder, asset)
            if asset.width and asset.height:
                src_w, src_h = asset.width, asset.height
            else:
                if asset.id not in self._video_sizes:
                    self._video_sizes[asset.id] = probe_size(self.ffprobe, path)
                src_w, src_h = self._video_sizes[asset.id]
            # Decoded at the size where the closest window is one output frame wide.
            zoom = (motion.max_zoom if motion else 1.0) * max(1.0, placement.scale)
            kept = _kept(placement)
            # A picture on a blurred background is shown in the long video's shape (ADR 0088).
            aspect = FIT_ASPECT if is_blur_fit(clip) else self.w / self.h
            scale = self.w * zoom / _cover_width(src_w * kept[0], src_h * kept[1], aspect)
            size = (max(2, round(src_w * scale / 2) * 2), max(2, round(src_h * scale / 2) * 2))
            reader = VideoReader(self.ffmpeg, path, clip, t, self.fps, size, gpu=self.gpu)
            self._videos[clip.id] = reader
        data = reader.frame_at(t)
        if data is None:
            return Image.new("RGB", reader.size)
        return Image.frombytes("RGB", reader.size, data)

    def _close_finished_videos(self, t: int) -> None:
        for clip_id in list(self._videos):
            clip = self._by_id[clip_id]
            if t >= clip_end(clip) or t < clip.start_us:
                self._videos.pop(clip_id).close()

    def close(self) -> None:
        for reader in self._videos.values():
            reader.close()
        self._videos.clear()
        self._pictures.clear()
        self._backgrounds.clear()

    def _layer(self, clip: Clip, t: int) -> _Layer:
        asset = self.assets.get(clip.asset_id or "")
        motion = ken_burns_of(clip.motion)
        placement = normalize_transform(clip.transform)
        image: Image.Image | None = None
        if asset is not None and asset.kind == "video":
            image = self._video_frame(clip, asset, motion, placement, t)
        elif asset is not None and asset.kind == "image":
            image = self._picture(asset, motion, placement)
        return _Layer(clip, t, image, motion, placement)

    # -- drawing (thread-safe: only reads the prepared sources) --------------------------------
    def _draw(self, layer: _Layer) -> Image.Image:
        image = layer.image
        if image is None:
            return self._black
        clip = layer.clip
        if is_blur_fit(clip):
            frame = fit_frame(clip, layer.t, image, (self.w, self.h), self._background(clip, image))
        else:
            rect = clip_window(clip, layer.t, image.width, image.height, self.w / self.h)
            box = (
                max(0.0, rect.x),
                max(0.0, rect.y),
                min(float(image.width), rect.x + rect.w),
                min(float(image.height), rect.y + rect.h),
            )
            frame = image.resize((self.w, self.h), RESAMPLE, box=box)
        alpha = fade_at(clip, layer.t)
        look = look_of(clip.filters)
        if not look.identity:
            frame = self._frame_filter().apply(frame, look, layer.t, alpha)
        elif alpha < 1:
            frame = frame.point(_scale_lut(alpha, 0.0))
        if layer.placement.placed:
            frame = self._place(frame, layer.placement)
        return frame

    def _background(self, clip: Clip, image: Image.Image) -> Image.Image:
        """The blurred background of a clip; a picture's is made once, a video's every frame."""
        asset = self.assets.get(clip.asset_id or "")
        if asset is None or asset.kind != "image":
            return fit_background(clip, image, (self.w, self.h))
        key = (clip.id, id(image))
        with self._lock:
            found = self._backgrounds.get(key)
        if found is not None:
            return found
        made = fit_background(clip, image, (self.w, self.h))
        with self._lock:
            self._backgrounds[key] = made
            while len(self._backgrounds) > MAX_CACHED_PICTURES:
                self._backgrounds.popitem(last=False)
        return made

    def _place(self, frame: Image.Image, placement: Placement) -> Image.Image:
        """The clip frame scaled, rotated and moved onto black (transform.ts)."""
        xx, xy, x0, yx, yy, y0 = inverse_placement(placement, self.w, self.h)
        # Strong shrinking: halve the frame first (box filter), as mipmaps do in the preview.
        k = 1
        while placement.scale * k * 2 <= 1 and k < 16:
            k *= 2
        if k > 1:
            frame = frame.reduce(k)
            xx, xy, x0, yx, yy, y0 = (v / k for v in (xx, xy, x0, yx, yy, y0))
        return frame.transform(
            (self.w, self.h),
            Image.Transform.AFFINE,
            (xx, xy, x0, yx, yy, y0),
            resample=RESAMPLE,
            fillcolor=(0, 0, 0),
        )

    def _frame_filter(self) -> FrameFilter:
        with self._lock:
            if self._filter is None:
                self._filter = FrameFilter((self.w, self.h), self.luts)
            return self._filter

    def _radial_distance(self) -> np.ndarray:
        with self._lock:
            if self._radial is None:
                ys, xs = np.mgrid[0 : self.h, 0 : self.w].astype(np.float32)
                z = np.hypot(self.w / 2, self.h / 2)
                self._radial = np.hypot(xs - self.w / 2, ys - self.h / 2) / z
            return self._radial

    def _mix(self, kind: str, t: float, a: Image.Image, b: Image.Image) -> Image.Image:
        shape = mask_shape(kind)
        w, h = self.w, self.h
        if shape == "slide":
            off_a, off_b = slide_offsets(kind, t)
            frame = Image.new("RGB", (w, h))
            frame.paste(a, (round(off_a * w), 0))
            frame.paste(b, (round(off_b * w), 0))
            return frame
        if shape == "none":
            wa, wb, wc = (float(v) for v in mix_weights(kind, t, 0.0, 0.0, w, h))
            total = wa + wb
            if total <= 1e-6:
                level = round(min(1.0, wc) * 255)
                return Image.new("RGB", (w, h), (level, level, level))
            blended = Image.blend(a, b, wb / total)
            if abs(total - 1) < 1e-6 and wc == 0:
                return blended
            return blended.point(_scale_lut(total, wc))
        if shape == "horizontal":
            weights = mix_weights(kind, t, np.arange(w, dtype=np.float64), 0.0, w, h)[1]
            row = np.round(weights * 255).astype(np.uint8)
            mask = np.ascontiguousarray(np.broadcast_to(row, (h, w)))
        else:
            d = self._radial_distance()
            p = 1 - min(1.0, max(0.0, t))
            q = (p - 0.5) * 3
            x = d + q if kind == "circleopen" else 1 - d + q
            x = np.clip(x, 0, 1)
            weight_a = x * x * (3 - 2 * x)
            mask = np.round((1 - weight_a) * 255).astype(np.uint8)
        return Image.composite(b, a, Image.fromarray(mask, "L"))

    def _simple(self, layer: _Layer) -> bool:
        """A layer the GPU draws whole: a window of a picture or video frame with a fade."""
        clip = layer.clip
        return (
            layer.image is not None
            and not is_blur_fit(clip)
            and not layer.placement.placed
            and look_of(clip.filters).identity
        )

    def _gpu_layer(self, gpu: GpuCompositor, layer: _Layer) -> object:
        if not self._simple(layer):
            return gpu.frame(self._draw(layer))
        image = layer.image
        assert image is not None
        asset = self.assets.get(layer.clip.asset_id or "")
        still = asset is not None and asset.kind == "image"
        texture = gpu.upload(image) if still else gpu.frame(image)
        rect = clip_window(layer.clip, layer.t, image.width, image.height, self.w / self.h)
        return gpu.window(texture, rect, fade_at(layer.clip, layer.t))

    def _gpu_frame(
        self, gpu: GpuCompositor, layers: list[_Layer], kind: str | None, progress: float
    ) -> Image.Image | None:
        """The frame composed on the GPU, or None when no layer gains from it."""
        if not any(self._simple(layer) for layer in layers):
            return None
        if len(layers) == 1 or kind is None:
            return gpu.download(self._gpu_layer(gpu, layers[-1]))
        a, b = (self._gpu_layer(gpu, layer) for layer in layers[:2])
        return gpu.download(gpu.mix(kind, progress, a, b))

    def _compose(self, layers: list[_Layer], kind: str | None, progress: float, t: int) -> bytes:
        gpu_frame = (
            self._gpu_frame(self.compositor, layers, kind, progress)
            if self.compositor is not None and layers
            else None
        )
        if gpu_frame is not None:
            frame = gpu_frame
        elif not layers:
            frame = self._black
        elif len(layers) == 1 or kind is None:
            frame = self._draw(layers[-1])
        else:
            frame = self._mix(kind, progress, self._draw(layers[0]), self._draw(layers[1]))
        if self.graphics is not None:
            frame = self.graphics.draw(frame, t)
        if self.subtitles is not None:
            frame = self.subtitles.draw(frame, t)
        return frame.tobytes()

    # -- frames ------------------------------------------------------------------------------
    def _plan(self, t: int) -> tuple[list[_Layer], str | None, float]:
        active = clips_at(self.clips, t)
        if not active:
            return [], None, 0.0
        b = active[-1]
        a = active[-2] if len(active) > 1 else None
        kind = from_clip_type(b.transition_in.type if b.transition_in else None)
        duration = b.transition_in.duration_us if b.transition_in else 0
        if a is None or kind is None or duration <= 0 or t >= b.start_us + duration:
            return [self._layer(b, t)], None, 0.0
        return [self._layer(a, t), self._layer(b, t)], kind, (t - b.start_us) / duration

    def frames(
        self, first: int, last: int, stop: Callable[[], bool] | None = None
    ) -> Iterator[bytes]:
        """RGB24 frames `first`..`last - 1`, in order."""
        pending: deque[Future[bytes]] = deque()
        with ThreadPoolExecutor(self.workers, thread_name_prefix="render") as pool:
            try:
                for index in range(first, last):
                    if stop is not None and stop():
                        raise RenderError("stopped")
                    t = frame_time(index, self.fps)
                    self._close_finished_videos(t)
                    layers, kind, progress = self._plan(t)
                    pending.append(pool.submit(self._compose, layers, kind, progress, t))
                    while len(pending) > self.workers * 2:
                        yield pending.popleft().result()
                while pending:
                    yield pending.popleft().result()
            finally:
                for future in pending:
                    future.cancel()
                self.close()


def _kept(placement: Placement) -> tuple[float, float]:
    """Share of the source's width and height left after cropping."""
    left, top, right, bottom = placement.crop
    return (1 - left - right, 1 - top - bottom)


_LUTS: dict[tuple[int, int], list[int]] = {}


def _scale_lut(gain: float, add: float) -> list[int]:
    """A point() table for v·gain + add·255, for all three channels."""
    key = (round(gain * 4096), round(add * 4096))
    lut = _LUTS.get(key)
    if lut is None:
        one = [min(255, max(0, round(v * gain + add * 255))) for v in range(256)]
        lut = one * 3
        if len(_LUTS) > 4096:
            _LUTS.clear()
        _LUTS[key] = lut
    return lut
