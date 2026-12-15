"""Step 5: voice-over.

The interface prepares the text (markup removed, pronunciation dictionary applied, split into
fragments) and submits `voice.synthesize` with the fragments of one paragraph, or a single
fragment to regenerate it. The job writes one audio file per fragment into
<project>/generated/voice/ and returns the paths and durations; the interface records them in
the project (ADR 0003, ADR 0004).
"""

from __future__ import annotations

import logging
import math
import os
import time
from collections import deque
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..models.manager import ModelManager
from ..project.store import PROJECT_FILE, project_dir
from ..providers.limits import report_worker, worker_label
from ..providers.tts import TtsProvider, VoiceStyle

VOICE_DIR = "generated/voice"
KIND = "voice.synthesize"

log = logging.getLogger(__name__)


class VoiceSettings(BaseModel):
    model_config = ConfigDict(extra="ignore")

    provider: str
    voice: str = Field(min_length=1)
    speed: float = Field(1.0, ge=0.5, le=2.0)
    # Expressiveness (Chatterbox, ADR 0038); other providers ignore it.
    exaggeration: float | None = Field(None, ge=0.25, le=2.0)
    cfg_weight: float | None = Field(None, ge=0.2, le=1.0)

    def style(self) -> VoiceStyle | None:
        if self.exaggeration is None and self.cfg_weight is None:
            return None
        default = VoiceStyle()
        return VoiceStyle(
            exaggeration=default.exaggeration if self.exaggeration is None else self.exaggeration,
            cfg_weight=default.cfg_weight if self.cfg_weight is None else self.cfg_weight,
        )


class VoiceItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    text: str = Field(min_length=1, max_length=5000)
    # Another voice for this fragment: a role from [[voice:…]] markup or an emotion (ADR 0039).
    voice: VoiceSettings | None = None


class SynthesizeParams(BaseModel):
    # The interface also sends what it needs to apply the result (paragraph id, source text).
    model_config = ConfigDict(extra="ignore")

    directory: str
    language: str | None = None
    voice: VoiceSettings
    items: list[VoiceItem] = Field(min_length=1, max_length=300)


class DownloadParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    provider: str
    voice: str = Field(min_length=1)


def provider_of(providers: dict[str, TtsProvider], provider_id: str) -> TtsProvider:
    provider = providers.get(provider_id)
    if provider is None:
        raise ValueError(f"unknown voice provider: {provider_id}")
    return provider


def project_folder(directory: str) -> Path:
    folder = project_dir(Path(directory).expanduser().resolve())
    if not (folder / PROJECT_FILE).is_file():
        raise ValueError(f"not a project folder: {folder}")
    return folder


def _write(path: Path, data: bytes) -> None:
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


class SpeedMeter:
    """How fast a voice provider works, from its last fragments (ADR 0095).

    Voice-over jobs run side by side, so the speed is measured as throughput: characters and
    seconds of audio per second of wall time across all jobs. Each fragment counts the time
    since the previous fragment finished, but never more than its own request took, so a
    pause between two voice-overs does not count as work.
    """

    WINDOW = 12

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._last: dict[str, float] = {}
        self._samples: dict[str, deque[tuple[int, float, float]]] = {}

    def record(self, provider: str, chars: int, audio_s: float, started: float) -> None:
        now = self._clock()
        took = max(1e-3, now - started)
        since = now - self._last.get(provider, started)
        self._last[provider] = now
        samples = self._samples.setdefault(provider, deque(maxlen=self.WINDOW))
        samples.append((chars, audio_s, max(1e-3, min(took, since))))

    def rates(self, provider: str) -> tuple[float, float] | None:
        """(characters per second, seconds of audio per second), once something was voiced."""
        samples = self._samples.get(provider)
        if not samples:
            return None
        spent = sum(s[2] for s in samples)
        return sum(s[0] for s in samples) / spent, sum(s[1] for s in samples) / spent


SPEED = SpeedMeter()


def speed_message(index: int, total: int, provider: str, chars_left: int) -> str:
    """'fragment 3/12 · 0.6x real time · ~14 min left' (the interface translates it)."""
    head = f"fragment {index}/{total}"
    rates = SPEED.rates(provider)
    if rates is None or rates[0] <= 0:
        return head
    minutes = max(1, math.ceil(chars_left / rates[0] / 60))
    return f"{head} · {rates[1]:.1f}x real time · ~{minutes} min left"


