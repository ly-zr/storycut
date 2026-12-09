"""Image generators (docs/ai-providers.md#изображения): local models behind one interface."""

from __future__ import annotations

from collections.abc import Callable

import httpx

from ..settings import ProviderSettings
from .comfyui import PRESETS, ComfyUiProvider, GeneratedImage, preset_for


def build_image_providers(http: httpx.AsyncClient) -> dict[str, ComfyUiProvider]:
    return {"comfyui": ComfyUiProvider(http)}


class ImageGenerators:
    """The image generators of the user's settings: the first enabled one makes the pictures."""

    def __init__(
        self,
        providers: dict[str, ComfyUiProvider],
        settings: Callable[[], ProviderSettings],
    ) -> None:
        self.providers = providers
        self._settings = settings

    def options(self, provider_id: str) -> dict[str, str]:
        entry = next((e for e in self._settings().image if e.id == provider_id), None)
        return {"model": entry.model, "base_url": entry.base_url} if entry else {}

    def active(self) -> tuple[ComfyUiProvider, dict[str, str]] | None:
        for entry in self._settings().image:
            provider = self.providers.get(entry.id)
            if provider is not None and entry.enabled:
                return provider, {"model": entry.model, "base_url": entry.base_url}
        return None


__all__ = [
    "PRESETS",
    "ComfyUiProvider",
    "GeneratedImage",
    "ImageGenerators",
    "build_image_providers",
    "preset_for",
]
