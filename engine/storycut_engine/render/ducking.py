"""Ducking: music goes down under the voice (docs/audio.md, ADR 0032).

The same curve as the interface's `app/src/lib/ducking.ts` (preview and web export): speech
spans are the voice clips joined across short pauses, and the curve between them is piecewise
linear, so every engine applies the very same gain.
"""

from __future__ import annotations

import numpy as np

from ..project.schema import Timeline, Track

ATTACK_US = 250_000
RELEASE_US = 800_000
BRIDGE_US = 1_500_000
MIN_DEPTH_DB = 3.0
MAX_DEPTH_DB = 30.0
DEFAULT_DEPTH_DB: dict[str, float] = {"music": 15.0, "sfx": 8.0}


def settings(track: Track) -> tuple[bool, float]:
    """(on, depth in dB) of a track: `params.duck = {on, depth_db}`; other tracks never duck."""
    fallback = DEFAULT_DEPTH_DB.get(track.kind)
    if fallback is None:
        return False, 0.0
    raw = track.params.get("duck")
    raw = raw if isinstance(raw, dict) else {}
    depth = raw.get("depth_db")
    if isinstance(depth, bool) or not isinstance(depth, int | float) or not np.isfinite(depth):
        depth = fallback
    return raw.get("on") is not False, float(min(MAX_DEPTH_DB, max(MIN_DEPTH_DB, depth)))


def floor(track: Track) -> float:
    """The lowest gain of a ducked clip of the track (1 when it does not duck)."""
    on, depth = settings(track)
    return float(10 ** (-depth / 20)) if on else 1.0


def silenced(track: Track, solo: bool) -> bool:
    """A muted track, or one not solo while another is (ADR 0091, as app/src/lib/ducking.ts)."""
    return track.muted or (solo and not track.solo)


def speech_spans(timeline: Timeline) -> list[tuple[int, int]]:
    """Where the voice speaks: clips of the heard voice tracks, joined across short pauses."""
    solo = any(t.solo for t in timeline.tracks)
    spans = sorted(
        (clip.start_us, clip.start_us + clip.duration_us)
        for track in timeline.tracks
        if track.kind == "voice" and not silenced(track, solo)
        for clip in track.clips
        if clip.duration_us > 0
    )
    merged: list[list[int]] = []
    for a, b in spans:
        if merged and a - merged[-1][1] < BRIDGE_US:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(a, b) for a, b in merged]


def points(spans: list[tuple[int, int]]) -> list[tuple[float, float]]:
    """Corners (time µs, amount 0..1) of the curve: attack before a span, release after it."""
    out: list[tuple[float, float]] = []
    for a, b in spans:
        start = a - ATTACK_US
        out.append((start, 0.0) if start >= 0 else (0.0, -start / ATTACK_US))
        out += [(a, 1.0), (b, 1.0), (b + RELEASE_US, 0.0)]
    return out


def curve(
    corners: list[tuple[float, float]], floor_gain: float, start: int, length: int, rate: int
) -> np.ndarray | None:
    """The ducking gain of `length` samples from sample `start` of the timeline, or None."""
    if floor_gain >= 1 or not corners:
        return None
    at = (start + np.arange(length, dtype=np.float64)) * 1e6 / rate
    xs = np.array([c[0] for c in corners], dtype=np.float64)
    ys = np.array([c[1] for c in corners], dtype=np.float64)
    amount = np.interp(at, xs, ys, left=0.0, right=0.0)
    # Before the first corner the curve is 0 (np.interp's `left`), at it — its own value.
    gain = (1 - amount * (1 - floor_gain)).astype(np.float32)
    return gain if bool((gain < 1).any()) else None
