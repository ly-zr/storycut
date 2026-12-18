"""Gemini TTS: Google's speech models through the Gemini API (free tier, the user's key).

The key is the same as for the Gemini text provider (`gemini.api_key`). The model returns raw
16-bit PCM, 24 kHz mono; it is wrapped into WAV here. The language is detected from the text,
so every voice speaks all four project languages. Speed has no parameter: it is asked for in
words before the text. The free tier allows only a few requests a minute and per day, so long
scripts may need several days or a paid key.
"""

from __future__ import annotations

import asyncio
import base64
import io
import re
import wave
from collections.abc import Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import TTS_LANGUAGES, Audio, Progress, TtsVoice, VoiceStyle

API = "https://generativelanguage.googleapis.com/v1beta"
PROVIDER_ID = "gemini_tts"
MODELS = ("gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts")
RATE = 24_000
MAX_CHARS = 1500
RETRY_DELAYS_S = (10.0, 30.0, 60.0)
LOCALES = {"en": "en-US", "ru": "ru-RU", "es": "es-ES", "de": "de-DE"}

# The 30 prebuilt voices and their gender.
VOICES: dict[str, str] = {
    "Zephyr": "female", "Puck": "male", "Charon": "male", "Kore": "female",
    "Fenrir": "male", "Leda": "female", "Orus": "male", "Aoede": "female",
    "Callirrhoe": "female", "Autonoe": "female", "Enceladus": "male", "Iapetus": "male",
    "Umbriel": "male", "Algieba": "male", "Despina": "female", "Erinome": "female",
    "Algenib": "male", "Rasalgethi": "male", "Laomedeia": "female", "Achernar": "female",
    "Alnilam": "male", "Schedar": "male", "Gacrux": "female", "Pulcherrima": "female",
    "Achird": "male", "Zubenelgenubi": "male", "Vindemiatrix": "female", "Sadachbia": "male",
    "Sadaltager": "male", "Sulafat": "female",
}  # fmt: skip

Key = Callable[[], str | None]


def pace_prompt(text: str, speed: float) -> str:
    """The text with a spoken instruction about the pace (the API has no speed field)."""
    if speed >= 1.15:
        return f"Read aloud at a brisk pace: {text}"
    if speed > 1.02:
        return f"Read aloud slightly faster than usual: {text}"
    if speed <= 0.85:
        return f"Read aloud slowly and calmly: {text}"
    if speed < 0.98:
        return f"Read aloud slightly slower than usual: {text}"
    return f"Read aloud in a calm documentary narrator voice: {text}"


def split_text(text: str, limit: int = MAX_CHARS) -> list[str]:
    """Pieces of at most `limit` characters, cut between sentences where possible."""
    sentences = re.split(r"(?<=[.!?…])\s+", text.strip())
    pieces: list[str] = []
    current = ""
    for sentence in sentences:
        while len(sentence) > limit:
            cut = sentence.rfind(" ", 0, limit)
            cut = cut if cut > 0 else limit
            if current:
                pieces.append(current)
                current = ""
            pieces.append(sentence[:cut].strip())
            sentence = sentence[cut:].strip()
        if current and len(current) + 1 + len(sentence) > limit:
            pieces.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        pieces.append(current)
    return [p for p in pieces if p]


def pcm_to_wav(pcm: bytes, rate: int = RATE) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm)
    return out.getvalue()


def _rate_of(mime: str) -> int:
    found = re.search(r"rate=(\d+)", mime)
    return int(found.group(1)) if found else RATE


class GeminiTtsProvider:
    info = ProviderInfo(
        id=PROVIDER_ID,
        category="tts",
        mode="free_api",
        name="Gemini TTS",
        license="gemini",
        needs_key=True,
        key_url="https://aistudio.google.com/apikey",
        languages=list(TTS_LANGUAGES),
        default_model=MODELS[0],
        key_name="gemini",
    )

    def __init__(self, http: httpx.AsyncClient, key: Key) -> None:
        self.http = http
        self._key = key
        self.retry_delays: tuple[float, ...] = RETRY_DELAYS_S

    def _require_key(self) -> str:
        key = self._key()
        if not key:
            raise ProviderError(
                PROVIDER_ID, "no_key", "add the Gemini key in Settings → AI providers"
            )
        return key

    async def voices(self, language: str) -> list[TtsVoice]:
        if language not in TTS_LANGUAGES:
            return []
        return [
            TtsVoice(
                id=name,
                provider=PROVIDER_ID,
                name=name,
                language=language,
                locale=LOCALES[language],
                gender=gender,  # type: ignore[arg-type]
            )
            for name, gender in VOICES.items()
        ]

    def needs_download(self, voice: str) -> bool:
        return False

    async def download(self, voice: str, progress: Progress) -> None:
        """Nothing to download: speech is made on Google's servers."""

    async def _speak(self, key: str, text: str, voice: str) -> tuple[bytes, int]:
        body = {
            "contents": [{"parts": [{"text": text}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        }
        delays = list(self.retry_delays)
        while True:
            try:
                response = await self.http.post(
                    f"{API}/models/{MODELS[0]}:generateContent",
                    json=body,
                    headers={"x-goog-api-key": key},
                    timeout=180,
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
            break
        try:
            data: Any = response.json()
            part = data["candidates"][0]["content"]["parts"][0]["inlineData"]
            return base64.b64decode(part["data"]), _rate_of(str(part.get("mimeType", "")))
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise ProviderError(PROVIDER_ID, "bad_response", "no audio in the answer") from exc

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
        if voice not in VOICES:
            raise ProviderError(PROVIDER_ID, "bad_request", f"unknown voice {voice}")
        # Stress marks (U+0301) are not needed: the model reads Russian well without them.
        clean = text.replace("́", "")
        pcm = bytearray()
        rate = RATE
        for piece in split_text(clean):
            chunk, rate = await self._speak(key, pace_prompt(piece, speed), voice)
            pcm += chunk
        if not pcm:
            raise ProviderError(PROVIDER_ID, "bad_response", "empty audio")
        frames = len(pcm) // 2
        return Audio(
            data=pcm_to_wav(bytes(pcm), rate), ext="wav", duration_us=frames * 1_000_000 // rate
        )

    async def health(self) -> HealthStatus:
        key = self._key()
        if not key:
            return HealthStatus(ok=False, message="no Gemini key", models=list(MODELS))
        return HealthStatus(ok=True, message=f"{len(VOICES)} voices", models=list(MODELS))
