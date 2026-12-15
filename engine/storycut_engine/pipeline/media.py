"""Step 7: visuals from archives and stocks.

`media.search` takes scenes (their search queries, kind of shot and media to avoid), finds
candidates in the enabled sources, ranks them and downloads the best one per scene into
<project>/media/. `media.download` downloads another candidate the user picked. Jobs return
results; the interface writes candidates and assets into the project (ADR 0006).

Quotas are small (Pexels: 200 requests an hour), so sources are asked in the user's order and
only until a scene has enough candidates, and every answer is cached for a day.

When a ranker is on (CLIP, ADR 0050), the best candidates are ranked again by how well their
previews match the English description of the shot.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Literal

import httpx
import numpy as np
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobCancelledError, JobContext, JobQueue
from ..providers.base import ProviderError
from ..providers.media import (
    USER_AGENT,
    MediaCandidate,
    MediaKind,
    MediaProvider,
    MediaSources,
    SearchRequest,
    license_allowed,
)
from ..providers.media.wikidata import Entity, lookup, names_it
from ..providers.media.wikimedia import WikimediaProvider
from ..providers.ranking import ClipRanker, Rankers
from .voice import project_folder

log = logging.getLogger(__name__)

MEDIA_DIR = "media"
CACHE_TTL_S = 24 * 3600
PER_SCENE = 3
SEARCH_LIMIT = 20
MIN_WIDTH = 640
MAX_BYTES: dict[MediaKind, int] = {
    "image": 40 * 1024 * 1024,
    "video": 400 * 1024 * 1024,
    "audio": 80 * 1024 * 1024,
}
EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
}
# Some servers send files as "application/octet-stream" (Incompetech): the name tells then.
URL_EXTENSIONS: dict[MediaKind, tuple[str, ...]] = {"audio": ("mp3", "ogg"), "video": ("mp4",)}
# Kinds of media to look for, in order, by kind of shot.
KINDS_FOR_SHOT: dict[str, tuple[MediaKind, ...]] = {"footage": ("video", "image")}
# Shots that are pictures by nature: no video is looked for them even when video is preferred.
STILL_SHOTS = frozenset({"painting", "map", "graphic"})
# Extra points of a video when the project prefers video (narration.media = "video").
VIDEO_BONUS = 12.0


def kinds_for(shot_type: str, prefer: str = "mixed") -> tuple[MediaKind, ...]:
    """Kinds of media to look for, in order: the project's preference changes the shot's own."""
    if prefer == "video":
        return ("image",) if shot_type in STILL_SHOTS else ("video", "image")
    if prefer == "photo":
        return ("image", "video") if shot_type == "footage" else ("image",)
    return KINDS_FOR_SHOT.get(shot_type, ("image",))


# -- search cache ---------------------------------------------------------------------------
class SearchCache:
    """Answers of media sources by (source, kind, query), kept on disk for a day."""

    def __init__(self, folder: Path, ttl_s: float = CACHE_TTL_S) -> None:
        self._folder = folder
        self._ttl = ttl_s

    def _path(self, provider: str, request: SearchRequest) -> Path:
        key = f"{provider}|{request.kind}|{request.limit}|{request.query.strip().lower()}"
        if request.min_duration_s is not None or request.max_duration_s is not None:
            key += f"|{request.min_duration_s}|{request.max_duration_s}"
        return self._folder / f"{hashlib.sha256(key.encode()).hexdigest()[:32]}.json"

    def get(self, provider: str, request: SearchRequest) -> list[MediaCandidate] | None:
        path = self._path(provider, request)
        try:
            data = json.loads(path.read_text("utf-8"))
            if time.time() - float(data["saved_at"]) > self._ttl:
                return None
            return [MediaCandidate.model_validate(c) for c in data["items"]]
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def put(self, provider: str, request: SearchRequest, items: list[MediaCandidate]) -> None:
        self._folder.mkdir(parents=True, exist_ok=True)
        path = self._path(provider, request)
        tmp = path.with_suffix(".tmp")
        payload = {"saved_at": time.time(), "items": [c.model_dump() for c in items]}
        tmp.write_text(json.dumps(payload, ensure_ascii=False), "utf-8")
        os.replace(tmp, path)


# -- ranking --------------------------------------------------------------------------------
def score(
    candidate: MediaCandidate,
    *,
    query_index: int,
    source_index: int,
    preferred: MediaKind,
    bonus: float = 3.0,
    vertical: bool = False,
) -> float:
    """Higher is better: relevance first, then 16:9 landscape, resolution and license.

    `vertical`: a Short (ADR 0087) wants tall pictures; wide ones are cropped and lose detail.
    """
    value = -candidate.rank - 3.0 * query_index - 1.5 * source_index
    # Unknown size (museum APIs, ADR 0047): neither a bonus nor a penalty for shape and size.
    if candidate.width and candidate.height and vertical:
        ratio = candidate.width / candidate.height
        if ratio <= 0.8:
            value += 4
        elif ratio <= 1.05:
            value += 1
        elif ratio > 2.0:
            value -= 3
        if candidate.height >= 1920:
            value += 3
        elif candidate.height >= 1280:
            value += 1
        elif candidate.height < 1000:
            value -= 3
    elif candidate.width and candidate.height:
        ratio = candidate.width / candidate.height
        if 1.3 <= ratio <= 2.0:
            value += 4
        elif ratio >= 1.0:
            value += 1
        else:
            value -= 4
        if candidate.width >= 1920:
            value += 3
        elif candidate.width >= 1280:
            value += 1
        elif candidate.width < 1000:
            value -= 3
    if candidate.license in ("PD", "CC0"):
        value += 2
    if candidate.kind == preferred:
        value += bonus
    return value


# -- ranking by meaning (CLIP, ADR 0050) ------------------------------------------------------
CLIP_TOP = 16  # candidates whose previews are compared
CLIP_WEIGHT = 100.0  # points per unit of cosine similarity above the scene's mean
RANK_RELIEF = 0.7  # share of the provider's own rank penalty that CLIP replaces
THUMB_MAX_BYTES = 6 * 1024 * 1024
THUMB_CONCURRENCY = 6


def latin_text(text: str) -> bool:
    """Whether most letters are Latin: the English CLIP model does not read other scripts."""
    letters = [c for c in text if c.isalpha()]
    return bool(letters) and sum(c <= "\u024f" for c in letters) >= 0.7 * len(letters)


def match_texts(scene: SceneQuery) -> list[str]:
    """English texts the pictures of a scene are compared with: its shot, else its queries.

    A shot of a named thing is compared with a text that has its name (ADR 0093).
    """
    texts = [t.strip() for t in scene.describe if t.strip() and latin_text(t)]
    if not texts:
        texts = [q.strip() for q in scene.queries if q.strip() and latin_text(q)]
    names = [e for e in scene.entities if latin_text(e)]
    if names:
        joined = ", ".join(names)
        texts = [
            t if any(n.lower() in t.lower() for n in names) else f"{joined}: {t}" for t in texts
        ]
        texts = texts or [joined]
    return texts[:4]


# Stock sites caption pictures loosely: one of them must name a scene's entity (ADR 0093).
STOCK_SOURCES = frozenset({"pexels", "pixabay"})
# Points that put an entity's own pictures (Wikidata) and its Commons category first.
ENTITY_IMAGE_BONUS = 40.0
ENTITY_CATEGORY_BONUS = 20.0


# A candidate CLIP checked is dropped, not offered, when it does not show the scene:
# below an absolute floor (unrelated pictures sit near 0.15-0.20) or far behind the best one.
CLIP_FLOOR = 0.20
CLIP_BEHIND = 0.06


def fits_scene(similarity: float, best: float) -> bool:
    """Whether a checked candidate is close enough to the scene to be offered at all."""
    return similarity >= CLIP_FLOOR and similarity >= best - CLIP_BEHIND


def clip_value(value: float, candidate: MediaCandidate, similarity: float, mean: float) -> float:
    """A candidate's score after CLIP: what it sees replaces most of the source's own order."""
    return value + RANK_RELIEF * candidate.rank + CLIP_WEIGHT * (similarity - mean)


def unknown_size(candidate: MediaCandidate) -> bool:
    return candidate.kind == "image" and candidate.width == 0 and candidate.height == 0


def usable(candidate: MediaCandidate) -> bool:
    return license_allowed(candidate.license) and (
        candidate.width >= MIN_WIDTH or unknown_size(candidate)
    )


def image_size(path: Path) -> tuple[int, int]:
    """Pixel size of a downloaded picture, (0, 0) if it cannot be read."""
    try:
        with Image.open(path) as image:
            width, height = image.size
            # EXIF orientations 5 to 8 turn the picture by 90°.
            if image.getexif().get(0x0112) in (5, 6, 7, 8):
                width, height = height, width
            return width, height
    except (OSError, UnidentifiedImageError):
        return 0, 0


# -- download -------------------------------------------------------------------------------
_UNSAFE = re.compile(r"[^A-Za-z0-9_-]+")


def file_stem(candidate_id: str) -> str:
    return _UNSAFE.sub("_", candidate_id).strip("_")[:80] or "media"


async def download(
    http: httpx.AsyncClient, folder: Path, candidate: MediaCandidate
) -> dict[str, Any]:
    """Downloads a candidate into <project>/media/ (once) and returns its asset fields."""
    out = folder / MEDIA_DIR
    out.mkdir(parents=True, exist_ok=True)
    stem = file_stem(candidate.id)
    existing = sorted(out.glob(f"{stem}.*"))
    existing = [p for p in existing if not p.name.endswith(".part")]
    if existing:
        path = existing[0]
    else:
        path = await _fetch(http, out, stem, candidate)
    width, height = candidate.width, candidate.height
    if unknown_size(candidate):
        width, height = image_size(path)
    return {
        "candidate_id": candidate.id,
        "path": f"{MEDIA_DIR}/{path.name}",
        "kind": candidate.kind,
        "width": width,
        "height": height,
        "duration_us": candidate.duration_us,
    }


def url_extension(candidate: MediaCandidate) -> str | None:
    """The extension of the download URL, if it is a known one for the candidate's kind."""
    name = candidate.download_url.split("?")[0].rsplit("/", 1)[-1].lower()
    ext = name.rsplit(".", 1)[-1] if "." in name else ""
    return ext if ext in URL_EXTENSIONS.get(candidate.kind, ()) else None


