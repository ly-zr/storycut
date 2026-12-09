"""Image generators (docs/ai-providers.md#изображения): local and online, behind one interface."""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

import httpx

from ..base import HealthStatus, ProviderInfo
from ..settings import ProviderSettings
from .comfyui import PRESETS, ComfyUiProvider, GeneratedImage, Progress, preset_for
from .pollinations import PollinationsProvider


class ImageProvider(Protocol):
    info: ProviderInfo

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus: ...

    async def free(self, options: dict[str, str] | None = None) -> None: ...

    async def generate(
        self,
        prompt: str,
        *,
        seed: int,
        width: int = ...,
        height: int = ...,
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
        reference: tuple[str, bytes] | None = None,
        reference_weight: float = ...,
        negative: str = "",
    ) -> GeneratedImage: ...


def build_image_providers(http: httpx.AsyncClient) -> dict[str, ImageProvider]:
    return {"comfyui": ComfyUiProvider(http), "pollinations": PollinationsProvider(http)}


class ImageGenerators:
    """The image generators of the user's settings: the first enabled one makes the pictures."""

    def __init__(
        self,
        providers: dict[str, ImageProvider],
        settings: Callable[[], ProviderSettings],
    ) -> None:
        self.providers = providers
        self._settings = settings

    def options(self, provider_id: str) -> dict[str, str]:
        entry = next((e for e in self._settings().image if e.id == provider_id), None)
        return {"model": entry.model, "base_url": entry.base_url} if entry else {}

    def active(self) -> tuple[ImageProvider, dict[str, str]] | None:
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
    "ImageProvider",
    "PollinationsProvider",
    "build_image_providers",
    "preset_for",
]
