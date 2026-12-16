"""Ken Burns windows and clip timing: a port of app/src/lib/kenBurns.ts and compositor.ts.

The preview and the render must show the same frames (CLAUDE.md, rule of parity), so these
functions follow the TypeScript ones line by line. tests/fixtures/render_parity.json holds
values computed by the TypeScript code; tests check this module against them.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from ..project.schema import Clip


@dataclass(frozen=True)
class Rect:
    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class Viewpoint:
    zoom: float
    cx: float
    cy: float


def _clamp(value: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, value))


def view_rect(view: Viewpoint, src_w: float, src_h: float, out_aspect: float) -> Rect:
    """The window of the picture shown at `view`, in picture pixels, kept inside the picture."""
    cover_w = src_h * out_aspect if src_w / src_h > out_aspect else src_w
    zoom = max(1.0, view.zoom)
    w = cover_w / zoom
    h = w / out_aspect
    x = _clamp(view.cx * src_w - w / 2, 0, src_w - w)
    y = _clamp(view.cy * src_h - h / 2, 0, src_h - h)
    return Rect(x, y, w, h)


@dataclass(frozen=True)
class KenBurns:
    start: Viewpoint
    end: Viewpoint
    easing: str = "linear"
    handheld: float = 0.0

    @property
    def max_zoom(self) -> float:
        return max(1.0, self.start.zoom, self.end.zoom) * (1 + 0.02 * self.handheld)


def ken_burns_of(motion: dict[str, Any] | None) -> KenBurns | None:
    """The motion of a clip when it is a Ken Burns one (isKenBurns in TypeScript)."""
    if not motion or motion.get("type") != "ken_burns":
        return None
    try:
        a, b = motion["from"], motion["to"]
        return KenBurns(
            Viewpoint(float(a["zoom"]), float(a.get("cx", 0.5)), float(a.get("cy", 0.5))),
            Viewpoint(float(b["zoom"]), float(b.get("cx", 0.5)), float(b.get("cy", 0.5))),
            "ease" if motion.get("easing") == "ease" else "linear",
            _clamp(float(motion.get("handheld") or 0.0), 0.0, 1.0),
        )
    except (KeyError, TypeError, ValueError):
        return None


def eased(easing: str, t: float) -> float:
    """Share of the motion done at t (0..1): even, or smoothstep (eased in TypeScript)."""
    k = _clamp(t, 0, 1)
    return k * k * (3 - 2 * k) if easing == "ease" else k


def handheld_rect(r: Rect, src_w: float, src_h: float, seconds: float, amount: float) -> Rect:
    """A light handheld sway on top of the motion (handheldRect in TypeScript)."""
    a = _clamp(amount, 0, 1)
    if a <= 0:
        return r
    w = r.w / (1 + 0.02 * a)
    h = r.h / (1 + 0.02 * a)
    tau = 2 * math.pi * seconds
    dx = a * w * (0.005 * math.sin(0.31 * tau) + 0.003 * math.sin(0.73 * tau + 1.3))
    dy = a * h * (0.005 * math.sin(0.27 * tau + 0.7) + 0.003 * math.sin(0.61 * tau + 2.1))
    x = _clamp(r.x + (r.w - w) / 2 + dx, 0, src_w - w)
    y = _clamp(r.y + (r.h - h) / 2 + dy, 0, src_h - h)
    return Rect(x, y, w, h)


def motion_rect(motion: KenBurns, t: float, src_w: float, src_h: float, out_aspect: float) -> Rect:
    """The window at `t` (0..1 of the clip). Zoom and centre move along the easing."""
    k = eased(motion.easing, t)

    def lerp(a: float, b: float) -> float:
        return a + (b - a) * k

    view = Viewpoint(
        lerp(motion.start.zoom, motion.end.zoom),
        lerp(motion.start.cx, motion.end.cx),
        lerp(motion.start.cy, motion.end.cy),
    )
    return view_rect(view, src_w, src_h, out_aspect)


# -- clip timing ------------------------------------------------------------------------------


def clip_length(clip: Clip) -> int:
    return round((clip.out_us - clip.in_us) / clip.speed)


def clip_end(clip: Clip) -> int:
    return clip.start_us + clip_length(clip)


def clips_at(clips: list[Clip], t: int) -> list[Clip]:
    """Clips on screen at `t`, in start order (clips are sorted by start)."""
    lo, hi = 0, len(clips)
    while lo < hi:
        mid = (lo + hi) // 2
        if clips[mid].start_us <= t:
            lo = mid + 1
        else:
            hi = mid
    # Clips overlap only during transitions, so looking a few back is enough.
    return [c for c in clips[max(0, lo - 3) : lo] if c.start_us <= t < clip_end(c)]


def fade_at(clip: Clip, t: int) -> float:
    """Opacity of a clip's fade in and out at `t` (over black)."""
    local = t - clip.start_us
    length = clip_length(clip)
    alpha = 1.0
    if clip.fade_in_us > 0:
        alpha = min(alpha, local / clip.fade_in_us)
    if clip.fade_out_us > 0:
        alpha = min(alpha, (length - local) / clip.fade_out_us)
    return _clamp(alpha, 0, 1)


