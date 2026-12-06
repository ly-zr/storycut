"""Colour filters of picture clips, as app/src/lib/filters.ts draws them (ADR 0013).

The same maths on sRGB values 0..1 and in the same fixed order: blur (on the scaled frame),
LUT, eq, colour balance, vignette, grain. tests/fixtures/render_parity.json holds what the
TypeScript code computes for sample pixels; test_render.py checks these functions against it.
"""

from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter

from ..project.schema import Filter

BLUR_SIGMA = 0.01
COLOR_GAIN = 0.3
GRAIN_SPREAD = 0.25
GRAIN_RATE = 24
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
MAX_LUT_SIZE = 65

_SPECS: dict[str, dict[str, tuple[float, float, float]]] = {
    # name: (min, max, default)
    "blur": {"amount": (0, 1, 0)},
    "lut": {"intensity": (0, 1, 1)},
    "eq": {
        "brightness": (-1, 1, 0),
        "contrast": (0, 2, 1),
        "saturation": (0, 2, 1),
        "gamma": (0.2, 5, 1),
    },
    "color": {"temperature": (-1, 1, 0), "tint": (-1, 1, 0)},
    "vignette": {"amount": (0, 1, 0), "size": (0, 0.95, 0.5)},
    "grain": {"amount": (0, 1, 0)},
}


class LutError(Exception):
    pass


@dataclass(frozen=True)
class Look:
    blur: float = 0.0
    lut_path: str | None = None
    lut_intensity: float = 1.0
    brightness: float = 0.0
    contrast: float = 1.0
    saturation: float = 1.0
    gamma: float = 1.0
    temperature: float = 0.0
    tint: float = 0.0
    vignette: float = 0.0
    vignette_size: float = 0.5
    grain: float = 0.0

    @property
    def pointwise_identity(self) -> bool:
        return (
            (self.lut_path is None or self.lut_intensity == 0)
            and self.brightness == 0
            and self.contrast == 1
            and self.saturation == 1
            and self.gamma == 1
            and self.temperature == 0
            and self.tint == 0
            and self.vignette == 0
            and self.grain == 0
        )

    @property
    def identity(self) -> bool:
        return self.blur == 0 and self.pointwise_identity


def _num(params: dict[str, Any], kind: str, name: str) -> float:
    lo, hi, default = _SPECS[kind][name]
    value = params.get(name)
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        value = default
    return float(min(hi, max(lo, value)))


def look_of(filters: list[Filter] | list[dict[str, Any]]) -> Look:
    """The clip's look; unknown types are ignored, a repeated type: the last wins."""
    by: dict[str, dict[str, Any]] = {}
    for f in filters:
        kind, params = (f.type, f.params) if isinstance(f, Filter) else (f["type"], f["params"])
        by[kind] = params or {}

    def n(kind: str, name: str) -> float:
        return _num(by.get(kind, {}), kind, name)

    path = by.get("lut", {}).get("path")
    return Look(
        blur=n("blur", "amount"),
        lut_path=path if isinstance(path, str) and path else None,
        lut_intensity=n("lut", "intensity"),
        brightness=n("eq", "brightness"),
        contrast=n("eq", "contrast"),
        saturation=n("eq", "saturation"),
        gamma=n("eq", "gamma"),
        temperature=n("color", "temperature"),
        tint=n("color", "tint"),
        vignette=n("vignette", "amount"),
        vignette_size=n("vignette", "size"),
        grain=n("grain", "amount"),
    )


def grain_frame(t_us: int) -> int:
    return (t_us * GRAIN_RATE) // 1_000_000


# -- LUT -------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Lut:
    size: int
    table: np.ndarray  # (size, size, size, 3) float32, indexed [b, g, r]
    domain_min: tuple[float, float, float]
    domain_max: tuple[float, float, float]


