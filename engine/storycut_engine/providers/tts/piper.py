"""Piper: fast local neural TTS on the CPU (https://github.com/OHF-Voice/piper1-gpl).

Voices come from the rhasspy/piper-voices catalog on Hugging Face. A voice model (~20-110 MB)
is downloaded once into <data dir>/models/piper and then works offline. Each voice has its own
license, described in its MODEL_CARD.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import time
import wave
from collections import OrderedDict
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import TTS_LANGUAGES, Audio, Progress, TtsVoice, VoiceStyle

log = logging.getLogger(__name__)

HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"
CARD_BASE = "https://huggingface.co/rhasspy/piper-voices/blob/main"
CATALOG_TTL_S = 7 * 24 * 3600
MAX_LOADED = 2

# Used only when the catalog cannot be fetched and none is cached: one voice per language.
FALLBACK_CATALOG: dict[str, Any] = {
    key: {
        "key": key,
        "name": key.split("-")[1],
        "language": {"code": key.split("-")[0], "family": key[:2]},
        "quality": "medium",
        "files": {f"{path}/{key}.onnx": {}, f"{path}/{key}.onnx.json": {}},
    }
    for key, path in (
        ("en_US-ryan-medium", "en/en_US/ryan/medium"),
        ("ru_RU-denis-medium", "ru/ru_RU/denis/medium"),
        ("es_ES-davefx-medium", "es/es_ES/davefx/medium"),
        ("de_DE-thorsten-medium", "de/de_DE/thorsten/medium"),
    )
}

Loader = Callable[[Path], Any]
Synthesizer = Callable[[Any, str, float], bytes]


def _load_voice(model: Path) -> Any:
    from piper_tts import PiperVoice

    return PiperVoice.load(model)


def _synthesize_wav(voice: Any, text: str, speed: float) -> bytes:
    from piper_tts import SynthesisConfig

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        voice.synthesize_wav(text, wav, syn_config=SynthesisConfig(length_scale=1.0 / speed))
    return buffer.getvalue()


def _load_hint(exc: BaseException) -> str:
    message = f"Piper could not start: {type(exc).__name__}: {exc}"
    if "DLL load failed" in str(exc):
        # Seen on Windows 11 with Smart App Control on: it blocks Piper's unsigned espeak module.
        message += (
            ". Windows blocked a Piper module (Smart App Control or an antivirus);"
            " use Edge TTS or allow the module"
        )
    return message


def strip_stress(text: str) -> str:
    """Removes stress marks (the combining acute accent after a vowel)."""
    return text.replace("\u0301", "")


def wav_duration_us(data: bytes) -> int:
    with wave.open(io.BytesIO(data), "rb") as wav:
        rate = wav.getframerate()
        return wav.getnframes() * 1_000_000 // rate if rate else 0


class PiperProvider:
    info = ProviderInfo(
        id="piper",
        category="tts",
        mode="local",
        name="Piper",
        license="piper",
        needs_key=False,
        key_url="https://huggingface.co/rhasspy/piper-voices",
        vram_mb=None,  # runs on the CPU
        languages=list(TTS_LANGUAGES),
    )

    def __init__(
        self,
        http: httpx.AsyncClient,
        models_dir: Path,
        loader: Loader = _load_voice,
        synthesizer: Synthesizer = _synthesize_wav,
    ) -> None:
        self._http = http
        self._dir = models_dir
        self._loader = loader
        self._synthesizer = synthesizer
        self._catalog: dict[str, Any] | None = None
        self._loaded: OrderedDict[str, Any] = OrderedDict()
        self._load_lock = asyncio.Lock()
        self._download_locks: dict[str, asyncio.Lock] = {}

    # -- catalog ----------------------------------------------------------------------------
    @property
    def _catalog_file(self) -> Path:
        return self._dir / "voices.json"

    async def catalog(self) -> dict[str, Any]:
        if self._catalog is not None:
            return self._catalog
        cached: dict[str, Any] | None = None
        try:
            cached = json.loads(self._catalog_file.read_text("utf-8"))
            if time.time() - self._catalog_file.stat().st_mtime < CATALOG_TTL_S:
                self._catalog = cached
                return cached
        except (OSError, ValueError):
            cached = None
        try:
            response = await self._http.get(f"{HF_BASE}/voices.json", timeout=30)
            response.raise_for_status()
            fresh = response.json()
            if not isinstance(fresh, dict):
                raise ValueError("unexpected catalog shape")
            self._dir.mkdir(parents=True, exist_ok=True)
            tmp = self._catalog_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(fresh), "utf-8")
            os.replace(tmp, self._catalog_file)
            self._catalog = fresh
        except (httpx.HTTPError, ValueError, OSError) as exc:
            log.warning(
                "Piper voice catalog unavailable, using %s: %s",
                "the cached one" if cached else "a built-in list",
                exc,
            )
            self._catalog = cached or FALLBACK_CATALOG
        return self._catalog

    async def _entry(self, voice: str) -> dict[str, Any]:
        entry = (await self.catalog()).get(voice)
        if not isinstance(entry, dict):
            raise ProviderError(self.info.id, "bad_request", f"unknown voice: {voice}")
        return entry

    @staticmethod
    def _model_files(entry: dict[str, Any]) -> dict[str, dict[str, Any]]:
        files = entry.get("files") or {}
        return {
            path: (meta or {})
            for path, meta in files.items()
            if path.endswith(".onnx") or path.endswith(".onnx.json")
        }

    def _model_path(self, voice: str) -> Path:
        return self._dir / f"{voice}.onnx"

    def is_installed(self, voice: str) -> bool:
        return (
            self._model_path(voice).is_file() and Path(f"{self._model_path(voice)}.json").is_file()
        )

    async def voices(self, language: str) -> list[TtsVoice]:
        result = []
        for key, entry in (await self.catalog()).items():
            lang = entry.get("language") or {}
            if lang.get("family") != language:
                continue
            files = self._model_files(entry)
            size = sum(int(m.get("size_bytes") or 0) for m in files.values())
            model = next((p for p in files if p.endswith(".onnx")), "")
            card = model.rsplit("/", 1)[0] + "/MODEL_CARD" if model else None
            result.append(
                TtsVoice(
                    id=key,
                    provider=self.info.id,
                    name=f"{str(entry.get('name', key)).replace('_', ' ').title()}"
                    f" ({str(lang.get('code', '')).replace('_', '-')}, {entry.get('quality', '')})",
                    language=language,
                    locale=str(lang.get("code", "")).replace("_", "-"),
                    quality=entry.get("quality"),
                    installed=self.is_installed(key),
                    size_mb=round(size / 1_000_000, 1) if size else None,
                    license_url=f"{CARD_BASE}/{card}" if card else None,
                )
            )
        result.sort(key=lambda v: (not v.installed, v.locale, v.name))
        return result

    # -- download ---------------------------------------------------------------------------
    def needs_download(self, voice: str) -> bool:
        return not self.is_installed(voice)

    async def download(self, voice: str, progress: Progress) -> None:
        lock = self._download_locks.setdefault(voice, asyncio.Lock())
        async with lock:
            if self.is_installed(voice):
                return
            entry = await self._entry(voice)
            files = self._model_files(entry)
            total = sum(int(m.get("size_bytes") or 0) for m in files.values()) or 1
            done = 0
            self._dir.mkdir(parents=True, exist_ok=True)
            # The .json goes last: a model counts as installed only when both files exist.
            for path in sorted(files, key=lambda p: p.endswith(".json")):
                meta = files[path]
                target = self._dir / (
                    f"{voice}.onnx.json" if path.endswith(".json") else f"{voice}.onnx"
                )
                done = await self._fetch(path, meta, target, done, total, progress)
            log.info("Piper voice %s downloaded", voice)

    async def _fetch(
        self,
        path: str,
        meta: dict[str, Any],
        target: Path,
        done: int,
        total: int,
        progress: Progress,
    ) -> int:
        tmp = target.with_name(target.name + ".part")
        digest = hashlib.md5(usedforsecurity=False)
        try:
            async with self._http.stream("GET", f"{HF_BASE}/{path}", timeout=60) as response:
                if response.status_code >= 400:
                    raise ProviderError(
                        self.info.id,
                        classify_status(response.status_code),
                        f"HTTP {response.status_code} for {path}",
                    )
                with open(tmp, "wb") as fh:
                    async for chunk in response.aiter_bytes(1 << 16):
                        fh.write(chunk)
                        digest.update(chunk)
                        done += len(chunk)
                        progress(
                            min(done / total, 1.0), f"downloading voice: {done // 1_000_000} MB"
                        )
        except httpx.HTTPError as exc:
            tmp.unlink(missing_ok=True)
            raise ProviderError(
                self.info.id, "unavailable", f"{type(exc).__name__}: {exc}"
            ) from exc
        expected = meta.get("md5_digest")
        if expected and digest.hexdigest() != expected:
            tmp.unlink(missing_ok=True)
            raise ProviderError(self.info.id, "bad_response", f"checksum mismatch for {path}")
        os.replace(tmp, target)
        return done

    # -- synthesis --------------------------------------------------------------------------
    async def _voice(self, voice: str) -> Any:
        async with self._load_lock:
            if voice in self._loaded:
                self._loaded.move_to_end(voice)
                return self._loaded[voice]
            if not self.is_installed(voice):
                raise ProviderError(self.info.id, "bad_request", f"voice {voice} is not downloaded")
            try:
                model = await asyncio.to_thread(self._loader, self._model_path(voice))
            except (ImportError, OSError) as exc:
                raise ProviderError(self.info.id, "unavailable", _load_hint(exc)) from exc
            self._loaded[voice] = model
            while len(self._loaded) > MAX_LOADED:
                self._loaded.popitem(last=False)
            return model

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        speed: float = 1.0,
        language: str | None = None,
        style: VoiceStyle | None = None,
    ) -> Audio:
        model = await self._voice(voice)
        # Stress marks (U+0301, ADR 0040) are not read by Piper's espeak phonemizer: dropped.
        text = strip_stress(text)
        try:
            data = await asyncio.to_thread(self._synthesizer, model, text, speed)
        except (ImportError, OSError) as exc:
            raise ProviderError(self.info.id, "unavailable", _load_hint(exc)) from exc
        except Exception as exc:
            raise ProviderError(
                self.info.id, "bad_response", f"{type(exc).__name__}: {exc}"
            ) from exc
        duration = wav_duration_us(data)
        if duration <= 0:
            raise ProviderError(self.info.id, "bad_response", "empty audio")
        return Audio(data, "wav", duration)

    async def health(self) -> HealthStatus:
        catalog = await self.catalog()
        installed = sorted(k for k in catalog if self.is_installed(k))
        return HealthStatus(
            ok=True,
            message=f"{len(installed)} voice(s) downloaded",
            models=installed,
        )
