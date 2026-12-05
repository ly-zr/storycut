"""Speech-to-text provider interface: word timings of voice-over audio."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from ..base import ProviderInfo

Progress = Callable[[float, str], None]


@dataclass(frozen=True)
class RecognizedWord:
    text: str
    start_us: int
    end_us: int
    probability: float = 1.0


class SttProvider(Protocol):
    info: ProviderInfo

    def unavailable_reason(self) -> str | None:
        """None when the provider can run; otherwise why it cannot (shown to the user)."""
        ...

    async def transcribe(
        self, path: Path, language: str, *, prompt: str | None, progress: Progress
    ) -> list[RecognizedWord]:
        """Recognized words of an audio file with their start and end times."""
        ...
