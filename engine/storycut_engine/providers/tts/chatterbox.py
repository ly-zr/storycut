"""Chatterbox Multilingual: expressive local voices and voice cloning (ADR 0038).

Chatterbox (Resemble AI, MIT) runs in its own server, like ACE-Step and Ollama: the user installs
Chatterbox-TTS-Server (https://github.com/devnen/Chatterbox-TTS-Server, MIT; start.bat on
Windows) and selects the multilingual model in it. The server listens at http://127.0.0.1:8004;
StoryCut sends text to `POST /tts` and gets WAV back. Voices are the server's predefined voices
(`voices/`) and the user's samples for cloning (`reference_audio/`, uploaded through
`POST /upload_reference`).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import time
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import TTS_LANGUAGES, Audio, Progress, TtsVoice, VoiceStyle
from .piper import wav_duration_us

log = logging.getLogger(__name__)

DEFAULT_URL = "http://127.0.0.1:8004"
PROVIDER_ID = "chatterbox"
# Voice ids: "p:<file>" for a predefined voice, "c:<file>" for a cloned one.
PREDEFINED = "p:"
CLONED = "c:"
# The server splits longer text at sentence ends into chunks of about this many characters.
# Every chunk is a separate generation with its own start-up cost, so the default keeps a
# whole fragment (up to 400 characters, MAX_FRAGMENT_CHARS in app/src/lib/voice.ts) in one
# chunk; the user can change it in the AI providers screen (ADR 0095).
CHUNK_CHARS = 400
MIN_CHUNK_CHARS = 150
MAX_CHUNK_CHARS = 600
# Voice-over jobs run in parallel, but the server gets this many requests at once: several
# generations on a 6 GB GPU fight for memory and are slower together than one by one.
DEFAULT_PARALLEL = 1
MAX_PARALLEL = 2
SYNTH_TIMEOUT_S = 15 * 60
INFO_TTL_S = 60.0
MAX_SAMPLE_BYTES = 25 * 1024 * 1024
SAMPLE_EXTENSIONS = (".wav", ".mp3")
LOCALES = {"en": "en-US", "ru": "ru-RU", "es": "es-ES", "de": "de-DE"}
INSTALL_HINT = (
    "start Chatterbox-TTS-Server (start.bat in its folder) and choose the multilingual model"
)

# The user's options for the provider: {"base_url": …} or None when it is disabled.
Options = Callable[[], dict[str, str] | None]


def voice_id(kind: str, filename: str) -> str:
    return f"{kind}{filename}"


def parse_voice(voice: str) -> tuple[str, str]:
    """("predefined" | "clone", file name) of a voice id."""
    if voice.startswith(CLONED):
        return "clone", voice[len(CLONED) :]
    if voice.startswith(PREDEFINED):
        return "predefined", voice[len(PREDEFINED) :]
    raise ProviderError(PROVIDER_ID, "bad_request", f"unknown Chatterbox voice: {voice}")


def display_name(filename: str) -> str:
    """ "anna_reading-2.wav" → "Anna Reading 2"."""
    stem = filename.rsplit(".", 1)[0]
    return " ".join(w.capitalize() for w in re.split(r"[_\-\s]+", stem) if w) or filename


def safe_sample_name(name: str) -> str:
    """A file name the server keeps as is: letters, digits, "_" and "-", then the extension."""
    stem, dot, ext = name.rpartition(".")
    if not dot or f".{ext.lower()}" not in SAMPLE_EXTENSIONS:
        raise ProviderError(PROVIDER_ID, "bad_request", "the sample must be a .wav or .mp3 file")
    clean = re.sub(r"[^\w\-]+", "_", stem, flags=re.UNICODE).strip("_")[:60] or "voice"
    return f"{clean}.{ext.lower()}"


def chunk_chars(options: dict[str, str] | None) -> int:
    """The chunk size from the user's options, kept within the range the server handles well."""
    try:
        value = int((options or {}).get("chunk_chars") or 0)
    except ValueError:
        value = 0
    return min(MAX_CHUNK_CHARS, max(MIN_CHUNK_CHARS, value)) if value else CHUNK_CHARS


