"""Colour filters of picture clips, as app/src/lib/filters.ts draws them (ADR 0013).

The same maths on sRGB values 0..1 and in the same fixed order: blur (on the scaled frame),
LUT, eq, colour balance, vignette, area highlight (ADR 0115), grain.
tests/fixtures/render_parity.json holds what the
TypeScript code computes for sample pixels; test_render.py checks these functions against it.
"""

from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter

from ..project.schema import Filter

BLUR_SIGMA = 0.01
COLOR_GAIN = 0.3
GRAIN_SPREAD = 0.25
GRAIN_RATE = 24
# The export's grain field is this much larger than the frame, to be moved per frame.
GRAIN_PAD = 64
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
    "vignette": {"amount": (0, 1, 0), "size": (0, 0.95, 0.5), "x": (0, 1, 0.5), "y": (0, 1, 0.5)},
    "area": {
        "amount": (0, 1, 0),
        "x": (0, 1, 0.5),
        "y": (0, 1, 0.5),
        "w": (0.02, 1, 0.4),
        "h": (0.02, 1, 0.4),
        "soft": (0.005, 0.3, 0.06),
    },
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
    vignette_x: float = 0.5
    vignette_y: float = 0.5
    area: float = 0.0
    area_x: float = 0.5
    area_y: float = 0.5
    area_w: float = 0.4
    area_h: float = 0.4
    area_soft: float = 0.06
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
            and self.area == 0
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
        vignette_x=n("vignette", "x"),
        vignette_y=n("vignette", "y"),
        area=n("area", "amount"),
        area_x=n("area", "x"),
        area_y=n("area", "y"),
        area_w=n("area", "w"),
        area_h=n("area", "h"),
        area_soft=n("area", "soft"),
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


