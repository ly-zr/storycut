from __future__ import annotations

from collections.abc import Callable

import httpx

from ..secrets import SecretStore
from ..settings import ProviderSettings
from .base import (
    USER_AGENT,
    MediaCandidate,
    MediaKind,
    MediaProvider,
    SearchKind,
    SearchRequest,
    license_allowed,
    music_license_allowed,
    normalize_license,
    sound_license_allowed,
)
from .cleveland import ClevelandProvider
from .europeana import EuropeanaProvider
from .freesound import FreesoundProvider
from .incompetech import IncompetechProvider
from .internet_archive import InternetArchiveProvider
from .met import MetProvider
from .nasa import NasaProvider
from .pexels import PexelsProvider
from .pixabay import PixabayProvider
from .smithsonian import SmithsonianProvider
from .wikimedia import WikimediaProvider


def build_media_providers(http: httpx.AsyncClient) -> dict[str, MediaProvider]:
    providers: list[MediaProvider] = [
        WikimediaProvider(http),
        MetProvider(http),
        ClevelandProvider(http),
        SmithsonianProvider(http),
        EuropeanaProvider(http),
        NasaProvider(http),
        InternetArchiveProvider(http),
        PexelsProvider(http),
        PixabayProvider(http),
        IncompetechProvider(http),
        FreesoundProvider(http),
    ]
    return {p.info.id: p for p in providers}


class MediaSources:
    """The media sources of the user's settings, in their order, with their keys."""

    def __init__(
        self,
        providers: dict[str, MediaProvider],
        settings: Callable[[], ProviderSettings],
        secrets: SecretStore,
    ) -> None:
        self.providers = providers
        self._settings = settings
        self._secrets = secrets

    def key_for(self, provider_id: str) -> str | None:
        return self._secrets.get(f"{provider_id}.api_key")

    def usable(self) -> tuple[list[tuple[MediaProvider, str | None]], dict[str, str]]:
        """Enabled sources that can work, in order; and why the others are skipped."""
        usable: list[tuple[MediaProvider, str | None]] = []
        skipped: dict[str, str] = {}
        for entry in self._settings().media:
            provider = self.providers.get(entry.id)
            if provider is None or not entry.enabled:
                continue
            key = self.key_for(entry.id)
            if provider.info.needs_key and not key:
                skipped[entry.id] = "no_key"
                continue
            usable.append((provider, key))
        return usable, skipped


__all__ = [
    "USER_AGENT",
    "ClevelandProvider",
    "EuropeanaProvider",
    "FreesoundProvider",
    "IncompetechProvider",
    "InternetArchiveProvider",
    "MediaCandidate",
    "MediaKind",
    "MediaProvider",
    "MediaSources",
    "MetProvider",
    "NasaProvider",
    "PexelsProvider",
    "PixabayProvider",
    "SearchKind",
    "SearchRequest",
    "SmithsonianProvider",
    "WikimediaProvider",
    "build_media_providers",
    "license_allowed",
    "music_license_allowed",
    "normalize_license",
    "sound_license_allowed",
]