async def _fetch(http: httpx.AsyncClient, out: Path, stem: str, candidate: MediaCandidate) -> Path:
    limit = MAX_BYTES[candidate.kind]
    part = out / f"{stem}.part"
    try:
        async with http.stream(
            "GET", candidate.download_url, headers={"User-Agent": USER_AGENT}, timeout=120
        ) as response:
            if response.status_code != 200:
                raise ProviderError(
                    candidate.provider,
                    "unavailable",
                    f"download failed: HTTP {response.status_code}",
                )
            media_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
            ext = EXTENSIONS.get(media_type)
            if ext is None and media_type in ("application/octet-stream", ""):
                ext = url_extension(candidate)
                media_type = f"{candidate.kind}/{ext}" if ext else media_type
            if ext is None or not media_type.startswith(candidate.kind):
                raise ProviderError(
                    candidate.provider, "bad_response", f"unexpected file type: {media_type}"
                )
            size = 0
            with part.open("wb") as file:
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > limit:
                        raise ProviderError(
                            candidate.provider, "bad_response", f"file is over {limit >> 20} MB"
                        )
                    file.write(chunk)
    except httpx.HTTPError as exc:
        part.unlink(missing_ok=True)
        raise ProviderError(candidate.provider, "unavailable", type(exc).__name__) from exc
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    if size == 0:
        part.unlink(missing_ok=True)
        raise ProviderError(candidate.provider, "bad_response", "empty file")
    path = out / f"{stem}.{ext}"
    os.replace(part, path)
    return path


