"""Edge TTS: Microsoft neural voices through the `edge-tts` library (no key needed).

The service is unofficial: it may stop working or change, so errors are reported clearly and
Piper stays available as an offline fallback.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from ..base import HealthStatus, ProviderError, ProviderInfo
from .base import TTS_LANGUAGES, Audio, Progress, TtsVoice, VoiceStyle

log = logging.getLogger(__name__)

# edge-tts always asks for "audio-24khz-48kbitrate-mono-mp3": a constant bitrate, so the
# duration follows from the size.
MP3_BYTES_PER_SECOND = 48_000 // 8
CATALOG_TTL_S = 24 * 3600
RETRY_DELAYS_S = (2.0, 5.0, 10.0)
MAX_PARALLEL = 2

ListVoices = Callable[[], Awaitable[list[dict[str, Any]]]]
Stream = Callable[[str, str, str], AsyncIterator[dict[str, Any]]]


async def _list_voices() -> list[dict[str, Any]]:
    import edge_tts

    return [dict(v) for v in await edge_tts.list_voices()]


async def _stream(text: str, voice: str, rate: str) -> AsyncIterator[dict[str, Any]]:
    import edge_tts

    communicate = edge_tts.Communicate(text, voice, rate=rate)
    async for chunk in communicate.stream():
        yield dict(chunk)


def rate_of(speed: float) -> str:
    """1.0 → "+0%", 1.15 → "+15%", 0.9 → "-10%"."""
    return f"{round((speed - 1.0) * 100):+d}%"


class EdgeTtsProvider:
    info = ProviderInfo(
        id="edge",
        category="tts",
        mode="free_api",
        name="Edge TTS",
        license="edge-tts",
        needs_key=False,
        languages=list(TTS_LANGUAGES),
    )

    def __init__(self, list_voices: ListVoices = _list_voices, stream: Stream = _stream) -> None:
        self._list_voices = list_voices
        self._stream = stream
        self._catalog: list[TtsVoice] | None = None
        self._catalog_at = 0.0
        self.retry_delays: tuple[float, ...] = RETRY_DELAYS_S
        # Several parallel connections from one address make refusals more likely.
        self._slots = asyncio.Semaphore(MAX_PARALLEL)

    async def _all_voices(self) -> list[TtsVoice]:
        if self._catalog is not None and time.monotonic() - self._catalog_at < CATALOG_TTL_S:
            return self._catalog
        try:
            raw = await self._list_voices()
        except Exception as exc:  # aiohttp and edge-tts raise many kinds of errors
            raise ProviderError(
                self.info.id, "unavailable", f"{type(exc).__name__}: {exc}"
            ) from exc
        voices = []
        for item in raw:
            locale = str(item.get("Locale", ""))
            language = locale.split("-")[0].lower()
            short = str(item.get("ShortName", ""))
            # Multilingual voices are offered for every language (see voices()).
            if not short or (language not in TTS_LANGUAGES and not _multilingual(short)):
                continue
            gender = str(item.get("Gender", "")).lower()
            voices.append(
                TtsVoice(
                    id=short,
                    provider=self.info.id,
                    name=_display_name(short, locale),
                    language=language,
                    locale=locale,
                    gender=gender if gender in ("male", "female") else None,
                )
            )
        voices.sort(key=lambda v: (v.locale, v.name))
        self._catalog, self._catalog_at = voices, time.monotonic()
        return voices

    async def voices(self, language: str) -> list[TtsVoice]:
        """Voices of the language, then multilingual voices that can also read it.

        Native voices come first. Multilingual ones are a reliable alternative: the service
        sometimes refuses texts for a native voice (seen with ru-RU voices).
        """
        voices = await self._all_voices()
        native = [v for v in voices if v.language == language]
        others = [
            v.model_copy(update={"language": language})
            for v in voices
            if v.language != language and _multilingual(v.id)
        ]
        return native + others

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
        # The service now and then closes the connection before any audio, for texts it reads
        # fine a few seconds later: retry with growing pauses before giving up.
        last: ProviderError | None = None
        for attempt, delay in enumerate((0.0, *self.retry_delays)):
            if delay:
                await asyncio.sleep(delay)
            try:
                async with self._slots:
                    return await self._synthesize_once(text, voice, speed)
            except ProviderError as exc:
                last = exc
                log.warning(
                    "Edge TTS attempt %d for %s failed: %s", attempt + 1, voice, exc.message
                )
        assert last is not None
        raise last

    async def _synthesize_once(self, text: str, voice: str, speed: float) -> Audio:
        data = bytearray()
        try:
            async for chunk in self._stream(text, voice, rate_of(speed)):
                if chunk.get("type") == "audio":
                    data += chunk.get("data") or b""
        except Exception as exc:
            raise ProviderError(
                self.info.id, "unavailable", f"{type(exc).__name__}: {exc}"
            ) from exc
        if not data:
            raise ProviderError(self.info.id, "bad_response", "no audio received")
        duration_us = len(data) * 1_000_000 // MP3_BYTES_PER_SECOND
        return Audio(bytes(data), "mp3", duration_us)

    async def health(self) -> HealthStatus:
        voices = await self._all_voices()
        return HealthStatus(ok=bool(voices), message=f"{len(voices)} voices")


def _multilingual(short_name: str) -> bool:
    return "Multilingual" in short_name


def _display_name(short_name: str, locale: str) -> str:
    """ "ru-RU-DmitryNeural" → "Dmitry (ru-RU)"; multilingual voices keep the mark."""
    name = short_name.removeprefix(f"{locale}-").removesuffix("Neural")
    if name.endswith("Multilingual"):
        name = name.removesuffix("Multilingual") + " · multilingual"
    return f"{name} ({locale})"
