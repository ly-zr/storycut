"""Music generators (docs/ai-providers.md#музыка): local models behind one interface."""

from __future__ import annotations

from collections.abc import Callable

import httpx

from ..settings import ProviderSettings
from .ace_step import AceStepProvider, GeneratedPiece


def build_music_providers(http: httpx.AsyncClient) -> dict[str, AceStepProvider]:
    return {"ace_step": AceStepProvider(http)}


class MusicGenerators:
    """The music generators of the user's settings: the first enabled one makes the music."""

    def __init__(
        self,
        providers: dict[str, AceStepProvider],
        settings: Callable[[], ProviderSettings],
    ) -> None:
        self.providers = providers
        self._settings = settings

    def options(self, provider_id: str) -> dict[str, str]:
        entry = next((e for e in self._settings().music if e.id == provider_id), None)
        return {"model": entry.model, "base_url": entry.base_url} if entry else {}

    def active(self) -> tuple[AceStepProvider, dict[str, str]] | None:
        for entry in self._settings().music:
            provider = self.providers.get(entry.id)
            if provider is not None and entry.enabled:
                return provider, {"model": entry.model, "base_url": entry.base_url}
        return None


__all__ = ["AceStepProvider", "GeneratedPiece", "MusicGenerators", "build_music_providers"]