def parse_cube(text: str) -> Lut:
    size = 0
    dmin = (0.0, 0.0, 0.0)
    dmax = (1.0, 1.0, 1.0)
    values: list[float] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        key = parts[0].upper()
        if key == "TITLE":
            continue
        if key == "LUT_1D_SIZE":
            raise LutError("1D LUTs are not supported, use a 3D .cube")
        if key == "LUT_3D_SIZE":
            try:
                size = int(parts[1])
            except (IndexError, ValueError) as exc:
                raise LutError("bad LUT_3D_SIZE") from exc
            if not 2 <= size <= MAX_LUT_SIZE:
                raise LutError(f"bad LUT_3D_SIZE: {size}")
            continue
        if key in ("DOMAIN_MIN", "DOMAIN_MAX"):
            try:
                v = tuple(float(x) for x in parts[1:4])
            except ValueError as exc:
                raise LutError(f"bad {key}") from exc
            if len(v) != 3:
                raise LutError(f"bad {key}")
            if key == "DOMAIN_MIN":
                dmin = (v[0], v[1], v[2])
            else:
                dmax = (v[0], v[1], v[2])
            continue
        if key.replace("_", "").isalpha():
            continue
        try:
            values.extend(float(x) for x in parts[:3])
        except ValueError as exc:
            raise LutError(f"bad line: {line[:40]}") from exc
        if len(parts) < 3:
            raise LutError(f"bad line: {line[:40]}")
    if not size:
        raise LutError("no LUT_3D_SIZE: not a 3D .cube file")
    if len(values) != size**3 * 3:
        raise LutError(f"expected {size**3} entries, found {len(values) // 3}")
    if any(hi <= lo for lo, hi in zip(dmin, dmax, strict=True)):
        raise LutError("bad DOMAIN_MIN/DOMAIN_MAX")
    table = np.array(values, dtype=np.float32).reshape(size, size, size, 3)
    return Lut(size, table, dmin, dmax)


def sample_lut(lut: Lut, rgb: np.ndarray) -> np.ndarray:
    """Trilinear lookup of float RGB values (..., 3)."""
    n = lut.size
    lo = np.array(lut.domain_min, dtype=np.float32)
    hi = np.array(lut.domain_max, dtype=np.float32)
    pos = np.clip((rgb - lo) / (hi - lo), 0, 1) * (n - 1)
    base = np.minimum(n - 2, np.floor(pos)).astype(np.intp)
    frac = (pos - base).astype(np.float32)
    out = np.zeros(rgb.shape, dtype=np.float32)
    for corner in range(8):
        ir, ig, ib = corner & 1, (corner >> 1) & 1, (corner >> 2) & 1
        w = (
            (frac[..., 0] if ir else 1 - frac[..., 0])
            * (frac[..., 1] if ig else 1 - frac[..., 1])
            * (frac[..., 2] if ib else 1 - frac[..., 2])
        )
        entry = lut.table[base[..., 2] + ib, base[..., 1] + ig, base[..., 0] + ir]
        out += w[..., None] * entry
    return out


def _full_table(lut: Lut) -> np.ndarray:
    """The LUT for every 8-bit colour, (2^24, 3) float16, indexed r<<16 | g<<8 | b.

    The LUT is the first colour step and its input is the 8-bit frame, so a lookup in this
    table is exact and much faster than interpolating every pixel of every frame.
    """
    levels = np.arange(256, dtype=np.float32) / 255
    out = np.empty((256, 256 * 256, 3), dtype=np.float16)
    g, b = np.meshgrid(levels, levels, indexing="ij")
    gb = np.stack([np.zeros_like(g), g, b], axis=-1).reshape(-1, 3)
    for r in range(256):
        gb[:, 0] = levels[r]
        out[r] = np.clip(sample_lut(lut, gb), 0, 1)
    return out.reshape(-1, 3)


