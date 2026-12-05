"""Shared engine state handed to every request."""

from __future__ import annotations

from dataclasses import dataclass, field

import httpx

from ..config import Settings
from ..events import EventBus
from ..jobs import JobQueue, JobStore
from ..jobs.builtin import register_builtin
from ..models import ModelManager
from ..pipeline.align import register_align
from ..pipeline.voice import register_voice
from ..pipeline.writing import register_writing
from ..project import ProjectStore
from ..providers.llm import LlmChain, build_llm_providers
from ..providers.secrets import SecretStore, open_secret_store
from ..providers.settings import ProviderSettings, SettingsStore
from ..providers.stt import SttChain, build_stt_chain
from ..providers.tts import TtsProvider, build_tts_providers
from ..system import detect_gpus, vram_budget_mb


@dataclass
class EngineContext:
    settings: Settings
    bus: EventBus
    jobs: JobQueue
    projects: ProjectStore
    models: ModelManager
    http: httpx.AsyncClient
    secrets: SecretStore
    settings_store: SettingsStore
    llm: LlmChain = field(init=False)
    tts: dict[str, TtsProvider] = field(init=False)
    stt: SttChain = field(init=False)
    _provider_settings: ProviderSettings | None = None

    def __post_init__(self) -> None:
        self.llm = LlmChain(build_llm_providers(self.http), self.provider_settings, self.secrets)
        self.tts = build_tts_providers(self.http, self.settings.data_dir / "models")
        self.stt = build_stt_chain(
            self.models, self.settings.data_dir / "models", self.http, self.secrets
        )

    def provider_settings(self) -> ProviderSettings:
        if self._provider_settings is None:
            self._provider_settings = self.settings_store.load()
        return self._provider_settings.normalized(list(self.llm.providers))

    def save_provider_settings(self, value: ProviderSettings) -> None:
        normalized = value.normalized(list(self.llm.providers))
        self.settings_store.save(normalized)
        self._provider_settings = normalized

    @classmethod
    def build(
        cls,
        settings: Settings,
        *,
        secrets: SecretStore | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> EngineContext:
        settings.ensure_dirs()
        bus = EventBus()
        queue = JobQueue(JobStore(settings.data_dir / "jobs.db"), bus, settings.cpu_workers)
        register_builtin(queue)
        ctx = cls(
            settings=settings,
            bus=bus,
            jobs=queue,
            projects=ProjectStore(settings.data_dir),
            models=ModelManager(vram_budget_mb(detect_gpus())),
            http=httpx.AsyncClient(transport=transport, follow_redirects=True),
            secrets=secrets or open_secret_store(),
            settings_store=SettingsStore(settings.data_dir / "providers.json"),
        )
        register_writing(queue, ctx.llm)
        register_voice(queue, ctx.tts)
        register_align(queue, ctx.stt)
        return ctx
