"""Project file schema, version 1. See docs/project-format.md.

Times are integer microseconds; paths are relative to the project folder.
Sections that later stages will flesh out (brief, script, scenes...) are free-form for now.
"""

from __future__ import annotations

import time
import uuid
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SCHEMA_VERSION = 1

Language = Literal["en", "ru", "es", "de"]
TrackKind = Literal["graphics", "overlay_video", "main_video", "voice", "music", "sfx", "subtitles"]
TRACK_ORDER: tuple[TrackKind, ...] = (
    "graphics",
    "overlay_video",
    "main_video",
    "voice",
    "music",
    "sfx",
    "subtitles",
)


def _uid() -> str:
    return uuid.uuid4().hex


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class VideoSettings(_Model):
    resolution: tuple[int, int] = (1920, 1080)
    fps: int = Field(30, ge=1, le=120)
    sample_rate: int = 48000


class Transform(_Model):
    scale: float = 1.0
    x: float = 0.0
    y: float = 0.0
    rotation: float = 0.0
    crop: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)


class Filter(_Model):
    type: str
    params: dict[str, Any] = Field(default_factory=dict)


class Transition(_Model):
    type: str
    duration_us: int = Field(ge=0)


class EnvelopePoint(_Model):
    """A key point of a clip's gain, in the time of its source file (ADR 0034)."""

    at_us: int
    # At -60 dB or below the clip is silent.
    gain_db: float = Field(0.0, ge=-60, le=12)


class ClipAudio(_Model):
    volume_db: float = 0.0
    fade_in_us: int = Field(0, ge=0)
    fade_out_us: int = Field(0, ge=0)
    ducking: bool = False
    envelope: list[EnvelopePoint] = Field(default_factory=list, max_length=2000)


class Clip(_Model):
    id: str = Field(default_factory=_uid)
    asset_id: str | None = None
    template_id: str | None = None
    start_us: int = Field(ge=0)
    in_us: int = Field(0, ge=0)
    out_us: int = Field(gt=0)
    speed: float = Field(1.0, gt=0)
    transform: Transform = Field(default_factory=Transform)
    motion: dict[str, Any] | None = None
    opacity: float = Field(1.0, ge=0, le=1)
    fade_in_us: int = Field(0, ge=0)
    fade_out_us: int = Field(0, ge=0)
    filters: list[Filter] = Field(default_factory=list)
    transition_in: Transition | None = None
    audio: ClipAudio | None = None
    params: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _check(self) -> Clip:
        if (self.asset_id is None) == (self.template_id is None):
            raise ValueError("a clip needs exactly one of asset_id or template_id")
        if self.out_us <= self.in_us:
            raise ValueError("out_us must be greater than in_us")
        return self

    @property
    def duration_us(self) -> int:
        return round((self.out_us - self.in_us) / self.speed)


class Track(_Model):
    id: str = Field(default_factory=_uid)
    kind: TrackKind
    name: str = ""
    muted: bool = False
    # Solo (ADR 0091): when any track is solo, only solo tracks are heard.
    solo: bool = False
    locked: bool = False
    hidden: bool = False
    volume_db: float = 0.0
    # Settings of the whole track: the subtitles track keeps its `style` here (ADR 0016).
    params: dict[str, Any] = Field(default_factory=dict)
    clips: list[Clip] = Field(default_factory=list)


class Marker(_Model):
    id: str = Field(default_factory=_uid)
    at_us: int = Field(ge=0)
    label: str = ""
    kind: Literal["chapter", "note"] = "note"


def default_tracks() -> list[Track]:
    return [Track(id=f"track_{kind}", kind=kind) for kind in TRACK_ORDER]


class Timeline(_Model):
    duration_us: int = Field(0, ge=0)
    tracks: list[Track] = Field(default_factory=default_tracks)
    markers: list[Marker] = Field(default_factory=list)


class AssetOrigin(_Model):
    type: Literal["archive", "stock", "generated", "user", "manual_ai"]
    provider: str | None = None
    url: str | None = None
    author: str | None = None
    license: str | None = None
    attribution: str | None = None
    prompt: str | None = None
    seed: int | None = None
    model: str | None = None
    # Made by a paid service (ADR 0071): what it cost, in USD.
    cost_usd: float | None = None


class Asset(_Model):
    id: str = Field(default_factory=_uid)
    kind: Literal["image", "video", "audio"]
    path: str
    proxy_path: str | None = None
    width: int | None = None
    height: int | None = None
    duration_us: int | None = None
    origin: AssetOrigin


class Project(_Model):
    schema_version: Literal[1] = SCHEMA_VERSION
    id: str = Field(default_factory=_uid)
    title: str = Field(min_length=1, max_length=300)
    language: Language = "ru"
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)
    settings: VideoSettings = Field(default_factory=VideoSettings)
    brief: dict[str, Any] = Field(default_factory=dict)
    style_bible: dict[str, Any] = Field(default_factory=dict)
    script: dict[str, Any] = Field(default_factory=lambda: {"chapters": []})
    facts: list[dict[str, Any]] = Field(default_factory=list)
    pronunciation: dict[str, dict[str, str]] = Field(default_factory=dict)
    # Automatic stress marks by language: words of the script looked up (ADR 0041).
    stress: dict[str, dict[str, Any]] = Field(default_factory=dict)
    voices: dict[str, dict[str, Any]] = Field(default_factory=dict)
    scenes: list[dict[str, Any]] = Field(default_factory=list)
    assets: dict[str, Asset] = Field(default_factory=dict)
    timeline: Timeline = Field(default_factory=Timeline)
    # Other language versions of the video, and how the open one was translated (ADR 0063).
    variants: dict[str, dict[str, Any]] = Field(default_factory=dict)
    translation: dict[str, Any] | None = None
    publish: dict[str, Any] = Field(default_factory=dict)
    # Shorts cut from the long video and the open one (ADR 0088).
    shorts: dict[str, Any] = Field(default_factory=dict)
    # "Show translation": texts of the project translated into the interface language for the
    # author, by a hash of the text, then by language (ADR 0091).
    reader_translations: dict[str, dict[str, str]] = Field(default_factory=dict)
