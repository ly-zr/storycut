"""StoryCut's own pack of CC0 sound effects (ADR 0091).

Thousands of CC0 recordings (Freesound, Kenney and other CC0 sources) sorted by the kinds of
the ambience and spot catalogues (prompts/ambience.json, prompts/spots.json) and grouped into
categories (prompts/sfx_pack.json). The pack is not in the installer: it lives in the GitHub
Releases of the repository under the tag `sfx-pack-v1` — `manifest.json` plus one zip per
category with its SHA-256 — and is downloaded by category from Settings. Every archive carries
`index.json`: each sound with its kind, length, author, source page and licence.

Sound search asks the installed pack first and Freesound after it (pipeline/sfx.py).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import shutil
import time
import zipfile
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from .jobs.models import JobPool
from .jobs.queue import JobContext, JobQueue
from .providers.base import HealthStatus, ProviderError, ProviderInfo
from .providers.media.base import MediaCandidate, SearchRequest

log = logging.getLogger(__name__)

CATEGORIES_PATH = Path(__file__).parent / "prompts" / "sfx_pack.json"
REPOSITORY = "ly-zr/storycut"
PROVIDER_ID = "sfxpack"
INDEX = "index.json"
MANIFEST_TTL_S = 600
# A category archive is at most this big (a few hundred short recordings).
MAX_ARCHIVE_BYTES = 1 << 30
SoundSet = Literal["ambience", "spots"]


@cache
def categories() -> dict[str, list[str]]:
    """Category id → kinds of sounds in it."""
    data = json.loads(CATEGORIES_PATH.read_text("utf-8"))
    return {c["id"]: list(c["kinds"]) for c in data["categories"]}


def pack_tag() -> str:
    return str(json.loads(CATEGORIES_PATH.read_text("utf-8"))["tag"])


def release_url(name: str) -> str:
    return f"https://github.com/{REPOSITORY}/releases/download/{pack_tag()}/{name}"


class PackSound(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_.-]{1,120}$")
    kind: str
    set: SoundSet = "spots"
    # The file inside the category folder.
    file: str
    duration_s: float = Field(ge=0)
    title: str = ""
    author: str = ""
    source: str = ""
    source_url: str = ""
    license: str = "CC0"
    tags: list[str] = Field(default_factory=list)


class PackCategory(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    archive: str
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    size: int = Field(ge=0)
    count: int = Field(ge=0)
    kinds: list[str] = Field(default_factory=list)


class PackManifest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    version: int = 1
    tag: str
    created: str = ""
    categories: list[PackCategory]


def _safe_member(name: str) -> bool:
    path = Path(name)
    return not path.is_absolute() and ".." not in path.parts and not name.startswith(("/", "\\"))


class SfxPack:
    """The installed categories of the pack in <data>/sfx-pack/<category>/."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self._manifest: tuple[float, PackManifest] | None = None
        self._index: dict[str, list[PackSound]] | None = None

    # -- what is installed ---------------------------------------------------------------
    def _load(self) -> dict[str, list[PackSound]]:
        if self._index is not None:
            return self._index
        index: dict[str, list[PackSound]] = {}
        for category in categories():
            path = self.root / category / INDEX
            if not path.is_file():
                continue
            try:
                raw = json.loads(path.read_text("utf-8"))
                index[category] = [PackSound(**s) for s in raw.get("sounds", [])]
            except (OSError, ValueError) as exc:
                log.warning("SFX pack category %s is broken: %s", category, exc)
        self._index = index
        return index

    def installed(self) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for category, sounds in self._load().items():
            meta = self.root / category / ".installed.json"
            sha = ""
            if meta.is_file():
                try:
                    sha = str(json.loads(meta.read_text("utf-8")).get("sha256", ""))
                except (OSError, ValueError):
                    sha = ""
            out[category] = {"count": len(sounds), "sha256": sha}
        return out

    def has_sounds(self) -> bool:
        return any(self._load().values())

    def sounds(self, kind: str) -> list[tuple[str, PackSound]]:
        """(category, sound) of one kind, in the order of the pack."""
        return [(c, s) for c, items in self._load().items() for s in items if s.kind == kind]

    def find(self, sound_id: str) -> tuple[Path, PackSound] | None:
        for category, items in self._load().items():
            for sound in items:
                if sound.id == sound_id:
                    path = (self.root / category / sound.file).resolve()
                    if self.root.resolve() in path.parents and path.is_file():
                        return path, sound
        return None

    # -- the release -----------------------------------------------------------------------
    async def manifest(self, http: httpx.AsyncClient, fresh: bool = False) -> PackManifest:
        now = time.monotonic()
        if self._manifest and not fresh and now - self._manifest[0] < MANIFEST_TTL_S:
            return self._manifest[1]
        try:
            response = await http.get(
                release_url("manifest.json"), timeout=30, follow_redirects=True
            )
        except httpx.HTTPError as exc:
            raise ProviderError(PROVIDER_ID, "unavailable", type(exc).__name__) from exc
        if response.status_code == 404:
            raise ProviderError(PROVIDER_ID, "unavailable", "the sound pack is not published yet")
        if response.status_code != 200:
            raise ProviderError(PROVIDER_ID, "unavailable", f"HTTP {response.status_code}")
        try:
            manifest = PackManifest(**response.json())
        except ValueError as exc:
            raise ProviderError(PROVIDER_ID, "bad_response", "manifest.json is not valid") from exc
        self._manifest = (now, manifest)
        return manifest

    async def install(
        self,
        http: httpx.AsyncClient,
        category: PackCategory,
        progress: Callable[[float], None] | None = None,
        cancelled: Callable[[], None] | None = None,
    ) -> int:
        """Downloads one category, checks its SHA-256 and unpacks it; returns its sound count."""
        if category.id not in categories():
            raise ValueError(f"unknown sound category: {category.id}")
        if category.size > MAX_ARCHIVE_BYTES:
            raise ProviderError(PROVIDER_ID, "bad_response", "the archive is too big")
        self.root.mkdir(parents=True, exist_ok=True)
        part = self.root / f"{category.id}.zip.part"
        digest = hashlib.sha256()
        size = 0
        try:
            async with http.stream(
                "GET", release_url(category.archive), timeout=120, follow_redirects=True
            ) as response:
                if response.status_code != 200:
                    raise ProviderError(PROVIDER_ID, "unavailable", f"HTTP {response.status_code}")
                with part.open("wb") as file:
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > MAX_ARCHIVE_BYTES:
                            raise ProviderError(
                                PROVIDER_ID, "bad_response", "the archive is too big"
                            )
                        digest.update(chunk)
                        file.write(chunk)
                        if progress and category.size:
                            progress(min(0.95, size / category.size))
                        if cancelled:
                            cancelled()
        except httpx.HTTPError as exc:
            part.unlink(missing_ok=True)
            raise ProviderError(PROVIDER_ID, "unavailable", type(exc).__name__) from exc
        except BaseException:
            part.unlink(missing_ok=True)
            raise
        if digest.hexdigest() != category.sha256:
            part.unlink(missing_ok=True)
            raise ProviderError(PROVIDER_ID, "bad_response", "the archive is damaged (SHA-256)")
        count = await asyncio.to_thread(self._unpack, part, category)
        if progress:
            progress(1.0)
        return count

    def _unpack(self, archive: Path, category: PackCategory) -> int:
        target = self.root / category.id
        temp = self.root / f"{category.id}.tmp"
        shutil.rmtree(temp, ignore_errors=True)
        try:
            with zipfile.ZipFile(archive) as zf:
                names = zf.namelist()
                if INDEX not in names or not all(_safe_member(n) for n in names):
                    raise ProviderError(
                        PROVIDER_ID, "bad_response", "the archive is not a sound pack"
                    )
                zf.extractall(temp)
            raw = json.loads((temp / INDEX).read_text("utf-8"))
            sounds = [PackSound(**s) for s in raw.get("sounds", [])]
            (temp / ".installed.json").write_text(
                json.dumps({"sha256": category.sha256, "count": len(sounds)}), "utf-8"
            )
            shutil.rmtree(target, ignore_errors=True)
            temp.replace(target)
        finally:
            shutil.rmtree(temp, ignore_errors=True)
            archive.unlink(missing_ok=True)
        self._index = None
        return len(sounds)

    def remove(self, category: str) -> None:
        if category not in categories():
            raise ValueError(f"unknown sound category: {category}")
        shutil.rmtree(self.root / category, ignore_errors=True)
        self._index = None