def queued_chars(ctx: JobContext, provider: str) -> int:
    """Characters the other voice-over jobs of this provider still have to voice."""
    total = 0
    for params in ctx.others(KIND):
        narrator = (params.get("voice") or {}).get("provider")
        for item in params.get("items") or []:
            own = (item.get("voice") or {}).get("provider") if isinstance(item, dict) else None
            if (own or narrator) == provider:
                total += len(str(item.get("text", "")))
    return total


def uses_gpu(provider: TtsProvider) -> bool:
    """A local model on the GPU (Chatterbox): our idle models leave the VRAM for it."""
    return provider.info.mode == "local" and bool(provider.info.vram_mb)


FreeGpu = Callable[[], Awaitable[list[str]]]


def make_handlers(
    providers: dict[str, TtsProvider],
    models: ModelManager | None = None,
    free_gpu: FreeGpu | None = None,
) -> dict[str, Any]:
    async def synthesize(ctx: JobContext) -> dict[str, Any]:
        params = SynthesizeParams(**ctx.params)
        folder = project_folder(params.directory)
        settings_of = {item.id: item.voice or params.voice for item in params.items}
        used: dict[tuple[str, str], TtsProvider] = {}
        for settings in settings_of.values():
            used[(settings.provider, settings.voice)] = provider_of(providers, settings.provider)

        pending = [(p, v) for (_, v), p in used.items() if p.needs_download(v)]
        share = 0.3 / max(len(pending), 1)
        for index, (provider, voice) in enumerate(pending):
            await provider.download(voice, lambda f, m, i=index: ctx.progress((i + f) * share, m))
        if any(uses_gpu(p) for p in used.values()):
            # The voice server runs in its own process: free the VRAM our idle models hold,
            # and the models of other local servers (Ollama, ComfyUI, A1111).
            if models is not None:
                await models.unload_all()
            if free_gpu is not None:
                await free_gpu()
        out = folder / VOICE_DIR
        out.mkdir(parents=True, exist_ok=True)

        # Fragments already written before a restart are not synthesized again.
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        total = len(params.items)
        for index, item in enumerate(params.items):
            previous = done.get(item.id)
            if previous and (folder / previous["path"]).is_file():
                continue
            settings = settings_of[item.id]
            provider = used[(settings.provider, settings.voice)]
            chars_left = sum(len(i.text) for i in params.items[index:]) + queued_chars(
                ctx, settings.provider
            )
            message = speed_message(index + 1, total, settings.provider, chars_left)
            ctx.progress(0.3 + 0.7 * index / total, message)
            report_worker(worker_label(provider.info.name, settings.voice))
            started = time.monotonic()
            audio = await provider.synthesize(
                item.text,
                settings.voice,
                speed=settings.speed,
                language=params.language,
                style=settings.style(),
            )
            ctx.check_cancelled()
            SPEED.record(settings.provider, len(item.text), audio.duration_us / 1e6, started)
            if rates := SPEED.rates(settings.provider):
                log.info(
                    "%s: %.1f s of audio in %.1f s (%.2fx real time over the last fragments)",
                    settings.provider,
                    audio.duration_us / 1e6,
                    time.monotonic() - started,
                    rates[1],
                )
            name = f"{ctx.job_id[:12]}_{item.id}.{audio.ext}"
            _write(out / name, audio.data)
            done[item.id] = {
                "id": item.id,
                "path": f"{VOICE_DIR}/{name}",
                "duration_us": audio.duration_us,
                "format": audio.ext,
                "provider": provider.info.id,
                "voice": settings.voice,
            }
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} fragment(s)")
        return {
            "items": [done[item.id] for item in params.items],
            "provider": params.voice.provider,
            "voice": params.voice.voice,
        }

    async def download(ctx: JobContext) -> dict[str, Any]:
        params = DownloadParams(**ctx.params)
        provider = provider_of(providers, params.provider)
        if provider.needs_download(params.voice):
            await provider.download(params.voice, ctx.progress)
        return {"provider": params.provider, "voice": params.voice}

    return {KIND: synthesize, "voice.download": download}


def register_voice(
    queue: JobQueue,
    providers: dict[str, TtsProvider],
    models: ModelManager | None = None,
    free_gpu: FreeGpu | None = None,
) -> None:
    # Edge is network work; Piper runs on the CPU in a thread; Chatterbox runs in its own
    # server, which gets a limited number of requests at once (ADR 0095): all go to the CPU
    # pool.
    for kind, handler in make_handlers(providers, models, free_gpu).items():
        queue.register(kind, handler, JobPool.CPU)