# -- jobs -----------------------------------------------------------------------------------
class SceneQuery(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    queries: list[str] = Field(min_length=1, max_length=6)
    shot_type: str = "archive_photo"
    # The project's choice between moving and still pictures (narration.media).
    prefer: Literal["video", "mixed", "photo"] = "mixed"
    # English texts of the shot (the image prompt, ADR 0050) its pictures are compared with.
    describe: list[str] = Field(default_factory=list, max_length=4)
    # Candidate ids not to choose (used by nearby scenes).
    avoid: list[str] = Field(default_factory=list, max_length=500)
    # "More" (ADR 0091): candidates already shown, left out of the answer altogether.
    exclude: list[str] = Field(default_factory=list, max_length=1000)
    # Named people, monuments, buildings, events of the shot (Wikidata, ADR 0093).
    entities: list[str] = Field(default_factory=list, max_length=3)


class SearchParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    scenes: list[SceneQuery] = Field(min_length=1, max_length=50)
    per_scene: int = Field(PER_SCENE, ge=1, le=24)
    # Download the best candidate of every scene (false: only list candidates).
    download: bool = True
    # A Short (ADR 0087): tall pictures first.
    vertical: bool = False
    # "More" (ADR 0091): 0 is a normal search; 1, 2… ask every query of every source with a
    # longer list (the next page) instead of stopping at the first answers.
    more: int = Field(0, ge=0, le=10)


class DownloadParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    candidate: MediaCandidate


class SceneSearch:
    """Finds and ranks candidates for scenes; remembers sources that failed in this job."""

    def __init__(
        self,
        sources: MediaSources,
        cache: SearchCache,
        ranker: ClipRanker | None = None,
        http: httpx.AsyncClient | None = None,
        embeddings: dict[str, np.ndarray | None] | None = None,
    ) -> None:
        self.sources, self.skipped = sources.usable()
        self.cache = cache
        self.failed: dict[str, str] = {}
        self.ranker = ranker
        self.http = http
        # Preview vectors by candidate id (None: the preview could not be read).
        self.embeddings = embeddings if embeddings is not None else {}
        self.ranking_error: str | None = None
        # Wikidata answers by name, for the whole job (scenes repeat their people).
        self.entities: dict[str, Entity] = {}

    async def resolve(self, names: list[str]) -> list[Entity]:
        """The scene's named things in Wikidata; those it does not know are left out."""
        if self.http is None:
            return []
        out: list[Entity] = []
        for name in names:
            key = name.lower()
            if key not in self.entities:
                self.entities[key] = await lookup(self.http, name)
            if self.entities[key].qid:
                out.append(self.entities[key])
        return out

    def _commons(self) -> WikimediaProvider | None:
        for provider, _ in self.sources:
            if isinstance(provider, WikimediaProvider):
                return provider
        return WikimediaProvider(self.http) if self.http is not None else None

    async def entity_candidates(
        self, entities: list[Entity], limit: int
    ) -> list[tuple[float, MediaCandidate]]:
        """An entity's own pictures and the files of its Commons category, scored first."""
        commons = self._commons()
        if commons is None:
            return []
        out: list[tuple[float, MediaCandidate]] = []
        for entity in entities:
            try:
                for c in await commons.files(entity.images):
                    out.append((ENTITY_IMAGE_BONUS - c.rank, c))
                if entity.category:
                    request = SearchRequest(query=f'incategory:"{entity.category}"', limit=limit)
                    for c in await self.ask(commons, None, request):
                        out.append((ENTITY_CATEGORY_BONUS - 0.5 * c.rank, c))
            except ProviderError as exc:
                log.warning("Commons pictures of %s failed: %s", entity.name, exc)
        return out

    async def prepare(self, ctx: JobContext | None = None) -> None:
        """Gets the ranker ready (downloads the model once); without it ranking is skipped."""
        if self.ranker is None:
            return
        try:
            await self.ranker.ensure(
                (lambda share, what: ctx.progress(0.1 * share, f"{what}: {share:.0%}"))
                if ctx
                else None,
                ctx.check_cancelled if ctx else None,
            )
        except JobCancelledError:
            raise
        except ProviderError as exc:
            log.warning("Ranking is off for this job: %s", exc)
            self.ranking_error = f"{exc.kind}: {exc.message}"[:300]
            self.ranker = None
        except Exception as exc:  # a broken model file or runtime: search without ranking
            log.exception("CLIP could not start")
            self.ranking_error = f"{type(exc).__name__}: {exc}"[:300]
            self.ranker = None

    async def _thumb(self, candidate: MediaCandidate) -> bytes | None:
        assert self.http is not None
        try:
            response = await self.http.get(
                candidate.thumb_url, headers={"User-Agent": USER_AGENT}, timeout=20
            )
        except httpx.HTTPError:
            return None
        kind = response.headers.get("content-type", "")
        if response.status_code != 200 or not kind.startswith("image/"):
            return None
        return response.content if len(response.content) <= THUMB_MAX_BYTES else None

    async def rerank(
        self,
        scene: SceneQuery,
        scored: dict[str, tuple[float, MediaCandidate]],
        keep: frozenset[str] | set[str] = frozenset(),
    ) -> None:
        """Adds CLIP's opinion to the scores of the best candidates (in place).

        When CLIP has judged them, candidates that do not show the scene, and those it did not
        look at, are removed: an unfitting shot is not offered at all.
        """
        ranker = self.ranker
        texts = match_texts(scene)
        if ranker is None or self.http is None or not texts or len(scored) < 2:
            return
        top = sorted(scored.values(), key=lambda item: -item[0])[:CLIP_TOP]
        todo = [c for _, c in top if c.id not in self.embeddings and c.thumb_url]
        gate = asyncio.Semaphore(THUMB_CONCURRENCY)

        async def fetch(candidate: MediaCandidate) -> bytes | None:
            async with gate:
                return await self._thumb(candidate)

        previews = await asyncio.gather(*(fetch(c) for c in todo))
        got = [(c, data) for c, data in zip(todo, previews, strict=True) if data]
        vectors = await asyncio.to_thread(ranker.embed_images, [data for _, data in got])
        for (candidate, _), vector in zip(got, vectors, strict=True):
            self.embeddings[candidate.id] = vector
        text = await asyncio.to_thread(ranker.embed_texts, texts)
        target = text.mean(axis=0)
        target /= max(float(np.linalg.norm(target)), 1e-8)
        similarity = {
            c.id: float(vector @ target)
            for _, c in top
            if (vector := self.embeddings.get(c.id)) is not None
        }
        if len(similarity) < 2:
            return
        mean = sum(similarity.values()) / len(similarity)
        best = max(similarity.values())
        for cid in list(scored):
            sim = similarity.get(cid)
            if cid in keep and (sim is None or not fits_scene(sim, best)):
                continue  # the entity's own picture stays, whatever CLIP thinks of it
            if sim is None or not fits_scene(sim, best):
                del scored[cid]
                continue
            value, candidate = scored[cid]
            scored[cid] = (clip_value(value, candidate, sim, mean), candidate)

    async def ask(
        self, provider: MediaProvider, key: str | None, request: SearchRequest
    ) -> list[MediaCandidate]:
        pid = provider.info.id
        cached = self.cache.get(pid, request)
        if cached is not None:
            return cached
        try:
            found = await provider.search(request, key=key)
        except ProviderError as exc:
            # A refused key or an exhausted quota will not recover within this job.
            log.warning("Media source %s failed: %s", pid, exc)
            if exc.kind in ("auth", "quota", "no_key"):
                self.failed[pid] = f"{exc.kind}: {exc.message}"[:300]
            raise
        self.cache.put(pid, request, found)
        return found

    async def find(
        self,
        scene: SceneQuery,
        want: int,
        avoid: set[str] | frozenset[str] = frozenset(),
        vertical: bool = False,
        more: int = 0,
    ) -> list[MediaCandidate]:
        """Ranked candidates; sources are asked until `want` of them are not in `avoid`.

        With `more` every query of every source is asked with a longer list (the next page),
        and candidates in `scene.exclude` (already shown) are left out.
        """
        excluded = set(scene.exclude)
        limit = SEARCH_LIMIT * (more + 1)
        kinds = kinds_for(scene.shot_type, scene.prefer)
        bonus = VIDEO_BONUS if scene.prefer == "video" and kinds[0] == "video" else 3.0
        scored: dict[str, tuple[float, MediaCandidate]] = {}
        errors: list[str] = []

        def enough() -> bool:
            if more:
                return False
            return sum(1 for cid in scored if cid not in avoid) >= want

        entities = await self.resolve(scene.entities) if scene.entities else []
        own: set[str] = set()
        for value, candidate in await self.entity_candidates(entities, limit):
            if usable(candidate) and candidate.id not in excluded and candidate.id not in scored:
                scored[candidate.id] = (value, candidate)
                own.add(candidate.id)

        for query_index, query in enumerate(q for q in scene.queries if q.strip()):
            for kind in kinds:
                for source_index, (provider, key) in enumerate(self.sources):
                    pid = provider.info.id
                    if kind not in provider.kinds or pid in self.failed:
                        continue
                    request = SearchRequest(query=query.strip(), kind=kind, limit=limit)
                    try:
                        found = await self.ask(provider, key, request)
                    except ProviderError as exc:
                        errors.append(f"{pid}: {exc.kind} ({exc.message[:120]})")
                        continue
                    for candidate in found:
                        if not usable(candidate) or candidate.id in scored:
                            continue
                        if candidate.id in excluded:
                            continue
                        if (
                            entities
                            and pid in STOCK_SOURCES
                            and not names_it(candidate.title, entities)
                        ):
                            continue  # a stock picture of something else (ADR 0093)
                        value = score(
                            candidate,
                            query_index=query_index,
                            source_index=source_index,
                            preferred=kinds[0],
                            bonus=bonus,
                            vertical=vertical,
                        )
                        scored[candidate.id] = (value, candidate)
                    if enough():
                        break
                if enough():
                    break
            if enough():
                break
        if not scored and not (more and not errors):
            # Sources that failed earlier in this job are the likely reason for an empty result.
            if not errors:
                errors = [f"{pid}: {why}" for pid, why in self.failed.items()]
            if errors:
                raise ProviderError("media", "unavailable", "; ".join(errors[:6]))
        try:
            await self.rerank(scene, scored, own)
        except Exception as exc:  # a broken model or file must not break the search
            log.warning("CLIP ranking failed for scene %s: %s", scene.id, exc)
            self.ranking_error = f"{type(exc).__name__}: {exc}"[:300]
        ranked = sorted(scored.values(), key=lambda item: -item[0])
        return [candidate for _, candidate in ranked]


EMBEDDINGS_KEPT = 20_000


def make_handlers(
    sources: MediaSources,
    cache: SearchCache,
    http: httpx.AsyncClient,
    rankers: Rankers | None = None,
) -> dict[str, Any]:
    # Preview vectors live as long as the engine: searches of nearby scenes share candidates.
    embeddings: dict[str, np.ndarray | None] = {}

    async def search(ctx: JobContext) -> dict[str, Any]:
        params = SearchParams(**ctx.params)
        folder = project_folder(params.directory)
        if len(embeddings) > EMBEDDINGS_KEPT:
            embeddings.clear()
        ranker = rankers.active() if rankers else None
        finder = SceneSearch(sources, cache, ranker, http, embeddings)
        if not finder.sources:
            raise ValueError("no media source is enabled — open Settings → AI providers")
        await finder.prepare(ctx)
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        # Media chosen earlier in this job are not repeated in the following scenes.
        used = {d["chosen"]["candidate_id"] for d in done.values() if d.get("chosen")}
        total = len(params.scenes)
        for index, scene in enumerate(params.scenes):
            if scene.id in done:
                continue
            ctx.progress(index / total, f"scene {index + 1}/{total}")
            item: dict[str, Any] = {"id": scene.id, "candidates": [], "chosen": None, "error": None}
            try:
                avoid = set(scene.avoid) | used
                found = await finder.find(
                    scene, params.per_scene, avoid, params.vertical, params.more
                )
                fresh = [c for c in found if c.id not in avoid]
                ranked = (fresh + [c for c in found if c.id in avoid])[: params.per_scene]
                item["candidates"] = [c.model_dump() for c in ranked]
                if not ranked:
                    item["error"] = "nothing found"
                elif params.download:
                    item["chosen"] = await _download_first(http, folder, ranked, ctx)
                    used.add(item["chosen"]["candidate_id"])
            except ProviderError as exc:
                item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
            ctx.check_cancelled()
            done[scene.id] = item
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} scene(s)")
        return {
            "items": [done[s.id] for s in params.scenes],
            "skipped": finder.skipped,
            "failed": finder.failed,
            "ranking_error": finder.ranking_error,
        }

    async def download_one(ctx: JobContext) -> dict[str, Any]:
        params = DownloadParams(**ctx.params)
        folder = project_folder(params.directory)
        ctx.progress(0.1, params.candidate.provider)
        return await download(http, folder, params.candidate)

    return {"media.search": search, "media.download": download_one}


async def _download_first(
    http: httpx.AsyncClient, folder: Path, ranked: list[MediaCandidate], ctx: JobContext
) -> dict[str, Any]:
    """Downloads the best candidate; a broken file falls back to the next one (up to 3)."""
    last: ProviderError | None = None
    for candidate in ranked[:3]:
        try:
            return await download(http, folder, candidate)
        except ProviderError as exc:
            log.warning("Could not download %s: %s", candidate.id, exc)
            last = exc
            ctx.check_cancelled()
    assert last is not None
    raise last


def register_media(
    queue: JobQueue,
    sources: MediaSources,
    cache_dir: Path,
    http: httpx.AsyncClient,
    rankers: Rankers | None = None,
) -> None:
    # Network work and CLIP on the CPU: the CPU pool.
    handlers = make_handlers(sources, SearchCache(cache_dir), http, rankers)
    for kind, handler in handlers.items():
        queue.register(kind, handler, JobPool.CPU)