def source_time(clip: Clip, t: int) -> float:
    """Where a clip's source is at timeline time `t`, in microseconds of the source."""
    return clip.in_us + (t - clip.start_us) * clip.speed


# -- scale, position, rotation and crop (app/src/lib/transform.ts) ---------------------------

SCALE_RANGE = (0.05, 8.0)
SHIFT_RANGE = (-2.0, 2.0)
CROP_MAX = 0.45


@dataclass(frozen=True)
class Placement:
    """A clip's transform with every value inside its range (normalizeTransform)."""

    scale: float = 1.0
    x: float = 0.0
    y: float = 0.0
    rotation: float = 0.0
    crop: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)

    @property
    def placed(self) -> bool:
        """False when placement changes nothing (crop may still be set)."""
        return not (self.scale == 1 and self.x == 0 and self.y == 0 and self.rotation == 0)


def _num(value: Any, fallback: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if math.isfinite(number) else fallback


def wrap_degrees(deg: float) -> float:
    """Rotation in (-180, 180]."""
    r = ((deg % 360) + 360) % 360
    return r - 360 if r > 180 else r


def normalize_transform(transform: Any) -> Placement:
    get = (
        transform.get
        if isinstance(transform, dict)
        else (lambda key, default=None: getattr(transform, key, default))
    )
    crop = get("crop", None)
    crop = list(crop) if isinstance(crop, list | tuple) else []
    sides = tuple(_clamp(_num(crop[i] if i < len(crop) else 0, 0), 0, CROP_MAX) for i in range(4))
    return Placement(
        scale=_clamp(_num(get("scale", 1), 1), *SCALE_RANGE),
        x=_clamp(_num(get("x", 0), 0), *SHIFT_RANGE),
        y=_clamp(_num(get("y", 0), 0), *SHIFT_RANGE),
        rotation=wrap_degrees(_num(get("rotation", 0), 0)),
        crop=(sides[0], sides[1], sides[2], sides[3]),
    )


def crop_region(placement: Placement, src_w: float, src_h: float) -> Rect:
    """The part of the source left after cropping, in source pixels."""
    left, top, right, bottom = placement.crop
    return Rect(left * src_w, top * src_h, (1 - left - right) * src_w, (1 - top - bottom) * src_h)


def clip_window(clip: Clip, t: int, src_w: float, src_h: float, out_aspect: float) -> Rect:
    """The window of the source a clip shows at `t`: crop, then the Ken Burns or cover window."""
    region = crop_region(normalize_transform(clip.transform), src_w, src_h)
    u = (t - clip.start_us) / max(1, clip_length(clip))
    motion = ken_burns_of(clip.motion)
    if motion is not None:
        r = motion_rect(motion, u, region.w, region.h, out_aspect)
        if motion.handheld > 0:
            r = handheld_rect(r, region.w, region.h, (t - clip.start_us) / 1e6, motion.handheld)
    else:
        r = view_rect(Viewpoint(1.0, 0.5, 0.5), region.w, region.h, out_aspect)
    return Rect(region.x + r.x, region.y + r.y, r.w, r.h)


Affine = tuple[float, float, float, float, float, float]
"""(xx, xy, x0, yx, yy, y0): out.x = xx·x + xy·y + x0, out.y = yx·x + yy·y + y0."""


def forward_placement(p: Placement, w: float, h: float) -> Affine:
    """Clip frame → output: centre + scale·R(rotation)·(q - frame centre)."""
    rad = p.rotation * math.pi / 180
    cos, sin = math.cos(rad) * p.scale, math.sin(rad) * p.scale
    cx, cy = w / 2 + p.x * w, h / 2 + p.y * h
    return (cos, -sin, cx - cos * w / 2 + sin * h / 2, sin, cos, cy - sin * w / 2 - cos * h / 2)


def inverse_placement(p: Placement, w: float, h: float) -> Affine:
    """Output → clip frame: frame centre + R(-rotation)·(p - centre) / scale."""
    rad = p.rotation * math.pi / 180
    cos, sin = math.cos(rad) / p.scale, math.sin(rad) / p.scale
    cx, cy = w / 2 + p.x * w, h / 2 + p.y * h
    return (cos, sin, w / 2 - cos * cx - sin * cy, -sin, cos, h / 2 + sin * cx - cos * cy)
