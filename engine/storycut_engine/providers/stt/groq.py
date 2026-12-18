"""Groq Whisper: online speech recognition with word timestamps on Groq's free tier.

Uses the same key as the Groq text provider (`groq.api_key`). Files up to 25 MB; a voice
fragment is far smaller. A fallback when faster-whisper cannot run locally.
"""

from __future__ import annotations

from pathlib import Path

import httpx

from ..base import ProviderError, ProviderInfo, classify_status
from ..secrets import SecretStore
from .base import Progress, RecognizedWord

URL = "https://api.groq.com/openai/v1/audio/transcriptions"
MODEL = "whisper-large-v3-turbo"
MEDIA_TYPES = {".mp3": "audio/mpeg", ".wav": "audio/wav"}


class GroqWhisperProvider:
    info = ProviderInfo(
        id="groq-whisper",
        category="stt",
        mode="free_api",
        name="Groq Whisper",
        license="groq",
        needs_key=True,
        key_url="https://console.groq.com/keys",
        languages=["en", "ru", "es", "de"],
        default_model=MODEL,
    )

    def __init__(self, http: httpx.AsyncClient, secrets: SecretStore) -> None:
        self._http = http
        self._secrets = secrets

    def _key(self) -> str | None:
        return self._secrets.get("groq.api_key")

    def unavailable_reason(self) -> str | None:
        return None if self._key() else "no Groq API key (Settings → AI providers)"

    async def transcribe(
        self, path: Path, language: str, *, prompt: str | None, progress: Progress
    ) -> list[RecognizedWord]:
        key = self._key()
        if not key:
            raise ProviderError(self.info.id, "no_key", "no Groq API key")
        progress(0.0, f"Groq {MODEL}")
        data = {
            "model": MODEL,
            "language": language,
            "response_format": "verbose_json",
            "timestamp_granularities[]": "word",
            "temperature": "0",
        }
        if prompt:
            data["prompt"] = prompt[:800]
        media_type = MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream")
        try:
            response = await self._http.post(
                URL,
                headers={"Authorization": f"Bearer {key}"},
                data=data,
                files={"file": (path.name, path.read_bytes(), media_type)},
                timeout=120,
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", f"{type(exc).__name__}") from exc
        if response.status_code != 200:
            raise ProviderError(
                self.info.id, classify_status(response.status_code), response.text[:300]
            )
        try:
            words = response.json().get("words") or []
            return [
                RecognizedWord(
                    str(w["word"]).strip(), round(w["start"] * 1e6), round(w["end"] * 1e6)
                )
                for w in words
                if str(w.get("word", "")).strip()
            ]
        except (ValueError, KeyError, TypeError) as exc:
            raise ProviderError(self.info.id, "bad_response", str(exc)) from exc
