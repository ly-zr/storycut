"""Transitions between clips: a port of app/src/lib/transitions.ts (xfade formulas).

`mix_weights` returns how much of clip A, clip B and a plain colour a pixel shows, as
FFmpeg's xfade computes it (libavfilter/vf_xfade.c). It works on numpy arrays of x (and y)
so a whole row or frame is weighed at once.
"""

from __future__ import annotations

from typing import Literal

import numpy as np
from numpy.typing import NDArray

TRANSITION_TYPES = (
    "fade",
    "fadeblack",
    "fadewhite",
    "wipeleft",
    "wiperight",
    "slideleft",
    "slideright",
    "smoothleft",
    "smoothright",
    "circleopen",
    "circleclose",
)

Shape = Literal["none", "horizontal", "radial", "slide"]
Array = NDArray[np.float64]


def from_clip_type(value: str | None) -> str | None:
    """Clips store transitions as "xfade:<name>"."""
    if not value or not value.startswith("xfade:"):
        return None
    name = value[6:]
    return name if name in TRANSITION_TYPES else None


def smoothstep(edge0: float, edge1: float, x: Array | float) -> Array:
    t = np.clip((np.asarray(x, dtype=np.float64) - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mask_shape(kind: str) -> Shape:
    if kind in ("wipeleft", "wiperight", "smoothleft", "smoothright"):
        return "horizontal"
    if kind in ("circleopen", "circleclose"):
        return "radial"
    if kind in ("slideleft", "slideright"):
        return "slide"
    return "none"


def mix_weights(
    kind: str, t: float, x: Array | float, y: Array | float, w: int, h: int
) -> tuple[Array, Array, Array]:
    """Weights (a, b, c) of A, B and the colour c (0..1) at (x, y), `t` (0..1) into it."""
    p = 1 - min(1.0, max(0.0, t))  # xfade counts progress down from 1 to 0
    x = np.asarray(x, dtype=np.float64)
    y = np.asarray(y, dtype=np.float64)
    zero = np.zeros(np.broadcast(x, y).shape)
    one = zero + 1
    if kind == "fade":
        return zero + p, zero + 1 - p, zero
    if kind in ("fadeblack", "fadewhite"):
        s1 = float(smoothstep(0.8, 1, p))
        s2 = float(smoothstep(0.2, 1, p))
        white = (1 - s1) * p + s2 * (1 - p) if kind == "fadewhite" else 0.0
        return zero + s1 * p, zero + (1 - s2) * (1 - p), zero + white
    if kind == "wipeleft":
        b = np.where(x > w * p, one, zero)
        return 1 - b, b, zero
    if kind == "wiperight":
        a = np.where(x > w * (1 - p), one, zero)
        return a, 1 - a, zero
    if kind in ("smoothleft", "smoothright"):
        u = x / (w - 1) if kind == "smoothleft" else (w - 1 - x) / (w - 1)
        b = smoothstep(0, 1, 1 + u - p * 2) + zero
        return 1 - b, b, zero
    if kind in ("circleopen", "circleclose"):
        z = np.hypot(w / 2, h / 2)
        d = np.hypot(x - w / 2, y - h / 2) / z
        q = (p - 0.5) * 3
        a = smoothstep(0, 1, d + q if kind == "circleopen" else 1 - d + q) + zero
        return a, 1 - a, zero
    # Slides move pixels rather than mix them: see slide_offsets.
    return zero, zero, zero


def slide_offsets(kind: str, t: float) -> tuple[float, float]:
    """Horizontal offsets of A and B in frame widths during a slide."""
    p = 1 - min(1.0, max(0.0, t))
    return (-(1 - p), p) if kind == "slideleft" else (1 - p, -p)
