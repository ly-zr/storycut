"""Volume envelope of a clip: key points of its gain (ADR 0034).

The same function as the interface's `app/src/lib/envelope.ts` (preview and web export): points
are kept in the time of the source file, the gain between them is linear in amplitude and holds
its first and last values outside them.
"""

from __future__ import annotations

import math

import numpy as np

from ..project.schema import EnvelopePoint

SILENT_DB = -60.0
MAX_ENVELOPE_DB = 12.0


def db_to_gain(db: float) -> float:
    if not math.isfinite(db) or db <= SILENT_DB:
        return 0.0
    return float(10 ** (min(MAX_ENVELOPE_DB, db) / 20))


def corners(
    points: list[EnvelopePoint], in_us: int, speed: float
) -> tuple[tuple[float, float], ...]:
    """Corners (µs from the clip's start on the timeline, linear gain), sorted.

    Of points at one time only the last one counts; empty — the clip keeps its gain.
    """
    ordered = sorted(enumerate(points), key=lambda item: (item[1].at_us, item[0]))
    out: list[tuple[float, float]] = []
    for _, point in ordered:
        corner = ((point.at_us - in_us) / (speed or 1), db_to_gain(point.gain_db))
        if out and out[-1][0] == corner[0]:
            out[-1] = corner
        else:
            out.append(corner)
    return tuple(out)


def curve(points: tuple[tuple[float, float], ...], length: int, rate: int) -> np.ndarray | None:
    """The envelope's gain of `length` samples of the clip, or None when it has none."""
    if not points:
        return None
    at = np.arange(length, dtype=np.float64) * 1e6 / rate
    xs = np.array([p[0] for p in points], dtype=np.float64)
    ys = np.array([p[1] for p in points], dtype=np.float64)
    return np.interp(at, xs, ys).astype(np.float32)
