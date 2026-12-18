"""Shared engine state handed to every request."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from ..comfy_addons import register_comfy_addons
from ..config import Settings
from ..events import EventBus
from ..jobs import JobQueue, JobStore
from ..jobs.builtin import register_builtin
from ..models import ModelManager
from ..models.gpu_servers import free_gpu_servers
from ..pipeline.align import register_align
from ..pipeline.animate import register_animate
from ..pipeline.borders import register_borders
from ..pipeline.cinemagraph import register_cinemagraph
from ..pipeline.facts import register_facts
from ..pipeline.images import register_images
from ..pipeline.library import register_library
from ..pipeline.media import register_media
from ..pipeline.music import register_music
from ..pipeline.overlays import register_overlays
from ..pipeline.parallax import register_parallax
from ..pipeline.publish import register_publish
from ..pipeline.restore import register_restore
from ..pipeline.sfx import register_sfx
from ..pipeline.shorts import register_shorts
from ..pipeline.storyboard import register_storyboard
from ..pipeline.stress import register_stress
from ..pipeline.translate import register_translate
from ..pipeline.voice import register_voice
from ..pipeline.voice_import import register_voice_import
from ..pipeline.writing import register_writing
from ..project import ProjectStore
from ..providers.base import ProviderInfo
from ..providers.colorize import build_colorizers
from ..providers.depth import build_depth
from ..providers.image import ImageGenerators, build_image_providers, secret_name
from ..providers.llm import LlmChain, build_llm_providers
from ..providers.llm.openai_compat import custom as custom_llm
from ..providers.local_servers import LocalServer, build_local_servers
from ..providers.media import MediaSources, build_media_providers
from ..providers.music import MusicGenerators, build_music_providers
from ..providers.ranking import Rankers, build_rankers
from ..providers.secrets import SecretStore, open_secret_store
from ..providers.settings import CUSTOM_PREFIX, ProviderSettings, SettingsStore
from ..providers.stt import SttChain, build_stt_chain
from ..providers.tts import TtsProvider, build_tts_providers
from ..providers.tts.genders import VoiceGenders
from ..providers.upscale import build_upscalers
from ..providers.video import VideoGenerators, build_video_providers
from ..render.exact import register_exact
from ..render.export import register_render
from ..render.preview_media import register_preview_media, register_trim
from ..sfxpack import SfxPack, register_sfxpack
from ..system import detect_gpus, vram_budget_mb

log = logging.getLogger(__name__)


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
    media: MediaSources = field(init=False)
    music: MusicGenerators = field(init=False)
    images: ImageGenerators = field(init=False)
    rankers: Rankers = field(init=False)
    videos: VideoGenerators = field(init=False)
    local_servers: dict[str, LocalServer] = field(init=False)
    sfxpack: SfxPack = field(init=False)
    _provider_settings: ProviderSettings | None = None

    def __post_init__(self) -> None:
        self.llm = LlmChain(build_llm_providers(self.http), self.provider_settings, self.secrets)
        self.media = MediaSources(
            build_media_providers(self.http), self.provider_settings, self.secrets
        )
        self.music = MusicGenerators(build_music_providers(self.http), self.provider_settings)
        self.local_servers = build_local_servers(self.http, self.settings.data_dir / "logs")
        self.sfxpack = SfxPack(self.settings.data_dir / "sfx-pack")
        self.voice_genders = VoiceGenders(self.settings.data_dir / "voice_genders.json")

        def keys(info: ProviderInfo) -> str | None:
            return self.secrets.get(secret_name(info))

        self.images = ImageGenerators(
            build_image_providers(self.http), self.provider_settings, keys
        )
        self.videos = VideoGenerators(
            build_video_providers(self.http), self.provider_settings, keys
        )
        self.rankers = Rankers(
            build_rankers(self.http, self.settings.data_dir / "cache"), self.provider_settings
        )
        self.tts = build_tts_providers(
            self.http,
            self.settings.data_dir / "models",
            self.provider_settings,
            lambda: self.secrets.get("gemini.api_key"),
            self._google_tts_key,
        )
        self.stt = build_stt_chain(
            self.models, self.settings.data_dir / "models", self.http, self.secrets
        )
        self.provider_settings()  # loads the user's own text services into the chain

    def _sync_custom_llm(self, settings: ProviderSettings) -> None:
        """Puts the user's own text services (ADR 0082) into the text chain's providers."""
        wanted = {c.id: c for c in settings.custom_llm}
        for pid in [p for p in self.llm.providers if p.startswith(CUSTOM_PREFIX)]:
            if pid not in wanted:
                del self.llm.providers[pid]
                self.secrets.set(f"{pid}.api_key", None)
        for pid, service in wanted.items():
            self.llm.providers[pid] = custom_llm(self.http, service)

    def provider_settings(self) -> ProviderSettings:
        if self._provider_settings is None:
            self._provider_settings = self.settings_store.load()
            self._sync_custom_llm(self._provider_settings)
        return self._provider_settings.normalized(
            list(self.llm.providers),
            list(self.media.providers),
            list(self.music.providers),
            self.tts_servers(),
            list(self.images.providers),
            list(self.rankers.providers),
            list(self.videos.providers),
        )

    def _google_tts_key(self) -> str | None:
        """The Google Cloud TTS key while the provider is enabled in the AI providers screen."""
        entry = next((e for e in self.provider_settings().tts if e.id == "google_tts"), None)
        return self.secrets.get("google_tts.api_key") if entry and entry.enabled else None

    def tts_servers(self) -> list[str]:
        """Voice providers with settings in the AI providers screen: local servers and voices
        with a key of their own (Google Cloud TTS)."""
        tts: dict[str, TtsProvider] = getattr(self, "tts", {})
        return [
            pid
            for pid, p in tts.items()
            if (p.info.mode == "local" and p.info.vram_mb)
            or (p.info.needs_key and not p.info.key_name)
        ]

    def save_provider_settings(self, value: ProviderSettings) -> None:
        self._sync_custom_llm(value)
        normalized = value.normalized(
            list(self.llm.providers),
            list(self.media.providers),
            list(self.music.providers),
            self.tts_servers(),
            list(self.images.providers),
            list(self.rankers.providers),
            list(self.videos.providers),
        )
        self.settings_store.save(normalized)
        self._provider_settings = normalized

    async def sync_local_servers(self) -> None:
        """Starts or stops the local servers StoryCut runs itself (ACE-Step, Kokoro, ComfyUI…)."""
        settings = self.provider_settings()
        entries = {e.id: e for e in [*settings.music, *settings.tts, *settings.image]}
        for pid, server in self.local_servers.items():
            entry = entries.get(pid)
            try:
                if entry is None:
                    server.stop()
                else:
                    await server.sync(entry.enabled, entry.server_dir, entry.base_url)
            except Exception:  # one broken server must not stop the others
                log.exception("Could not start or stop %s", pid)

    def comfyui_folder(self) -> Path | None:
        """The ComfyUI install the provider uses: its set folder or one found on the disks."""
        entry = next((e for e in self.provider_settings().image if e.id == "comfyui"), None)
        server = self.local_servers.get("comfyui")
        if entry is not None and entry.server_dir.strip():
            folder = Path(entry.server_dir.strip().strip('"'))
            script = server.resolve(entry.server_dir) if server else None
            return script.parent if script else folder
        script = server.resolve("") if server else None
        return script.parent if script else None

    async def restart_comfyui(self) -> None:
        """Restarts ComfyUI if StoryCut runs it (it reads custom nodes only at start)."""
        server = self.local_servers.get("comfyui")
        if server is not None and server.running:
            server.stop()
            await self.sync_local_servers()

    def stop_local_servers(self) -> None:
        for server in self.local_servers.values():
            server.stop()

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
        register_facts(queue, ctx.llm, ctx.http)
        register_translate(queue, ctx.llm)
        register_publish(queue, ctx.llm)
        register_shorts(queue, ctx.llm)
        register_voice(
            queue,
            ctx.tts,
            ctx.models,
            lambda: free_gpu_servers(ctx.http, ctx.provider_settings()),
        )
        register_align(queue, ctx.stt)
        register_voice_import(queue, ctx.stt, settings.ffmpeg_dir)
        register_storyboard(queue, ctx.llm)
        register_overlays(queue, ctx.llm)
        register_media(
            queue, ctx.media, settings.data_dir / "cache" / "media_search", ctx.http, ctx.rankers
        )
        register_music(
            queue,
            ctx.llm,
            ctx.media,
            settings.data_dir / "cache" / "media_search",
            ctx.http,
            settings.ffmpeg_dir,
            ctx.music,
            ctx.models,
        )
        register_sfx(
            queue,
            ctx.llm,
            ctx.media,
            settings.data_dir / "cache" / "media_search",
            ctx.http,
            settings.ffmpeg_dir,
            ctx.sfxpack,
        )
        register_sfxpack(queue, ctx.sfxpack, ctx.http)
        register_comfy_addons(queue, ctx.http, ctx.comfyui_folder, ctx.restart_comfyui)
        register_images(queue, ctx.images, ctx.http, ctx.models)
        cache = settings.data_dir / "cache"
        register_parallax(queue, build_depth(ctx.http, cache))
        register_cinemagraph(queue)
        register_animate(queue, ctx.videos, ctx.http, ctx.models)
        register_restore(queue, build_upscalers(ctx.http, cache), build_colorizers(ctx.http, cache))
        register_library(queue)
        register_borders(queue, ctx.http)
        register_stress(queue, ctx.http, settings.data_dir / "cache" / "stress")
        register_render(queue, settings.ffmpeg_dir)
        register_exact(queue, settings.ffmpeg_dir)
        register_preview_media(queue, settings.ffmpeg_dir)
        register_trim(queue, settings.ffmpeg_dir)
        return ctx