class PackProvider:
    """The installed pack as a sound source: the query is the kind of sound."""

    info = ProviderInfo(
        id=PROVIDER_ID,
        category="sfx",
        mode="local",
        name="StoryCut SFX pack",
        license="CC0",
        needs_key=False,
    )
    kinds = ("sound",)

    def __init__(self, pack: SfxPack) -> None:
        self.pack = pack

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        out: list[MediaCandidate] = []
        for category, sound in self.pack.sounds(request.query):
            if request.min_duration_s is not None and sound.duration_s < request.min_duration_s:
                continue
            if request.max_duration_s is not None and sound.duration_s > request.max_duration_s:
                continue
            out.append(
                MediaCandidate(
                    id=f"{PROVIDER_ID}:{sound.id}",
                    provider=PROVIDER_ID,
                    kind="audio",
                    title=sound.title or sound.id,
                    page_url=sound.source_url,
                    thumb_url="",
                    download_url=f"{PROVIDER_ID}://{category}/{sound.file}",
                    width=0,
                    height=0,
                    duration_us=round(sound.duration_s * 1_000_000),
                    author=sound.author,
                    license=sound.license or "CC0",
                    rank=len(out),
                    tags=sound.tags[:8],
                )
            )
            if len(out) >= request.limit:
                break
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        return HealthStatus(ok=self.pack.has_sounds(), message="")


