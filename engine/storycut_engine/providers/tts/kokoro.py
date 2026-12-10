"""Kokoro-82M: a small, fast and natural local voice (Apache 2.0, ADR 0075).

Kokoro runs in its own server, like Chatterbox: the user installs Kokoro-FastAPI
(https://github.com/remsky/Kokoro-FastAPI, Apache 2.0; start-gpu.ps1 / start-cpu.ps1 on Windows,
or Docker). It listens at http://127.0.0.1:8880 and speaks the OpenAI speech API:
`GET /v1/audio/voices`, `POST /v1/audio/speech`.

Of the project languages Kokoro speaks only English and Spanish. Voice ids start with the
language letter ("a" American and "b" British English, "e" Spanish) and the gender ("f"/"m"),
e.g. `af_heart`, `bm_george`, `ef_dora`. For Russian and German it lists no voices, so the
voice step falls back to Chatterbox, Edge TTS or Piper.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import Audio, Progress, TtsVoice, VoiceStyle
from .piper import wav_duration_us

DEFAULT_URL = "http://127.0.0.1:8880"
PROVIDER_ID = "kokoro"
LANGUAGES = ("en", "es")
# Voice id prefix → (project language, locale, Kokoro lang_code).
PREFIXES = {
    "a": ("en", "en-US", "a"),
    "b": ("en", "en-GB", "b"),
    "e": ("es", "es-ES", "e"),
}
SYNTH_TIMEOUT_S = 10 * 60
INSTALL_HINT = "start Kokoro-FastAPI (start-gpu.ps1 or start-cpu.ps1 in its folder)"

Options = Callable[[], dict[str, str] | None]


def voice_language(voice: str) -> tuple[str, str, str] | None:
    """(language, locale, lang_code) of a Kokoro voice id, or None for another language."""
    return PREFIXES.get(voice[:1].lower()) if len(voice) > 3 and voice[2] == "_" else None


def display_name(voice: str) -> str:
    """ "af_heart" → "Heart"; a blend "af_bella+af_sky" stays as it is."""
    if "+" in voice or "_" not in voice:
        return voice
    return voice.split("_", 1)[1].replace("_", " ").title()


class KokoroProvider:
    info = ProviderInfo(
        id=PROVIDER_ID,
        category="tts",
        mode="local",
        name="Kokoro (English, Spanish)",
        license="Apache-2.0",
        needs_key=False,
        key_url="https://github.com/remsky/Kokoro-FastAPI",
        vram_mb=1024,
        languages=list(LANGUAGES),
    )

    def __init__(self, http: httpx.AsyncClient, options: Options) -> None:
        self.http = http
        self._options = options

    def _base(self, options: dict[str, str] | None = None) -> str:
        opts = options if options is not None else (self._options() or {})
        return (opts.get("base_url") or DEFAULT_URL).rstrip("/")

    def _unreachable(self, base: str, exc: Exception) -> ProviderError:
        return ProviderError(
            PROVIDER_ID, "unavailable", f"no Kokoro server at {base} ({exc}); {INSTALL_HINT}"
        )

    async def _voice_ids(self, base: str) -> list[str]:
        try:
            response = await self.http.get(f"{base}/v1/audio/voices", timeout=15)
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code != 200:
            raise ProviderError(
                PROVIDER_ID, classify_status(response.status_code), response.text[:300]
            )
        try:
            data: Any = response.json()
        except ValueError as exc:
            raise ProviderError(PROVIDER_ID, "bad_response", "voices: not JSON") from exc
        items = data.get("voices") if isinstance(data, dict) else data
        out: list[str] = []
        for item in items or []:
            name = (
                item
                if isinstance(item, str)
                else (item or {}).get("id") or (item or {}).get("name")
            )
            if isinstance(name, str) and name:
                out.append(name)
        return out

    async def voices(self, language: str) -> list[TtsVoice]:
        """The server's voices of the language; none while the provider is off or for ru/de."""
        if self._options() is None or language not in LANGUAGES:
            return []
        result: list[TtsVoice] = []
        for voice in await self._voice_ids(self._base()):
            found = voice_language(voice)
            if not found or found[0] != language:
                continue
            gender = {"f": "female", "m": "male"}.get(voice[1:2].lower())
            result.append(
                TtsVoice(
                    id=voice,
                    provider=PROVIDER_ID,
                    name=display_name(voice),
                    language=language,
                    locale=found[1],
                    gender=gender,  # type: ignore[arg-type]
                    license_url="https://huggingface.co/hexgrad/Kokoro-82M",
                )
            )
        return result

    def needs_download(self, voice: str) -> bool:
        return False

    async def download(self, voice: str, progress: Progress) -> None:
        return None

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        speed: float = 1.0,
        language: str | None = None,
        style: VoiceStyle | None = None,
    ) -> Audio:
        found = voice_language(voice)
        if language and language not in LANGUAGES:
            raise ProviderError(
                PROVIDER_ID,
                "bad_request",
                f"Kokoro does not speak {language}: choose Chatterbox, Edge TTS or Piper",
            )
        if found is None:
            raise ProviderError(PROVIDER_ID, "bad_request", f"unknown Kokoro voice: {voice}")
        base = self._base()
        body = {
            "model": "kokoro",
            "input": text,
            "voice": voice,
            "response_format": "wav",
            "speed": round(min(2.0, max(0.5, speed)), 3),
            "lang_code": found[2],
            "stream": False,
        }
        try:
            response = await self.http.post(
                f"{base}/v1/audio/speech", json=body, timeout=SYNTH_TIMEOUT_S
            )
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code != 200:
            detail = response.text[:300]
            raise ProviderError(PROVIDER_ID, classify_status(response.status_code), detail)
        data = response.content
        try:
            duration = wav_duration_us(data)
        except Exception as exc:  # wave raises several kinds of errors on a bad header
            raise ProviderError(PROVIDER_ID, "bad_response", f"not a WAV file ({exc})") from exc
        if duration <= 0:
            raise ProviderError(PROVIDER_ID, "bad_response", "empty audio")
        return Audio(data, "wav", duration)

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        voices = await self._voice_ids(self._base(options))
        usable = [v for v in voices if voice_language(v)]
        if not usable:
            return HealthStatus(ok=False, message="the server lists no English or Spanish voices")
        return HealthStatus(ok=True, message=f"{len(usable)} voices (en, es)", models=usable[:50])
