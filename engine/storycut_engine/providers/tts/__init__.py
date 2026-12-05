from __future__ import annotations

from pathlib import Path

import httpx

from .base import TTS_LANGUAGES, Audio, TtsProvider, TtsVoice
from .edge import EdgeTtsProvider
from .piper import PiperProvider


def build_tts_providers(http: httpx.AsyncClient, models_dir: Path) -> dict[str, TtsProvider]:
    providers: list[TtsProvider] = [
        EdgeTtsProvider(),
        PiperProvider(http, models_dir / "piper"),
    ]
    return {p.info.id: p for p in providers}


__all__ = [
    "TTS_LANGUAGES",
    "Audio",
    "EdgeTtsProvider",
    "PiperProvider",
    "TtsProvider",
    "TtsVoice",
    "build_tts_providers",
]
