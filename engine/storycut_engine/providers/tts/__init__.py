from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import httpx

from ..settings import ProviderSettings
from .base import TTS_LANGUAGES, Audio, TtsProvider, TtsVoice, VoiceStyle
from .chatterbox import ChatterboxProvider
from .edge import EdgeTtsProvider
from .gemini import GeminiTtsProvider
from .google_cloud import GoogleCloudTtsProvider
from .kokoro import KokoroProvider
from .piper import PiperProvider


def local_voice_options(
    settings: Callable[[], ProviderSettings], provider_id: str
) -> Callable[[], dict[str, str] | None]:
    """Options of a local voice server from the `tts` chain; None while it is disabled."""

    def options() -> dict[str, str] | None:
        entry = next((e for e in settings().tts if e.id == provider_id), None)
        if entry is None or not entry.enabled:
            return None
        return {
            "base_url": entry.base_url,
            "chunk_chars": str(entry.chunk_chars),
            "parallel": str(entry.parallel),
        }

    return options


def build_tts_providers(
    http: httpx.AsyncClient,
    models_dir: Path,
    settings: Callable[[], ProviderSettings] | None = None,
    gemini_key: Callable[[], str | None] | None = None,
    google_key: Callable[[], str | None] | None = None,
) -> dict[str, TtsProvider]:
    providers: list[TtsProvider] = [
        EdgeTtsProvider(),
        PiperProvider(http, models_dir / "piper"),
    ]
    if settings is not None:
        providers.append(ChatterboxProvider(http, local_voice_options(settings, "chatterbox")))
        providers.append(KokoroProvider(http, local_voice_options(settings, "kokoro")))
    if gemini_key is not None:
        providers.append(GeminiTtsProvider(http, gemini_key))
    if google_key is not None:
        providers.append(GoogleCloudTtsProvider(http, google_key))
    return {p.info.id: p for p in providers}


__all__ = [
    "TTS_LANGUAGES",
    "Audio",
    "ChatterboxProvider",
    "EdgeTtsProvider",
    "GeminiTtsProvider",
    "GoogleCloudTtsProvider",
    "KokoroProvider",
    "PiperProvider",
    "TtsProvider",
    "TtsVoice",
    "VoiceStyle",
    "build_tts_providers",
]
