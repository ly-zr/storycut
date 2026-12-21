"""Text-to-speech provider interface."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, Protocol

from pydantic import BaseModel

from ..base import HealthStatus, ProviderInfo

TTS_LANGUAGES = ("en", "ru", "es", "de")

Progress = Callable[[float, str], None]


class TtsVoice(BaseModel):
    """A voice the user can pick in wizard step 5."""

    id: str
    provider: str
    name: str
    language: str  # "en" | "ru" | "es" | "de"
    locale: str  # "ru-RU"
    gender: Literal["male", "female"] | None = None
    quality: str | None = None
    # False for local voices whose model is not downloaded yet.
    installed: bool = True
    size_mb: float | None = None
    # Where the voice's own license is described (Piper voices each have one).
    license_url: str | None = None
    # A voice cloned from the user's own sample (Chatterbox, ADR 0038).
    cloned: bool = False
    # The user set the gender (cloned and multi-speaker voices; remembered).
    gender_set_by_user: bool = False


@dataclass(frozen=True)
class VoiceStyle:
    """Expressiveness of models that have it (Chatterbox); other providers ignore it.

    `exaggeration`: 0.25 calm … 0.5 neutral … 2.0 very emotional. `cfg_weight`: how closely the
    model follows the voice sample and its pace (lower: slower, more deliberate speech).
    """

    exaggeration: float = 0.5
    cfg_weight: float = 0.5


@dataclass(frozen=True)
class Audio:
    data: bytes
    ext: Literal["wav", "mp3"]
    duration_us: int

    @property
    def media_type(self) -> str:
        return "audio/wav" if self.ext == "wav" else "audio/mpeg"


class TtsProvider(Protocol):
    info: ProviderInfo

    async def voices(self, language: str) -> list[TtsVoice]: ...

    def needs_download(self, voice: str) -> bool:
        """True when the voice model has to be downloaded before synthesis."""
        ...

    async def download(self, voice: str, progress: Progress) -> None: ...

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        speed: float = 1.0,
        language: str | None = None,
        style: VoiceStyle | None = None,
    ) -> Audio:
        """`language` and `style` matter only to multilingual, expressive models."""
        ...

    async def health(self) -> HealthStatus: ...
