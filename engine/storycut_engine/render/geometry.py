"""Ken Burns windows and clip timing: a port of app/src/lib/kenBurns.ts and compositor.ts.

The preview and the render must show the same frames (CLAUDE.md, rule of parity), so these
functions follow the TypeScript ones line by line. tests/fixtures/render_parity.json holds
values computed by the TypeScript code; tests check this module against them.
"""

from __future__ import annotations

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

    @property
    def max_zoom(self) -> float:
        return max(1.0, self.start.zoom, self.end.zoom)


def ken_burns_of(motion: dict[str, Any] | None) -> KenBurns | None:
    """The motion of a clip when it is a Ken Burns one (isKenBurns in TypeScript)."""
    if not motion or motion.get("type") != "ken_burns":
        return None
    try:
        a, b = motion["from"], motion["to"]
        return KenBurns(
            Viewpoint(float(a["zoom"]), float(a.get("cx", 0.5)), float(a.get("cy", 0.5))),
            Viewpoint(float(b["zoom"]), float(b.get("cx", 0.5)), float(b.get("cy", 0.5))),
        )
    except (KeyError, TypeError, ValueError):
        return None


def motion_rect(motion: KenBurns, t: float, src_w: float, src_h: float, out_aspect: float) -> Rect:
    """The window at `t` (0..1 of the clip). Zoom and centre move linearly."""
    k = _clamp(t, 0, 1)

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
