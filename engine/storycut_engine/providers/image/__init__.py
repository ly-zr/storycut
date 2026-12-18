"""Image generators (docs/ai-providers.md#изображения): local and online, behind one interface."""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

import httpx

from ..base import HealthStatus, ProviderInfo
from ..settings import ProviderSettings
from .a1111 import A1111Provider
from .cloudflare import CloudflareImageProvider
from .comfyui import PRESETS, ComfyUiProvider, GeneratedImage, Progress, preset_for
from .kie import KieImageProvider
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
    return {
        "comfyui": ComfyUiProvider(http),
        "a1111": A1111Provider(http),
        "pollinations": PollinationsProvider(http),
        "cloudflare": CloudflareImageProvider(http),
        "kie_image": KieImageProvider(http),
    }


Keys = Callable[[ProviderInfo], str | None]


def secret_name(info: ProviderInfo) -> str:
    """Where a provider's key is kept: providers of one service share it (kie.ai)."""
    return f"{info.key_name or info.id}.api_key"


class ImageGenerators:
    """The image generators of the user's settings: the first enabled one makes the pictures,
    unless a job names another (one picture through a paid service, ADR 0071)."""

    def __init__(
        self,
        providers: dict[str, ImageProvider],
        settings: Callable[[], ProviderSettings],
        keys: Keys | None = None,
    ) -> None:
        self.providers = providers
        self._settings = settings
        self._keys = keys

    def options(self, provider_id: str) -> dict[str, str]:
        entry = next((e for e in self._settings().image if e.id == provider_id), None)
        options = {"model": entry.model, "base_url": entry.base_url} if entry else {}
        provider = self.providers.get(provider_id)
        key = self._keys(provider.info) if self._keys and provider is not None else None
        return {**options, "key": key} if key else options

    def pick(
        self, provider_id: str | None, model: str = ""
    ) -> tuple[ImageProvider, dict[str, str]] | None:
        """The named generator (enabled or not), or the first enabled one."""
        if provider_id:
            provider = self.providers.get(provider_id)
            if provider is None:
                raise ValueError(f"no image generator {provider_id}")
            options = self.options(provider_id)
            return provider, {**options, "model": model} if model else options
        return self.active()

    def chain(
        self, provider_id: str | None, model: str = ""
    ) -> list[tuple[ImageProvider, dict[str, str]]]:
        """The generators to try in order: the named one alone, or every enabled one, so a
        scene goes to the next when the first cannot make it (limit, service down)."""
        if provider_id:
            picked = self.pick(provider_id, model)
            return [picked] if picked else []
        return [
            (provider, self.options(entry.id))
            for entry in self._settings().image
            if entry.enabled and (provider := self.providers.get(entry.id)) is not None
        ]

    def active(self) -> tuple[ImageProvider, dict[str, str]] | None:
        for entry in self._settings().image:
            provider = self.providers.get(entry.id)
            if provider is not None and entry.enabled:
                return provider, self.options(entry.id)
        return None


__all__ = [
    "PRESETS",
    "A1111Provider",
    "CloudflareImageProvider",
    "ComfyUiProvider",
    "GeneratedImage",
    "ImageGenerators",
    "ImageProvider",
    "Keys",
    "KieImageProvider",
    "PollinationsProvider",
    "build_image_providers",
    "preset_for",
    "secret_name",
]