def parallel_requests(options: dict[str, str] | None) -> int:
    try:
        value = int((options or {}).get("parallel") or DEFAULT_PARALLEL)
    except ValueError:
        value = DEFAULT_PARALLEL
    return min(MAX_PARALLEL, max(1, value))


class Gate:
    """Lets at most `limit` requests through at once; the limit may change between calls."""

    def __init__(self) -> None:
        self._busy = 0
        self._cond = asyncio.Condition()

    @contextlib.asynccontextmanager
    async def slot(self, limit: int) -> AsyncIterator[None]:
        async with self._cond:
            await self._cond.wait_for(lambda: self._busy < limit)
            self._busy += 1
        try:
            yield
        finally:
            async with self._cond:
                self._busy -= 1
                self._cond.notify_all()


def on_cpu(device: str) -> bool:
    return device.strip().lower().startswith("cpu")


def _style_values(style: VoiceStyle | None) -> dict[str, float]:
    s = style or VoiceStyle()
    return {
        "exaggeration": round(min(2.0, max(0.25, s.exaggeration)), 3),
        "cfg_weight": round(min(1.0, max(0.2, s.cfg_weight)), 3),
    }


class ChatterboxProvider:
    info = ProviderInfo(
        id=PROVIDER_ID,
        category="tts",
        mode="local",
        name="Chatterbox Multilingual",
        license="Chatterbox",
        needs_key=False,
        key_url="https://github.com/devnen/Chatterbox-TTS-Server",
        vram_mb=4096,
        languages=list(TTS_LANGUAGES),
    )

    def __init__(self, http: httpx.AsyncClient, options: Options) -> None:
        self.http = http
        self._options = options
        self._info: tuple[float, str, dict[str, Any]] | None = None
        self._gate = Gate()

    def _base(self, options: dict[str, str] | None = None) -> str:
        opts = options if options is not None else (self._options() or {})
        return (opts.get("base_url") or DEFAULT_URL).rstrip("/")

    def _unreachable(self, base: str, exc: Exception) -> ProviderError:
        return ProviderError(
            PROVIDER_ID, "unavailable", f"no Chatterbox server at {base} ({exc}); {INSTALL_HINT}"
        )

    async def _get(self, base: str, path: str) -> Any:
        try:
            response = await self.http.get(f"{base}{path}", timeout=15)
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code != 200:
            raise ProviderError(
                PROVIDER_ID, classify_status(response.status_code), f"{path}: {response.text[:300]}"
            )
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderError(PROVIDER_ID, "bad_response", f"{path}: not JSON") from exc

    async def model_info(self, base: str, *, fresh: bool = False) -> dict[str, Any]:
        cached = self._info
        if not fresh and cached and cached[1] == base and time.monotonic() - cached[0] < INFO_TTL_S:
            return cached[2]
        data = await self._get(base, "/api/model-info")
        info = data if isinstance(data, dict) else {}
        self._info = (time.monotonic(), base, info)
        return info

    async def voices(self, language: str) -> list[TtsVoice]:
        """Cloned voices first, then the predefined ones; none while the provider is off."""
        if self._options() is None:
            return []
        base = self._base()
        predefined = await self._get(base, "/get_predefined_voices")
        references = await self._get(base, "/get_reference_files")
        # The multilingual model speaks every project language in any of these voices.
        locale = LOCALES.get(language, language)
        result = [
            TtsVoice(
                id=voice_id(CLONED, name),
                provider=PROVIDER_ID,
                name=display_name(name),
                language=language,
                locale=locale,
                cloned=True,
            )
            for name in references or []
            if isinstance(name, str) and name
        ]
        for item in predefined or []:
            if not isinstance(item, dict) or not item.get("filename"):
                continue
            filename = str(item["filename"])
            result.append(
                TtsVoice(
                    id=voice_id(PREDEFINED, filename),
                    provider=PROVIDER_ID,
                    name=str(item.get("display_name") or display_name(filename)),
                    language=language,
                    locale=locale,
                )
            )
        return result

    def needs_download(self, voice: str) -> bool:
        return False

    async def download(self, voice: str, progress: Progress) -> None:
        return None

    async def _check_language(self, base: str, language: str | None) -> None:
        if not language or language == "en":
            return
        info = await self.model_info(base)
        if info and not info.get("supports_multilingual", False):
            raise ProviderError(
                PROVIDER_ID,
                "bad_request",
                f"the server has the {info.get('type') or 'English'} model loaded, which speaks"
                " only English: choose “Multilingual” in the Chatterbox server"
                " (model.repo_id: chatterbox-multilingual)",
            )

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        speed: float = 1.0,
        language: str | None = None,
        style: VoiceStyle | None = None,
    ) -> Audio:
        mode, filename = parse_voice(voice)
        options = self._options() or {}
        base = self._base(options)
        await self._check_language(base, language)
        body: dict[str, Any] = {
            "text": text,
            "voice_mode": mode,
            "output_format": "wav",
            "split_text": True,
            "chunk_size": chunk_chars(options),
            "speed_factor": round(speed, 3),
            "language": language or "en",
            **_style_values(style),
        }
        body["reference_audio_filename" if mode == "clone" else "predefined_voice_id"] = filename
        try:
            async with self._gate.slot(parallel_requests(options)):
                response = await self.http.post(f"{base}/tts", json=body, timeout=SYNTH_TIMEOUT_S)
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code == 503:
            message = f"the Chatterbox model is not loaded yet; {INSTALL_HINT}"
            raise ProviderError(PROVIDER_ID, "unavailable", message)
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

    async def upload_sample(self, name: str, data: bytes) -> TtsVoice:
        """Sends a voice sample (10-30 s of clear speech) for cloning; returns the new voice."""
        if not data or len(data) > MAX_SAMPLE_BYTES:
            raise ProviderError(PROVIDER_ID, "bad_request", "the sample must be up to 25 MB")
        filename = safe_sample_name(name)
        base = self._base()
        try:
            response = await self.http.post(
                f"{base}/upload_reference",
                files=[("files", (filename, data, "application/octet-stream"))],
                timeout=120,
            )
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        body: dict[str, Any] = {}
        try:
            parsed = response.json()
            body = parsed if isinstance(parsed, dict) else {}
        except ValueError:
            pass
        errors = [e for e in body.get("errors") or [] if isinstance(e, dict)]
        uploaded = filename in (body.get("uploaded_files") or [])
        if response.status_code != 200 or (errors and not uploaded):
            detail = "; ".join(str(e.get("error")) for e in errors) or response.text[:300]
            # The server skips a name it already has: that sample is still usable.
            if filename not in (body.get("all_reference_files") or []):
                raise ProviderError(PROVIDER_ID, "bad_request", f"sample refused: {detail}")
        log.info("Chatterbox voice sample uploaded: %s", filename)
        return TtsVoice(
            id=voice_id(CLONED, filename),
            provider=PROVIDER_ID,
            name=display_name(filename),
            language="en",
            locale="en-US",
            cloned=True,
        )

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        base = self._base(options)
        info = await self.model_info(base, fresh=True)
        if not info.get("loaded", False):
            return HealthStatus(ok=False, message=f"the model is not loaded yet; {INSTALL_HINT}")
        kind = str(info.get("type") or "")
        device = str(info.get("device") or "")
        if not info.get("supports_multilingual", False):
            return HealthStatus(
                ok=False,
                message=f"the {kind or 'English'} model is loaded: choose Multilingual in the"
                " Chatterbox server to speak Russian, Spanish and German",
            )
        message = " · ".join(p for p in (kind, device) if p)
        if on_cpu(device):
            log.warning(
                "Chatterbox runs on the CPU (device %s): voice-over is 10-30x slower", device
            )
            return HealthStatus(ok=True, message=message, warning="cpu")
        return HealthStatus(ok=True, message=message)
