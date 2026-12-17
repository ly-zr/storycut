"""Provider settings (chain order, models, endpoints) kept in <data dir>/providers.json.

Keys are not here: they live in the system secret storage (see secrets.py).
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

log = logging.getLogger(__name__)

DEFAULT_LLM_CHAIN = (
    "gemini",
    "groq",
    "mistral",
    "cerebras",
    "nvidia",
    "workers_ai",
    "openrouter",
    "ollama",
    "anthropic",
)
# Off until the user turns them on: a separate install (Ollama) or a paid key (Claude, ADR 0081).
OFF_BY_DEFAULT_LLM = ("ollama", "anthropic")
# Search order of media sources: archives first (docs/pipeline.md, step 7). Music sources
# and sound sources (Freesound) are in the same list; each source is asked only for the kinds
# of media it has.
DEFAULT_MEDIA_CHAIN = (
    "wikimedia",
    "met",
    "cleveland",
    "smithsonian",
    "europeana",
    "pexels",
    "pixabay",
    "nasa",
    "internet_archive",
    "incompetech",
    "freesound",
)
# Music generators are local servers installed separately (ADR 0035), so they start disabled.
DEFAULT_MUSIC_CHAIN = ("ace_step",)
# Voices with settings: local servers (Chatterbox ADR 0038, Kokoro ADR 0075) and Google Cloud
# TTS with the user's key (ADR 0094); Edge TTS and Piper need none.
DEFAULT_TTS_CHAIN = ("chatterbox", "kokoro", "google_tts")
# Image generators (ADR 0042, 0071): all disabled at first; cloud ones send the prompt away.
DEFAULT_IMAGE_CHAIN = ("comfyui", "a1111", "pollinations", "cloudflare", "kie_image")
# Video generators (image-to-video in ComfyUI, ADR 0061): a separate install, disabled at first.
DEFAULT_VIDEO_CHAIN = ("comfyui_video", "kie_video")
# Rankers of found pictures (CLIP on the CPU, ADR 0050): on by default.
DEFAULT_RANKING_CHAIN = ("clip",)


class ChainEntry(BaseModel):
    id: str
    enabled: bool = True
    model: str = ""  # empty: the provider's default
    base_url: str = ""  # for local servers (Ollama)
    server_dir: str = ""  # folder of a local server StoryCut starts itself (ACE-Step)
    # Chatterbox (ADR 0095): text chunk size of one generation (0: the default) and how many
    # requests the server gets at once (2 is experimental: may run out of VRAM on 6 GB).
    chunk_chars: int = Field(0, ge=0, le=1000)
    parallel: int = Field(1, ge=1, le=2)


CUSTOM_PREFIX = "custom_"


class CustomLlm(BaseModel):
    """A text service the user added (ADR 0082): any OpenAI-compatible chat API."""

    id: str = Field(pattern=r"^custom_[a-z0-9_]{1,40}$")
    name: str = Field(min_length=1, max_length=60)
    base_url: str = Field(pattern=r"^https?://\S+$")
    model: str = ""
    needs_key: bool = True


def _default_llm() -> list[ChainEntry]:
    return [ChainEntry(id=pid, enabled=pid not in OFF_BY_DEFAULT_LLM) for pid in DEFAULT_LLM_CHAIN]


def _default_media() -> list[ChainEntry]:
    return [ChainEntry(id=pid) for pid in DEFAULT_MEDIA_CHAIN]


def _default_music() -> list[ChainEntry]:
    return [ChainEntry(id=pid, enabled=False) for pid in DEFAULT_MUSIC_CHAIN]


def _default_tts() -> list[ChainEntry]:
    return [ChainEntry(id=pid, enabled=False) for pid in DEFAULT_TTS_CHAIN]


def _default_image() -> list[ChainEntry]:
    return [ChainEntry(id=pid, enabled=False) for pid in DEFAULT_IMAGE_CHAIN]


def _default_video() -> list[ChainEntry]:
    return [ChainEntry(id=pid, enabled=False) for pid in DEFAULT_VIDEO_CHAIN]


def _default_ranking() -> list[ChainEntry]:
    return [ChainEntry(id=pid) for pid in DEFAULT_RANKING_CHAIN]


def _normalize_chain(
    chain: list[ChainEntry], known: list[str], new_enabled: bool
) -> list[ChainEntry]:
    seen = [e for e in chain if e.id in known]
    ids = {e.id for e in seen}
    return seen + [ChainEntry(id=pid, enabled=new_enabled) for pid in known if pid not in ids]


class ProviderSettings(BaseModel):
    llm: list[ChainEntry] = Field(default_factory=_default_llm)
    media: list[ChainEntry] = Field(default_factory=_default_media)
    music: list[ChainEntry] = Field(default_factory=_default_music)
    tts: list[ChainEntry] = Field(default_factory=_default_tts)
    image: list[ChainEntry] = Field(default_factory=_default_image)
    ranking: list[ChainEntry] = Field(default_factory=_default_ranking)
    video: list[ChainEntry] = Field(default_factory=_default_video)
    custom_llm: list[CustomLlm] = Field(default_factory=list)

    def normalized(
        self,
        known_llm: list[str],
        known_media: list[str] | None = None,
        known_music: list[str] | None = None,
        known_tts: list[str] | None = None,
        known_image: list[str] | None = None,
        known_ranking: list[str] | None = None,
        known_video: list[str] | None = None,
    ) -> ProviderSettings:
        """Drops unknown providers and appends newly added ones at the end.

        A new text provider starts disabled (it may need a key or an install); a new media
        source starts enabled, since sources without a key are skipped anyway; a new music
        generator, a new local voice server and a new image generator start disabled (a
        separate install).
        """
        media = (
            _normalize_chain(self.media, known_media, True)
            if known_media is not None
            else list(self.media)
        )
        music = (
            _normalize_chain(self.music, known_music, False)
            if known_music is not None
            else list(self.music)
        )
        tts = (
            _normalize_chain(self.tts, known_tts, False)
            if known_tts is not None
            else list(self.tts)
        )
        image = (
            _normalize_chain(self.image, known_image, False)
            if known_image is not None
            else list(self.image)
        )
        ranking = (
            _normalize_chain(self.ranking, known_ranking, True)
            if known_ranking is not None
            else list(self.ranking)
        )
        video = (
            _normalize_chain(self.video, known_video, False)
            if known_video is not None
            else list(self.video)
        )
        return ProviderSettings(
            llm=_normalize_chain(self.llm, known_llm, False),
            media=media,
            music=music,
            tts=tts,
            image=image,
            ranking=ranking,
            video=video,
            custom_llm=list({c.id: c for c in self.custom_llm}.values()),
        )


class SettingsStore:
    def __init__(self, path: Path) -> None:
        self._path = path

    def load(self) -> ProviderSettings:
        try:
            return ProviderSettings.model_validate_json(self._path.read_text("utf-8"))
        except FileNotFoundError:
            return ProviderSettings()
        except (ValidationError, ValueError, OSError) as exc:
            log.warning("Ignoring broken %s: %s", self._path, exc)
            return ProviderSettings()

    def save(self, settings: ProviderSettings) -> None:
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings.model_dump(), indent=2), "utf-8")
        os.replace(tmp, self._path)
