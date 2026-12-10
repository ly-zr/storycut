"""Video generators (docs/ai-providers.md#видео): short clips made from a scene's picture."""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

import httpx

from ..base import HealthStatus, ProviderInfo
from ..image.comfyui import Progress
from ..settings import ProviderSettings
from .kie import KieVideoProvider
from .wan import PRESETS, GeneratedVideo, WanVideoProvider, frames_for, video_preset_for


class VideoProvider(Protocol):
    info: ProviderInfo

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus: ...

    async def free(self, options: dict[str, str] | None = None) -> None: ...

    async def animate(
        self,
        picture: tuple[str, bytes],
        prompt: str,
        *,
        seed: int,
        frames: int,
        size: str = ...,
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
    ) -> GeneratedVideo: ...


def build_video_providers(http: httpx.AsyncClient) -> dict[str, VideoProvider]:
    return {"comfyui_video": WanVideoProvider(http), "kie_video": KieVideoProvider(http)}


class VideoGenerators:
    """The video generators of the user's settings: the first enabled one makes the clips,
    unless a job names another (one clip through a paid service, ADR 0071)."""

    def __init__(
        self,
        providers: dict[str, VideoProvider],
        settings: Callable[[], ProviderSettings],
        keys: Callable[[ProviderInfo], str | None] | None = None,
    ) -> None:
        self.providers = providers
        self._settings = settings
        self._keys = keys

    def options(self, provider_id: str) -> dict[str, str]:
        entry = next((e for e in self._settings().video if e.id == provider_id), None)
        options = {"model": entry.model, "base_url": entry.base_url} if entry else {}
        provider = self.providers.get(provider_id)
        key = self._keys(provider.info) if self._keys and provider is not None else None
        return {**options, "key": key} if key else options

    def pick(
        self, provider_id: str | None, model: str = ""
    ) -> tuple[VideoProvider, dict[str, str]] | None:
        """The named generator (enabled or not), or the first enabled one."""
        if provider_id:
            provider = self.providers.get(provider_id)
            if provider is None:
                raise ValueError(f"no video generator {provider_id}")
            options = self.options(provider_id)
            return provider, {**options, "model": model} if model else options
        return self.active()

    def active(self) -> tuple[VideoProvider, dict[str, str]] | None:
        for entry in self._settings().video:
            provider = self.providers.get(entry.id)
            if provider is not None and entry.enabled:
                return provider, self.options(entry.id)
        return None


__all__ = [
    "PRESETS",
    "GeneratedVideo",
    "KieVideoProvider",
    "VideoGenerators",
    "VideoProvider",
    "WanVideoProvider",
    "build_video_providers",
    "frames_for",
    "video_preset_for",
]
