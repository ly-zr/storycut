"""Sounds of motion graphics in the render: WAV files the interface synthesized (ADR 0030).

A graphic on the timeline brings a clip on the effects track (`template_id` "motion_sound",
`params.link` its graphic). Its sound is synthesized by the interface with the same code the
preview plays (app/src/motion/sound/) and written here before a render, in
`cache/sounds/<key>.wav`; the render job gets "clip id -> key" and mixes the files as any
other audio clip.
"""

from __future__ import annotations

import os
from pathlib import Path

from .graphics import KEY_RE

SOUNDS_DIR = "cache/sounds"
SOUND_TEMPLATE = "motion_sound"
MAX_SOUND_BYTES = 64_000_000
DEFAULT_SOUND_DB = -24.0
MIN_SOUND_DB = -48.0
MAX_SOUND_DB = -6.0


class SoundError(Exception):
    pass


def check_key(key: str) -> str:
    if not KEY_RE.match(key):
        raise SoundError("bad sound key")
    return key


def sound_file(folder: Path, key: str) -> Path:
    return folder / SOUNDS_DIR / f"{check_key(key)}.wav"


def missing(folder: Path, keys: list[str]) -> list[str]:
    """The keys whose sound files the engine does not have."""
    return [k for k in keys if not sound_file(folder, k).is_file()]


def save(folder: Path, key: str, data: bytes) -> None:
    """Keeps one sound file; only a RIFF WAVE file of reasonable size is accepted."""
    if (
        len(data) > MAX_SOUND_BYTES
        or len(data) < 44
        or data[:4] != b"RIFF"
        or data[8:12] != b"WAVE"
    ):
        raise SoundError("not a WAV file")
    target = sound_file(folder, key)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, target)


def keep_only(folder: Path, keys: set[str]) -> None:
    """Forgets the sound files the last export did not use."""
    base = folder / SOUNDS_DIR
    if not base.is_dir():
        return
    for path in base.glob("*.wav"):
        if path.stem not in keys:
            path.unlink(missing_ok=True)


def settings(params: dict[str, object]) -> tuple[bool, float]:
    """The switch and level of graphics sounds, read from the graphics track as sound.ts does."""
    db = params.get("sound_db")
    level = (
        float(db) if isinstance(db, (int, float)) and not isinstance(db, bool) else DEFAULT_SOUND_DB
    )
    if level != level or level in (float("inf"), float("-inf")):
        level = DEFAULT_SOUND_DB
    return params.get("sounds") is not False, min(MAX_SOUND_DB, max(MIN_SOUND_DB, level))
