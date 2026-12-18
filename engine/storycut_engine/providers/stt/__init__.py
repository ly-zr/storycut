from __future__ import annotations

from pathlib import Path

import httpx

from ...models import ModelManager
from ..secrets import SecretStore
from .base import RecognizedWord, SttProvider
from .chain import SttChain
from .faster_whisper import FasterWhisperProvider
from .groq import GroqWhisperProvider


def build_stt_chain(
    models: ModelManager, models_dir: Path, http: httpx.AsyncClient, secrets: SecretStore
) -> SttChain:
    return SttChain([FasterWhisperProvider(models, models_dir), GroqWhisperProvider(http, secrets)])


__all__ = [
    "FasterWhisperProvider",
    "GroqWhisperProvider",
    "RecognizedWord",
    "SttChain",
    "SttProvider",
    "build_stt_chain",
]