class LutStore:
    """LUT files of a project, parsed and expanded once (at most two kept)."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._tables: OrderedDict[str, np.ndarray] = OrderedDict()
        self._lock = threading.Lock()

    def load(self, path: str) -> Lut:
        target = (self.folder / path).resolve()
        if not target.is_relative_to(self.folder):
            raise LutError(f"LUT path is outside the project: {path}")
        if not target.is_file():
            raise LutError(f"missing LUT file: {path}")
        return parse_cube(target.read_text(encoding="utf-8", errors="replace"))

    def table(self, path: str) -> np.ndarray:
        with self._lock:
            found = self._tables.get(path)
            if found is not None:
                self._tables.move_to_end(path)
                return found
            table = _full_table(self.load(path))
            self._tables[path] = table
            while len(self._tables) > 2:
                self._tables.popitem(last=False)
            return table


# -- per pixel -------------------------------------------------------------------------------
def grain_noise(xs: np.ndarray, ys: np.ndarray, frame: int) -> np.ndarray:
    """lowbias32 of the pixel and the grain frame, uniform in [0, 1) (filters.ts grainNoise)."""
    with np.errstate(over="ignore"):
        h = (
            (xs.astype(np.uint32) * np.uint32(0x8DA6B343))
            ^ (ys.astype(np.uint32) * np.uint32(0xD8163841))
            ^ np.uint32((frame * 0xCB1AB31F) & 0xFFFFFFFF)
        )
        h ^= h >> np.uint32(16)
        h *= np.uint32(0x7FEB352D)
        h ^= h >> np.uint32(15)
        h *= np.uint32(0x846CA68B)
        h ^= h >> np.uint32(16)
    return h.astype(np.float64) / 4294967296.0


def _smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def apply_pointwise(
    look: Look,
    rgb: np.ndarray,
    xs: np.ndarray,
    ys: np.ndarray,
    size: tuple[int, int],
    frame: int,
    lut_rgb: np.ndarray | None = None,
) -> np.ndarray:
    """Pointwise filters of float RGB (..., 3) at pixels (xs, ys) of a w-by-h frame.

    `lut_rgb` is the LUT's colour for each pixel (already looked up), or None without a LUT.
    """
    c = rgb.astype(np.float32, copy=True)
    if lut_rgb is not None and look.lut_intensity > 0:
        c += (np.clip(lut_rgb, 0, 1) - c) * np.float32(look.lut_intensity)
    c = np.clip((c - 0.5) * np.float32(look.contrast) + 0.5 + np.float32(look.brightness), 0, 1)
    luma = (c * LUMA).sum(axis=-1, keepdims=True)
    c = np.clip(luma + (c - luma) * np.float32(look.saturation), 0, 1)
    if look.gamma != 1:
        c = np.power(c, np.float32(1 / look.gamma))
    gains = np.array(
        [
            1 + COLOR_GAIN * look.temperature,
            1 - COLOR_GAIN * look.tint,
            1 - COLOR_GAIN * look.temperature,
        ],
        dtype=np.float32,
    )
    c = np.clip(c * gains, 0, 1)
    w, h = size
    if look.vignette > 0:
        d = np.hypot(xs - w / 2, ys - h / 2) / math.hypot(w / 2, h / 2)
        f = 1 - look.vignette * _smoothstep(look.vignette_size, 1.0, d)
        c = c * f[..., None].astype(np.float32)
    if look.grain > 0:
        n = (grain_noise(xs, ys, frame) - 0.5) * GRAIN_SPREAD * look.grain
        c = np.clip(c + n[..., None].astype(np.float32), 0, 1)
    return c


class FrameFilter:
    """Applies clips' looks to whole frames of one size (thread-safe)."""

    def __init__(self, size: tuple[int, int], luts: LutStore) -> None:
        self.size = size
        self.luts = luts
        w, h = size
        self._ys, self._xs = np.mgrid[0:h, 0:w]

    def apply(self, frame: Image.Image, look: Look, t_us: int, alpha: float) -> Image.Image:
        """The frame through the look, then times `alpha` (the fade over black)."""
        if look.blur > 0:
            frame = frame.filter(ImageFilter.GaussianBlur(look.blur * BLUR_SIGMA * self.size[1]))
        if look.pointwise_identity:
            return frame
        data = np.asarray(frame, dtype=np.uint8)
        lut_rgb = None
        if look.lut_path is not None and look.lut_intensity > 0:
            table = self.luts.table(look.lut_path)
            index = (
                (data[..., 0].astype(np.uint32) << 16)
                | (data[..., 1].astype(np.uint32) << 8)
                | data[..., 2].astype(np.uint32)
            )
            lut_rgb = table[index].astype(np.float32)
        rgb = data.astype(np.float32) / 255
        out = apply_pointwise(look, rgb, self._xs, self._ys, self.size, grain_frame(t_us), lut_rgb)
        out = np.round(out * (alpha * 255)).astype(np.uint8)
        return Image.fromarray(out, "RGB")
