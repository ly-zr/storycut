"""Frame composition on the GPU (ADR 0122, path B).

The Ken Burns window of every frame, the clip fade and the transition mix were drawn by PIL
on the CPU. When PyTorch with CUDA is installed (it comes with the local image models), the
pictures are uploaded to video memory once and every frame is sampled, faded and mixed
there; only the finished frame comes back for the graphics, subtitles and the encoder.
Layers the GPU path does not cover (colour filters, transform, blurred background, slide
transitions) are drawn on the CPU as before. `STORYCUT_GPU_COMPOSE=0` turns it off.
"""

from __future__ import annotations

import functools
import logging
import os
import threading
from collections import OrderedDict
from typing import Any

import numpy as np
from PIL import Image

from .geometry import Rect
from .transitions import mask_shape, mix_weights, slide_offsets

log = logging.getLogger(__name__)

ENV_SWITCH = "STORYCUT_GPU_COMPOSE"
MAX_TEXTURES = 6


def switched_off() -> bool:
    return os.environ.get(ENV_SWITCH, "").strip().lower() in ("0", "off", "false", "no")


@functools.cache
def gpu_compose_problem() -> str | None:
    """Why frames cannot be composed on the GPU, or None when they can."""
    if switched_off():
        return f"turned off by {ENV_SWITCH}"
    try:
        import torch  # type: ignore[import-not-found]
    except ImportError:
        return "PyTorch is not installed (it comes with the local image models)"
    try:
        if not torch.cuda.is_available():
            return "PyTorch sees no CUDA GPU"
        probe = torch.zeros((1, 3, 8, 8), device="cuda")
        torch.nn.functional.grid_sample(
            probe, torch.zeros((1, 2, 2, 2), device="cuda"), mode="bicubic", align_corners=False
        )
    except Exception as exc:
        log.info("GPU composition is not available: %s", exc)
        return str(exc)[:300]
    log.info("frames are composed on the GPU (CUDA)")
    return None


def source_axis(start: float, length: float, src: int, out: int) -> np.ndarray:
    """Normalized (-1..1, align_corners=False) source coordinates of `out` output pixels.

    Pixel `i` of the output samples the source at `start + (i + 0.5) * length / out`, the
    same mapping PIL's `resize(box=...)` uses.
    """
    centers = start + (np.arange(out, dtype=np.float64) + 0.5) * length / out
    return (centers * 2 / src - 1).astype(np.float32)


def clamped_box(rect: Rect, width: int, height: int) -> tuple[float, float, float, float]:
    """The window clamped to the picture, as the CPU path does."""
    x0 = max(0.0, rect.x)
    y0 = max(0.0, rect.y)
    x1 = min(float(width), rect.x + rect.w)
    y1 = min(float(height), rect.y + rect.h)
    return x0, y0, max(1e-6, x1 - x0), max(1e-6, y1 - y0)