def area_gain(look: Look, xs: np.ndarray, ys: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """The area highlight's gain: 1 inside the rectangle, 1 - amount beyond its soft edge."""
    w, h = size
    dx = np.maximum(np.abs(xs - look.area_x * w) - look.area_w * w / 2, 0) / h
    dy = np.maximum(np.abs(ys - look.area_y * h) - look.area_h * h / 2, 0) / h
    return 1 - look.area * _smoothstep(0.0, look.area_soft, np.hypot(dx, dy))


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
        d = np.hypot(xs - look.vignette_x * w, ys - look.vignette_y * h) / math.hypot(w / 2, h / 2)
        f = 1 - look.vignette * _smoothstep(look.vignette_size, 1.0, d)
        c = c * f[..., None].astype(np.float32)
    if look.area > 0:
        c = c * area_gain(look, xs, ys, size)[..., None].astype(np.float32)
    if look.grain > 0:
        n = (grain_noise(xs, ys, frame) - 0.5) * GRAIN_SPREAD * look.grain
        c = np.clip(c + n[..., None].astype(np.float32), 0, 1)
    return c


def _without_spatial(look: Look) -> Look:
    return replace(look, vignette=0.0, area=0.0, grain=0.0, blur=0.0)


class FrameFilter:
    """Applies clips' looks to whole frames of one size (thread-safe).

    The same maths as `apply_pointwise`, arranged for speed (ADR 0101): the colour steps (LUT,
    eq, colour balance) depend only on the pixel's colour, so they are computed once per look
    for all 2^24 colours and each frame is one lookup in that table; the vignette is one
    multiplier per pixel, made once; the grain hash of each pixel's position is made once and
    each frame only mixes in its number. The result differs from `apply_pointwise` by at most
    one 8-bit level.
    """

    def __init__(self, size: tuple[int, int], luts: LutStore) -> None:
        self.size = size
        self.luts = luts
        w, h = size
        self._ys, self._xs = np.mgrid[0:h, 0:w]
        self._lock = threading.Lock()
        self._colors: OrderedDict[Look, np.ndarray] = OrderedDict()
        self._vignettes: dict[tuple[float, ...], np.ndarray] = {}
        self._grain_tables: dict[tuple[str, float], np.ndarray] = {}
        # Work buffers of each render thread: no 8 MB allocation per frame and step.
        self._local = threading.local()

    def _color_table(self, look: Look) -> np.ndarray:
        """The colour steps for every 8-bit colour, packed like an RGBX pixel read as a
        little-endian uint32 (r | g << 8 | b << 16) and indexed the same way: (2^24,) uint32."""
        key = _without_spatial(look)
        with self._lock:
            found = self._colors.get(key)
            if found is not None:
                self._colors.move_to_end(key)
                return found
            lut = None
            if key.lut_path is not None and key.lut_intensity > 0:
                lut = self.luts.table(key.lut_path)
            table = np.empty(1 << 24, dtype=np.uint32)
            levels = np.arange(256, dtype=np.float32) / 255
            # One block per blue level; inside it the index is g << 8 | r.
            g, r = np.meshgrid(levels, levels, indexing="ij")
            rgb = np.stack([r, g, np.zeros_like(r)], axis=-1).reshape(-1, 3)
            codes = np.arange(1 << 16, dtype=np.uint32)
            lut_rows = ((codes & 0xFF) << 16) | (codes & 0xFF00)
            none = np.zeros(1)
            step = 1 << 16
            for b in range(256):
                rgb[:, 2] = levels[b]
                lut_rgb = lut[lut_rows | b].astype(np.float32) if lut is not None else None
                out = np.round(apply_pointwise(key, rgb, none, none, self.size, 0, lut_rgb) * 255)
                q = out.astype(np.uint32)
                table[b * step : (b + 1) * step] = q[:, 0] | (q[:, 1] << 8) | (q[:, 2] << 16)
            self._colors[key] = table
            # Clips of a video share one or two looks; 48 MB each.
            while len(self._colors) > 3:
                self._colors.popitem(last=False)
            return table

    def _vignette(self, look: Look) -> np.ndarray:
        """Vignette and area highlight gain of every pixel and channel in 1/256.

        Flat (w * h * 3,) uint16.
        """
        key = (
            look.vignette,
            look.vignette_size,
            look.vignette_x,
            look.vignette_y,
            look.area,
            look.area_x,
            look.area_y,
            look.area_w,
            look.area_h,
            look.area_soft,
        )
        with self._lock:
            found = self._vignettes.get(key)
            if found is None:
                w, h = self.size
                dx = self._xs - look.vignette_x * w
                dy = self._ys - look.vignette_y * h
                d = np.hypot(dx, dy) / math.hypot(w / 2, h / 2)
                gain = 1 - look.vignette * _smoothstep(look.vignette_size, 1.0, d)
                if look.area > 0:
                    gain = gain * area_gain(look, self._xs, self._ys, self.size)
                # Repeated per channel: a flat product is far faster than a broadcast one.
                found = np.repeat(np.round(gain * 256).astype(np.uint16).ravel(), 3)
                if len(self._vignettes) > 3:
                    self._vignettes.clear()
                self._vignettes[key] = found
            return found

    def _buffers(self) -> tuple[np.ndarray, np.ndarray]:
        found: tuple[np.ndarray, np.ndarray] | None = getattr(self._local, "buffers", None)
        if found is None:
            w, h = self.size
            found = (np.empty(w * h, np.uint32), np.empty(w * h, np.uint32))
            self._local.buffers = found
        return found

    def _grain_tile(self, amount: float) -> np.ndarray:
        """Grain of a field GRAIN_PAD pixels larger than the frame, in levels, per channel.

        (h + pad, (w + pad) * 3) int16, made once per amount from grain_noise of frame 0.
        """
        key = ("tile", amount)
        with self._lock:
            found = self._grain_tables.get(key)
            if found is None:
                w, h = self.size
                ys, xs = np.mgrid[0 : h + GRAIN_PAD, 0 : w + GRAIN_PAD]
                levels = (grain_noise(xs, ys, 0) - 0.5) * GRAIN_SPREAD * amount * 255
                found = np.repeat(np.round(levels).astype(np.int16), 3, axis=1)
                # Grain of an older amount is not needed again in this render.
                self._grain_tables = {key: found}
            return found

    def _color(self, frame: Image.Image, look: Look) -> Image.Image:
        """The colour steps (LUT, eq, colour balance) of the look."""
        if look.lut_path is not None and look.lut_intensity > 0:
            # The pixel as RGBX read as uint32 is its index in the table.
            table = self._color_table(look)
            index, colored = self._buffers()
            np.copyto(index, np.asarray(frame.convert("RGBX")).view(np.uint32).ravel())
            index &= np.uint32(0xFFFFFF)
            np.take(table, index, out=colored)
            out = Image.frombuffer("RGBX", frame.size, colored, "raw", "RGBX", 0, 1)
            return out.convert("RGB")
        # Without a LUT the steps are per channel, but for the saturation, which is a linear
        # mix of the channels: two 8-bit tables and a colour matrix, all in Pillow's C code.
        levels = np.arange(256, dtype=np.float64) / 255
        first = np.clip((levels - 0.5) * look.contrast + 0.5 + look.brightness, 0, 1)
        frame = frame.point(_to_levels(first) * 3)
        if look.saturation != 1:
            s = look.saturation
            luma = [float(v) for v in LUMA]
            rows = [
                [(1 - s) * luma[j] + (s if i == j else 0) for j in range(3)] + [0.0]
                for i in range(3)
            ]
            frame = frame.convert("RGB", tuple(v for row in rows for v in row))
        gains = (
            1 + COLOR_GAIN * look.temperature,
            1 - COLOR_GAIN * look.tint,
            1 - COLOR_GAIN * look.temperature,
        )
        curve = np.power(levels, 1 / look.gamma) if look.gamma != 1 else levels
        second = [v for g in gains for v in _to_levels(np.clip(curve * g, 0, 1))]
        return frame.point(second)

    def apply(self, frame: Image.Image, look: Look, t_us: int, alpha: float) -> Image.Image:
        """The frame through the look, then times `alpha` (the fade over black)."""
        if look.blur > 0:
            frame = frame.filter(ImageFilter.GaussianBlur(look.blur * BLUR_SIGMA * self.size[1]))
        if look.pointwise_identity:
            return frame
        if not _without_spatial(look).pointwise_identity:
            frame = self._color(frame, look)
        shaded = look.vignette > 0 or look.area > 0
        if not shaded and look.grain <= 0:
            return frame.point(_alpha_lut(alpha)) if alpha < 1 else frame
        # Flat, contiguous 16-bit maths: NumPy releases the GIL for it, so the render threads
        # run it in parallel (Pillow's ImageChops does not), and nothing is broadcast.
        # uint16 for the vignette (255 * 256 fits), int16 for the signed grain.
        w, h = self.size
        c = np.asarray(frame, dtype=np.uint8).astype(np.uint16).reshape(h, w * 3)
        if shaded:
            c *= self._vignette(look).reshape(h, w * 3)
            c += 128
            c >>= 8
        c = c.view(np.int16)
        if look.grain > 0:
            # The grain field moved by an offset of its own for each grain frame: the same
            # uniform noise of the same strength as the preview's, changing 24 times a second,
            # without hashing every pixel of every frame (ADR 0101).
            dx, dy = _grain_offset(grain_frame(t_us))
            tile = self._grain_tile(look.grain)
            c += tile[dy : dy + h, dx * 3 : (dx + w) * 3]
            np.clip(c, 0, 255, out=c)
        out = Image.fromarray(c.astype(np.uint8).reshape(h, w, 3), "RGB")
        return out.point(_alpha_lut(alpha)) if alpha < 1 else out


def _to_levels(values: np.ndarray) -> list[int]:
    return [int(v) for v in np.round(values * 255)]


def _grain_offset(frame: int) -> tuple[int, int]:
    h = (frame * 0x9E3779B1 + 0x7F4A7C15) & 0xFFFFFFFF
    h ^= h >> 15
    return h % GRAIN_PAD, (h >> 16) % GRAIN_PAD


def _alpha_lut(alpha: float) -> list[int]:
    return [min(255, round(v * alpha)) for v in range(256)] * 3