def copy_sound(pack: SfxPack, folder: Path, candidate: MediaCandidate) -> dict[str, Any]:
    """Copies a pack sound into <project>/media/ (once) and returns its asset fields."""
    sound_id = candidate.id.removeprefix(f"{PROVIDER_ID}:")
    found = pack.find(sound_id)
    if found is None:
        raise ProviderError(PROVIDER_ID, "unavailable", "the sound is not installed")
    source, _ = found
    out = folder / "media"
    out.mkdir(parents=True, exist_ok=True)
    target = out / f"sfxpack_{sound_id}{source.suffix.lower()}"
    if not target.exists():
        shutil.copyfile(source, target)
    return {
        "candidate_id": candidate.id,
        "path": f"media/{target.name}",
        "kind": "audio",
        "width": 0,
        "height": 0,
        "duration_us": candidate.duration_us,
    }


def register_sfxpack(queue: JobQueue, pack: SfxPack, http: httpx.AsyncClient) -> None:
    """`sfxpack.install` downloads the chosen categories (all of them when none is named)."""

    async def install(ctx: JobContext) -> dict[str, Any]:
        wanted = [str(c) for c in ctx.params.get("categories") or []]
        manifest = await pack.manifest(http, fresh=True)
        chosen = [c for c in manifest.categories if not wanted or c.id in wanted]
        if not chosen:
            raise ValueError("no such sound category in the pack")
        done: dict[str, int] = dict((ctx.checkpoint or {}).get("done", {}))
        total = len(chosen)
        for index, category in enumerate(chosen):
            if category.id in done:
                continue
            ctx.progress(index / total, f"{category.id} ({index + 1}/{total})")
            done[category.id] = await pack.install(
                http,
                category,
                lambda share, i=index, name=category.id: ctx.progress(
                    (i + share) / total, f"{name} ({i + 1}/{total})"
                ),
                ctx.check_cancelled,
            )
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{sum(done.values())} file(s)")
        return {"installed": done}

    queue.register("sfxpack.install", install, JobPool.CPU)