class GpuCompositor:
    """Samples, fades and mixes frames in video memory (thread-safe)."""

    def __init__(self, size: tuple[int, int]) -> None:
        import torch  # type: ignore[import-not-found]

        self.torch: Any = torch
        self.f: Any = torch.nn.functional
        self.w, self.h = size
        self.device = torch.device("cuda")
        self._textures: OrderedDict[int, tuple[Image.Image, Any]] = OrderedDict()
        self._lock = threading.Lock()
        self._radial: Any = None

    # -- sources ---------------------------------------------------------------------------
    def upload(self, image: Image.Image) -> Any:
        """1x3xHxW float tensor of a picture; pictures stay in video memory between frames."""
        key = id(image)
        with self._lock:
            found = self._textures.get(key)
            if found is not None and found[0] is image:
                self._textures.move_to_end(key)
                return found[1]
        tensor = self._to_tensor(image)
        with self._lock:
            # The image is kept with its tensor so its id is not reused while cached.
            self._textures[key] = (image, tensor)
            while len(self._textures) > MAX_TEXTURES:
                self._textures.popitem(last=False)
        return tensor

    def frame(self, image: Image.Image) -> Any:
        """A one-off frame (video, or a layer drawn on the CPU), not cached."""
        return self._to_tensor(image)

    def _to_tensor(self, image: Image.Image) -> Any:
        data = np.asarray(image.convert("RGB"))
        tensor = self.torch.from_numpy(data).to(self.device, non_blocking=True)
        return tensor.permute(2, 0, 1).unsqueeze(0).float()

    # -- drawing ----------------------------------------------------------------------------
    def window(self, texture: Any, rect: Rect, alpha: float) -> Any:
        """The Ken Burns window of a picture at the output size, faded by `alpha`."""
        torch = self.torch
        _, _, src_h, src_w = texture.shape
        x0, y0, bw, bh = clamped_box(rect, src_w, src_h)
        gx = torch.from_numpy(source_axis(x0, bw, src_w, self.w)).to(self.device)
        gy = torch.from_numpy(source_axis(y0, bh, src_h, self.h)).to(self.device)
        grid = torch.stack(
            (gx.view(1, -1).expand(self.h, -1), gy.view(-1, 1).expand(-1, self.w)), dim=-1
        ).unsqueeze(0)
        out = self.f.grid_sample(
            texture, grid, mode="bicubic", padding_mode="border", align_corners=False
        )
        if alpha < 1:
            out = out * alpha
        return out

    def _radial_distance(self) -> Any:
        with self._lock:
            if self._radial is None:
                torch = self.torch
                ys = torch.arange(self.h, device=self.device, dtype=torch.float32).view(-1, 1)
                xs = torch.arange(self.w, device=self.device, dtype=torch.float32).view(1, -1)
                z = float(np.hypot(self.w / 2, self.h / 2))
                self._radial = torch.hypot(xs - self.w / 2, ys - self.h / 2) / z
            return self._radial

    def mix(self, kind: str, t: float, a: Any, b: Any) -> Any:
        """The transition between two frames, as `MainTrackRenderer._mix` draws it."""
        torch = self.torch
        shape = mask_shape(kind)
        if shape == "slide":
            off_a, off_b = slide_offsets(kind, t)
            out = torch.zeros_like(a)
            for frame, off in ((a, off_a), (b, off_b)):
                dx = round(off * self.w)
                if dx >= self.w or dx <= -self.w:
                    continue
                if dx >= 0:
                    out[..., dx:] = frame[..., : self.w - dx]
                else:
                    out[..., : self.w + dx] = frame[..., -dx:]
            return out
        if shape == "none":
            wa, wb, wc = (float(v) for v in mix_weights(kind, t, 0.0, 0.0, self.w, self.h))
            total = wa + wb
            if total <= 1e-6:
                return torch.full_like(a, round(min(1.0, wc) * 255))
            return (a * (wa / total) + b * (wb / total)) * total + wc * 255
        if shape == "horizontal":
            weights = mix_weights(kind, t, np.arange(self.w, dtype=np.float64), 0.0, self.w, self.h)
            row = np.round(np.asarray(weights[1]) * 255) / 255
            mask = torch.from_numpy(row.astype(np.float32)).to(self.device).view(1, 1, 1, -1)
        else:
            d = self._radial_distance()
            p = 1 - min(1.0, max(0.0, t))
            q = (p - 0.5) * 3
            x = d + q if kind == "circleopen" else 1 - d + q
            x = x.clamp(0, 1)
            mask = (1 - x * x * (3 - 2 * x)).view(1, 1, self.h, self.w)
        return a + (b - a) * mask

    def download(self, frame: Any) -> Image.Image:
        """The finished frame back in system memory, rounded to 8 bits."""
        data = frame.round().clamp(0, 255).to(self.torch.uint8)[0].permute(1, 2, 0)
        return Image.fromarray(data.contiguous().cpu().numpy(), "RGB")


def gpu_compositor(size: tuple[int, int]) -> GpuCompositor | None:
    """A compositor when the GPU path works, else None (the reason is logged once)."""
    if gpu_compose_problem() is not None:
        return None
    try:
        return GpuCompositor(size)
    except Exception as exc:
        log.info("GPU composition failed to start: %s", exc)
        return None
