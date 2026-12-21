"""faster-whisper: local speech recognition with word timestamps (CTranslate2 Whisper).

On an NVIDIA GPU it runs large-v3-turbo in int8_float16 (~1.8 GB VRAM); without CUDA, or when
the CUDA libraries (cuBLAS 12, cuDNN 9) cannot be loaded, it falls back to `small` on the CPU.
Models are downloaded from Hugging Face on first use into <data dir>/models/whisper.
The model is loaded through the ModelManager, so it shares the VRAM budget with other models.
"""

from __future__ import annotations

import asyncio
import importlib.util
import logging
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ...models import ModelManager, ModelSpec
from ..base import ProviderError, ProviderInfo
from .base import Progress, RecognizedWord

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class WhisperVariant:
    device: str  # "cuda" | "cpu"
    model: str
    compute_type: str
    vram_mb: int


VARIANTS = {
    "cuda": WhisperVariant("cuda", "large-v3-turbo", "int8_float16", 1800),
    "cpu": WhisperVariant("cpu", "small", "int8", 0),
}

Loader = Callable[[WhisperVariant, Path], Any]
Transcriber = Callable[[Any, Path, str, str | None], list[RecognizedWord]]
DeviceProbe = Callable[[], str]

# Errors that mean "CUDA is not usable here" rather than "this audio is broken".
_CUDA_HINTS = ("cublas", "cudnn", "cuda", "cudart", ".dll", "libcu")


def _probe_device() -> str:
    try:
        import ctranslate2  # type: ignore[import-not-found]

        return "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
    except Exception as exc:  # broken install: let transcription report it
        log.warning("CUDA probe for faster-whisper failed: %s", exc)
        return "cpu"


def _load(variant: WhisperVariant, root: Path) -> Any:
    from faster_whisper import WhisperModel  # type: ignore[import-not-found]

    model_name = os.environ.get(f"STORYCUT_WHISPER_MODEL_{variant.device.upper()}", variant.model)
    root.mkdir(parents=True, exist_ok=True)
    return WhisperModel(
        model_name,
        device=variant.device,
        compute_type=variant.compute_type,
        download_root=str(root),
    )


def _decode_audio(path: Path) -> Any:
    """Decode to 16 kHz mono float32 ourselves.

    faster-whisper's own decoder passes ``metadata_errors`` to ``av.open``, which PyAV 19
    removed, so handing it a file path fails with a TypeError.
    """
    import av  # type: ignore[import-not-found]
    import numpy as np

    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    chunks: list[Any] = []
    with av.open(str(path), mode="r") as container:
        stream = container.streams.audio[0]
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def _transcribe(model: Any, path: Path, language: str, prompt: str | None) -> list[RecognizedWord]:
    segments, _info = model.transcribe(
        _decode_audio(path),
        language=language,
        word_timestamps=True,
        initial_prompt=prompt,
        condition_on_previous_text=False,
        beam_size=5,
    )
    words: list[RecognizedWord] = []
    for segment in segments:  # a generator: decoding happens while iterating
        for word in segment.words or []:
            text = word.word.strip()
            if text:
                words.append(
                    RecognizedWord(
                        text, round(word.start * 1e6), round(word.end * 1e6), word.probability
                    )
                )
    return words


def _try_import() -> tuple[bool, str | None]:
    if importlib.util.find_spec("faster_whisper") is None:
        return False, None
    try:
        import faster_whisper  # type: ignore[import-not-found]  # noqa: F401
    except (ImportError, OSError) as exc:
        message = f"faster-whisper could not start: {type(exc).__name__}: {str(exc).rstrip('.')}"
        if "4551" in str(exc) or "DLL load failed" in str(exc):
            # Seen on Windows 11 with Smart App Control on: it blocks CTranslate2 and PyAV DLLs.
            message += (
                ". Windows blocked a faster-whisper module (Smart App Control or an antivirus);"
                " word timings use Groq Whisper when a Groq key is set"
            )
        log.warning(message)
        return False, message
    return True, None


def _is_cuda_failure(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(hint in text for hint in _CUDA_HINTS)


class FasterWhisperProvider:
    info = ProviderInfo(
        id="faster-whisper",
        category="stt",
        mode="local",
        name="faster-whisper",
        license="faster-whisper / Whisper",
        needs_key=False,
        vram_mb=VARIANTS["cuda"].vram_mb,
        languages=["en", "ru", "es", "de"],
        default_model=VARIANTS["cuda"].model,
    )

    def __init__(
        self,
        models: ModelManager,
        models_dir: Path,
        *,
        loader: Loader = _load,
        transcriber: Transcriber = _transcribe,
        probe: DeviceProbe = _probe_device,
        installed: bool | None = None,
    ) -> None:
        self.models = models
        self.root = models_dir / "whisper"
        self._transcriber = transcriber
        self._probe = probe
        self._device: str | None = None
        self._installed = installed
        self._import_error: str | None = None
        # Why the GPU is not used, for diagnostics and the job message.
        self.cuda_error: str | None = None
        for variant in VARIANTS.values():
            models.register(
                ModelSpec(
                    id=f"whisper-{variant.device}",
                    vram_mb=variant.vram_mb,
                    loader=lambda v=variant: loader(v, self.root),
                    device=variant.device,
                )
            )

    def unavailable_reason(self) -> str | None:
        if self._installed is None:
            self._installed, self._import_error = _try_import()
        if self._installed:
            return None
        return self._import_error or "faster-whisper is not installed in the engine"

    def device(self) -> str:
        if self._device is None:
            self._device = self._probe()
            log.info("faster-whisper device: %s", self._device)
        return self._device

    async def transcribe(
        self, path: Path, language: str, *, prompt: str | None, progress: Progress
    ) -> list[RecognizedWord]:
        reason = self.unavailable_reason()
        if reason:
            raise ProviderError(self.info.id, "unavailable", reason)
        device = self.device()
        try:
            return await self._run(device, path, language, prompt, progress)
        except ProviderError:
            raise
        except Exception as exc:
            if device != "cuda" or not _is_cuda_failure(exc):
                raise ProviderError(
                    self.info.id, "bad_response", f"{type(exc).__name__}: {exc}"
                ) from exc
            # Typical on Windows without the CUDA 12 libraries: keep working on the CPU.
            self.cuda_error = f"{type(exc).__name__}: {exc}"
            log.warning("faster-whisper cannot use CUDA, falling back to CPU: %s", exc)
            self._device = "cpu"
            return await self._run("cpu", path, language, prompt, progress)

    async def _run(
        self, device: str, path: Path, language: str, prompt: str | None, progress: Progress
    ) -> list[RecognizedWord]:
        variant = VARIANTS[device]
        progress(0.0, f"whisper {variant.model} ({device})")
        async with self.models.use(f"whisper-{device}") as model:
            return await asyncio.to_thread(self._transcriber, model, path, language, prompt)
