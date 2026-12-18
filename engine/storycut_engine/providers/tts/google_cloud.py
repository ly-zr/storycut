"""Google Cloud Text-to-Speech: the user's own API key (ADR 0094).

The free tier is monthly and per voice type (about 4M characters for Standard and WaveNet,
1M for Neural2 and Chirp 3 HD); above it Google bills the card linked to the key's project.
The voice list comes from the API, so new voices appear without code changes. Audio is asked
for as 24 kHz LINEAR16 (a WAV file per request); the pieces are joined into one WAV.
"""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import re
import wave
from collections.abc import Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import TTS_LANGUAGES, Audio, Progress, TtsVoice, VoiceStyle
from .gemini import pcm_to_wav, split_text

log = logging.getLogger(__name__)

API = "https://texttospeech.googleapis.com/v1"
PROVIDER_ID = "google_tts"
RATE = 24_000
# The API takes at most 5000 bytes of text; Cyrillic takes two bytes a letter.
MAX_CHARS = 2000
RETRY_DELAYS_S = (5.0, 20.0)
LOCALES = {"en": "en-US", "ru": "ru-RU", "es": "es-ES", "de": "de-DE"}
# Voice types from the best to the plainest, as they appear in voice names.
TIERS = ("Chirp3-HD", "Chirp-HD", "Studio", "Neural2", "Polyglot", "News", "Wavenet", "Standard")
TIER_NAMES = {"Chirp3-HD": "Chirp 3 HD", "Chirp-HD": "Chirp HD"}
GENDERS = {"MALE": "male", "FEMALE": "female"}

Key = Callable[[], str | None]


def tier_of(name: str) -> str:
    """The voice type of a Google voice name such as "ru-RU-Chirp3-HD-Charon"."""
    return next((t for t in TIERS if f"-{t}-" in name), "")


def display_name(name: str, locale: str) -> str:
    """ "Charon · Chirp 3 HD" for "en-US-Chirp3-HD-Charon"."""
    tier = tier_of(name)
    rest = name[len(locale) + 1 :] if name.startswith(f"{locale}-") else name
    short = rest[len(tier) + 1 :] if tier and rest.startswith(f"{tier}-") else rest
    label = TIER_NAMES.get(tier, tier)
    return f"{short} · {label}" if label else short


def _sort_key(voice: TtsVoice) -> tuple[int, str]:
    tier = tier_of(voice.id)
    return (TIERS.index(tier) if tier in TIERS else len(TIERS), voice.id)


def wav_frames(data: bytes) -> tuple[bytes, int]:
    """The PCM frames and sample rate of a WAV answer; raw PCM is taken as it is."""
    if data[:4] != b"RIFF":
        return data, RATE
    with wave.open(io.BytesIO(data), "rb") as wav:
        return wav.readframes(wav.getnframes()), wav.getframerate()


class GoogleCloudTtsProvider:
    info = ProviderInfo(
        id=PROVIDER_ID,
        category="tts",
        mode="user_key",
        name="Google Cloud TTS",
        license="google-cloud",
        needs_key=True,
        key_url="https://console.cloud.google.com/apis/library/texttospeech.googleapis.com",
        languages=list(TTS_LANGUAGES),
    )

    def __init__(self, http: httpx.AsyncClient, key: Key) -> None:
        self.http = http
        self._key = key
        self._voices: dict[str, list[TtsVoice]] = {}
        self.retry_delays: tuple[float, ...] = RETRY_DELAYS_S

    def _require_key(self) -> str:
        key = self._key()
        if not key:
            raise ProviderError(
                PROVIDER_ID, "no_key", "add the Google Cloud key in Settings → AI providers"
            )
        return key

    async def _call(self, method: str, path: str, key: str, **kwargs: Any) -> Any:
        delays = list(self.retry_delays)
        while True:
            try:
                response = await self.http.request(
                    method, f"{API}{path}", headers={"x-goog-api-key": key}, timeout=120, **kwargs
                )
            except httpx.HTTPError as exc:
                raise ProviderError(PROVIDER_ID, "unavailable", f"no answer ({exc})") from exc
            if response.status_code in (429, 500, 503) and delays:
                await asyncio.sleep(delays.pop(0))
                continue
            if response.status_code != 200:
                raise ProviderError(
                    PROVIDER_ID,
                    classify_status(response.status_code),
                    f"HTTP {response.status_code}: {response.text[:300]}",
                )
            try:
                return response.json()
            except ValueError as exc:
                raise ProviderError(PROVIDER_ID, "bad_response", "not JSON") from exc

    async def voices(self, language: str) -> list[TtsVoice]:
        if language not in TTS_LANGUAGES or not self._key():
            return []
        if language in self._voices:
            return self._voices[language]
        locale = LOCALES[language]
        params = {"languageCode": locale}
        data = await self._call("GET", "/voices", self._require_key(), params=params)
        found: list[TtsVoice] = []
        for item in data.get("voices") or []:
            name = str(item.get("name") or "")
            if not name.startswith(f"{locale}-") or locale not in (item.get("languageCodes") or []):
                continue
            found.append(
                TtsVoice(
                    id=name,
                    provider=PROVIDER_ID,
                    name=display_name(name, locale),
                    language=language,
                    locale=locale,
                    gender=GENDERS.get(str(item.get("ssmlGender"))),  # type: ignore[arg-type]
                )
            )
        found.sort(key=_sort_key)
        self._voices[language] = found
        return found

    def needs_download(self, voice: str) -> bool:
        return False

    async def download(self, voice: str, progress: Progress) -> None:
        """Nothing to download: speech is made on Google's servers."""

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        speed: float = 1.0,
        language: str | None = None,
        style: VoiceStyle | None = None,
    ) -> Audio:
        key = self._require_key()
        found = re.match(r"^([a-z]{2,3}-[A-Z]{2})-", voice)
        if not found:
            raise ProviderError(PROVIDER_ID, "bad_request", f"unknown voice {voice}")
        audio_config: dict[str, Any] = {"audioEncoding": "LINEAR16", "sampleRateHertz": RATE}
        if abs(speed - 1.0) > 0.01:
            audio_config["speakingRate"] = round(min(max(speed, 0.25), 4.0), 2)
        # Stress marks (U+0301) are dropped: Google's voices do not read them.
        clean = text.replace("́", "")
        pcm = bytearray()
        rate = RATE
        for piece in split_text(clean, MAX_CHARS):
            body = {
                "input": {"text": piece},
                "voice": {"languageCode": found.group(1), "name": voice},
                "audioConfig": audio_config,
            }
            data = await self._call("POST", "/text:synthesize", key, json=body)
            content = data.get("audioContent") if isinstance(data, dict) else None
            if not content:
                raise ProviderError(PROVIDER_ID, "bad_response", "no audio in the answer")
            frames, rate = wav_frames(base64.b64decode(content))
            pcm += frames
        if not pcm:
            raise ProviderError(PROVIDER_ID, "bad_response", "empty audio")
        return Audio(
            data=pcm_to_wav(bytes(pcm), rate),
            ext="wav",
            duration_us=(len(pcm) // 2) * 1_000_000 // rate,
        )

    async def health(self) -> HealthStatus:
        if not self._key():
            return HealthStatus(ok=False, message="no Google Cloud key")
        self._voices.pop("en", None)
        try:
            voices = await self.voices("en")
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
        return HealthStatus(ok=True, message=f"{len(voices)} English voices")
