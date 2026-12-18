"""Step 9: ambience beds and spot effects under the voice-over (docs/audio.md, ADR 0036, 0037).

`sfx.ambience` — the text model reads the scenes of a chapter and marks stretches of scenes
that get a background ambience from the catalogue (prompts/ambience.json): wind, rain, a
distant battle… `sfx.search` finds a recording for each kind of ambience in the sound
sources (Freesound), downloads the best one and measures its loudness; `sfx.download`
downloads another recording the user picked. `sfx.spots` marks the words that get a short
sound effect from the second catalogue (prompts/spots.json): a cannon shot, a quill, a bell;
`sfx.search` with `set: "spots"` finds short recordings for them. Jobs return results; the
interface keeps them in the project and lays them on effects tracks of their own
(app/src/lib/ambience.ts, app/src/lib/spots.ts). The web engine mirrors this module in
app/src/web/pipeline/sfx.ts.
"""

from __future__ import annotations

import asyncio
import json
import logging
from functools import cache
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.base import ProviderError
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from ..providers.media import MediaCandidate, MediaSources, SearchRequest, sound_license_allowed
from ..sfxpack import PROVIDER_ID as PACK_ID
from ..sfxpack import PackProvider, SfxPack, copy_sound
from .media import SceneSearch, SearchCache
from .music import fetch_track, measure_loudness
from .storyboard import SceneText
from .voice import project_folder
from .writing import Topic, messages, topic_block

log = logging.getLogger(__name__)

CATALOG_PATH = Path(__file__).parent.parent / "prompts" / "ambience.json"
SPOTS_PATH = Path(__file__).parent.parent / "prompts" / "spots.json"
_ID = r"^[A-Za-z0-9_-]{1,64}$"
# Scenes of one chapter read by sfx.ambience (a 20-minute chapter).
MAX_SCENES = 200
MAX_BEDS = 6
MAX_KINDS_PER_SEARCH = 30
PER_KIND = 6
SEARCH_LIMIT = 30
# Recordings shorter than this repeat too often; longer ones are not needed.
MIN_SOUND_S = 20
MAX_SOUND_S = 900
# A broken file falls back to the next recording, this many times.
DOWNLOAD_TRIES = 3
# Spot effects: at most this many per chapter, recordings this long.
MAX_SPOTS = 24
MIN_SPOT_S = 0.3
MAX_SPOT_S = 12
MAX_ANCHOR = 80
SoundSet = Literal["ambience", "spots"]


@cache
def kinds() -> dict[str, dict[str, Any]]:
    data = json.loads(CATALOG_PATH.read_text("utf-8"))
    return {item["id"]: item for item in data["kinds"]}


@cache
def spot_kinds() -> dict[str, dict[str, Any]]:
    data = json.loads(SPOTS_PATH.read_text("utf-8"))
    return {item["id"]: item for item in data["kinds"]}


def catalog(sound_set: SoundSet) -> dict[str, dict[str, Any]]:
    return spot_kinds() if sound_set == "spots" else kinds()


def queries_for(source: str, kind: str, sound_set: SoundSet = "ambience") -> list[str]:
    if source == PACK_ID:
        # The pack is sorted by the catalogue's kinds: the kind is the query (ADR 0091).
        return [kind] if kind in catalog(sound_set) else []
    value = (catalog(sound_set).get(kind) or {}).get(source)
    return [str(q) for q in value] if isinstance(value, list) else []


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _number(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return 0


def _key(value: Any) -> str:
    return _clean(value).lower().replace(" ", "_").replace("-", "_")


def _kind(value: Any) -> str:
    key = _key(value)
    return key if key in kinds() else ""


def _spot_kind(value: Any) -> str:
    """A spot kind the model may choose (the transition whoosh is placed without it)."""
    key = _key(value)
    item = spot_kinds().get(key)
    return key if item and not item.get("transition") else ""


# -- sfx.ambience -----------------------------------------------------------------------------
class AmbienceParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    style: str = "dramatic"
    chapter_title: str = ""
    scenes: list[SceneText] = Field(min_length=1, max_length=MAX_SCENES)


class AmbienceAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    beds: list[Any] = Field(default_factory=list)


def clean_beds(items: list[Any], scene_ids: list[str]) -> list[dict[str, str]]:
    """Stretches of scenes with a known ambience, in order, not overlapping (the earlier wins).

    Neighbouring stretches of the same ambience become one; at most MAX_BEDS remain.
    """
    count = len(scene_ids)
    found: list[tuple[int, int, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = _kind(item.get("kind"))
        first, last = _number(item.get("from")), _number(item.get("to"))
        if not last:
            last = first
        if first > last:
            first, last = last, first
        if not kind or first < 1 or last > count:
            continue
        found.append((first, last, kind))
    found.sort(key=lambda bed: (bed[0], bed[1]))
    kept: list[tuple[int, int, str]] = []
    for first, last, kind in found:
        if kept and first <= kept[-1][1]:
            continue
        if kept and kept[-1][2] == kind and first == kept[-1][1] + 1:
            kept[-1] = (kept[-1][0], last, kind)
            continue
        kept.append((first, last, kind))
    return [
        {"from_scene_id": scene_ids[a - 1], "to_scene_id": scene_ids[b - 1], "kind": kind}
        for a, b, kind in kept[:MAX_BEDS]
    ]


def _catalog_lines() -> str:
    return "\n".join(f"- {item['id']} — {item['use']}" for item in kinds().values())


def ambience_prompt(params: dict[str, Any]) -> str:
    p = AmbienceParams(**params)
    scenes = "\n".join(f"{index + 1}. {_clean(s.text)}" for index, s in enumerate(p.scenes))
    return render(
        "ambience",
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        chapter_title=_clean(p.chapter_title),
        count=len(p.scenes),
        scenes=scenes,
        kinds=_catalog_lines(),
        max_beds=MAX_BEDS,
    )


# -- sfx.spots --------------------------------------------------------------------------------
class SpotsAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    spots: list[Any] = Field(default_factory=list)


def clean_spots(items: list[Any], scene_ids: list[str]) -> list[dict[str, Any]]:
    """Effects on known kinds, one per scene (the strongest wins), at most MAX_SPOTS.

    When there are too many, the weakest go; the rest stay in scene order.
    """
    count = len(scene_ids)
    best: dict[int, tuple[int, str, str]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = _spot_kind(item.get("kind"))
        number = _number(item.get("scene"))
        if not kind or not 1 <= number <= count:
            continue
        strength = min(3, max(1, _number(item.get("strength")) or 2))
        if number in best and best[number][0] >= strength:
            continue
        best[number] = (strength, kind, _clean(item.get("anchor"))[:MAX_ANCHOR])
    strongest = sorted(best.items(), key=lambda kv: (-kv[1][0], kv[0]))[:MAX_SPOTS]
    return [
        {"scene_id": scene_ids[n - 1], "anchor": anchor, "kind": kind, "strength": strength}
        for n, (strength, kind, anchor) in sorted(strongest)
    ]


def spots_prompt(params: dict[str, Any]) -> str:
    p = AmbienceParams(**params)
    scenes = "\n".join(f"{index + 1}. {_clean(s.text)}" for index, s in enumerate(p.scenes))
    lines = "\n".join(
        f"- {item['id']} — {item['use']}"
        for item in spot_kinds().values()
        if not item.get("transition")
    )
    return render(
        "spots",
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        chapter_title=_clean(p.chapter_title),
        count=len(p.scenes),
        scenes=scenes,
        kinds=lines,
        max_spots=MAX_SPOTS,
    )


# -- sfx.search -------------------------------------------------------------------------------
class KindNeed(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kind: str = Field(pattern=_ID)
    # Recordings not to choose (another kind uses them, or the user turned them down).
    avoid: list[str] = Field(default_factory=list, max_length=500)


class SearchParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    # The catalogue of the kinds: background beds or short spot effects.
    set: SoundSet = "ambience"
    kinds: list[KindNeed] = Field(min_length=1, max_length=MAX_KINDS_PER_SEARCH)
    per_kind: int = Field(PER_KIND, ge=1, le=24)


class DownloadParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    candidate: MediaCandidate


def score(
    candidate: MediaCandidate,
    *,
    query_index: int,
    source_index: int,
    sound_set: SoundSet = "ambience",
) -> float:
    """Higher is better: relevance, then CC0 (no attribution needed) and length.

    A bed should be long (it repeats less), a spot effect short and to the point.
    """
    value = -0.5 * candidate.rank - 3.0 * query_index - 1.5 * source_index
    if candidate.license in ("PD", "CC0"):
        value += 2
    length = candidate.duration_us or 0
    if sound_set == "spots":
        if 400_000 <= length <= 5_000_000:
            value += 2
        elif length <= 8_000_000:
            value += 1
    elif length >= 60_000_000:
        value += 2
    elif length >= 30_000_000:
        value += 1
    return value


class SoundSearch:
    """Finds and ranks recordings for a kind of ambience or spot effect in the sound sources."""

    def __init__(
        self, search: SceneSearch, sound_set: SoundSet = "ambience", pack: SfxPack | None = None
    ) -> None:
        self.search = search
        self.set: SoundSet = sound_set
        self.sources: list[tuple[Any, str | None]] = [
            (p, k) for p, k in search.sources if "sound" in p.kinds
        ]
        # The installed pack is asked first; Freesound only when it has too little (ADR 0091).
        if pack is not None and pack.has_sounds():
            self.sources.insert(0, (PackProvider(pack), None))

    async def find(self, kind: str, want: int) -> list[MediaCandidate]:
        scored: dict[str, tuple[float, MediaCandidate]] = {}
        errors: list[str] = []
        for source_index, (provider, key) in enumerate(self.sources):
            pid = provider.info.id
            if pid in self.search.failed:
                continue
            spots = self.set == "spots"
            for query_index, query in enumerate(queries_for(pid, kind, self.set)):
                request = SearchRequest(
                    query=query,
                    kind="sound",
                    limit=SEARCH_LIMIT,
                    min_duration_s=MIN_SPOT_S if spots else MIN_SOUND_S,
                    max_duration_s=MAX_SPOT_S if spots else MAX_SOUND_S,
                )
                try:
                    found = await self.search.ask(provider, key, request)
                except ProviderError as exc:
                    errors.append(f"{pid}: {exc.kind} ({exc.message[:120]})")
                    break
                for candidate in found:
                    if candidate.id in scored or not sound_license_allowed(candidate.license):
                        continue
                    value = score(
                        candidate,
                        query_index=query_index,
                        source_index=source_index,
                        sound_set=self.set,
                    )
                    scored[candidate.id] = (value, candidate)
                if len(scored) >= want * 2:
                    break
            if pid == PACK_ID and len(scored) >= want:
                break
        if not scored and errors:
            raise ProviderError("sfx", "unavailable", "; ".join(errors[:6]))
        ranked = sorted(scored.values(), key=lambda item: -item[0])
        return [candidate for _, candidate in ranked]


def make_handlers(
    chain: LlmChain,
    sources: MediaSources,
    cache_: SearchCache,
    http: httpx.AsyncClient,
    ffmpeg_dir: Path | None,
    pack: SfxPack | None = None,
) -> dict[str, Any]:
    async def fetch_sound(folder: Path, candidate: MediaCandidate) -> dict[str, Any]:
        if candidate.provider != PACK_ID:
            return await fetch_track(http, folder, candidate, ffmpeg_dir)
        if pack is None:
            raise ProviderError(PACK_ID, "unavailable", "the sound pack is not available")
        file = copy_sound(pack, folder, candidate)
        file["loudness_lufs"] = await asyncio.to_thread(
            measure_loudness, folder / file["path"], ffmpeg_dir
        )
        return file

    async def ambience(ctx: JobContext) -> dict[str, Any]:
        params = AmbienceParams(**ctx.params)
        count = len(params.scenes)
        ctx.progress(0.05, f"reading {count} scene(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, ambience_prompt(ctx.params)),
            AmbienceAnswer,
            temperature=0.3,
            max_tokens=1024,
        )
        items: list[Any] = answer.beds  # type: ignore[attr-defined]
        return {"beds": clean_beds(items, [s.id for s in params.scenes]), "provider": provider}

    async def spots(ctx: JobContext) -> dict[str, Any]:
        params = AmbienceParams(**ctx.params)
        ctx.progress(0.05, f"reading {len(params.scenes)} scene(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, spots_prompt(ctx.params)),
            SpotsAnswer,
            temperature=0.3,
            max_tokens=2048,
        )
        items: list[Any] = answer.spots  # type: ignore[attr-defined]
        return {"spots": clean_spots(items, [s.id for s in params.scenes]), "provider": provider}

    async def search(ctx: JobContext) -> dict[str, Any]:
        params = SearchParams(**ctx.params)
        folder = project_folder(params.directory)
        finder = SoundSearch(SceneSearch(sources, cache_), params.set, pack)
        if not finder.sources:
            if "freesound" in finder.search.skipped:
                raise ValueError(
                    "Freesound needs a free API key — open Settings → AI providers → Media sources"
                )
            raise ValueError("no sound source is enabled — open Settings → AI providers")
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        # A recording chosen for one kind is not chosen for another.
        used = {d["file"]["candidate_id"] for d in done.values() if d.get("file")}
        total = len(params.kinds)
        for index, need in enumerate(params.kinds):
            if need.kind in done:
                continue
            ctx.progress(index / total, f"{need.kind} ({index + 1}/{total})")
            item: dict[str, Any] = {"kind": need.kind, "candidates": [], "file": None}
            item["error"] = None
            try:
                ranked = await finder.find(need.kind, params.per_kind)
                avoid = set(need.avoid) | used
                order = [c for c in ranked if c.id not in avoid] + [
                    c for c in ranked if c.id in avoid
                ]
                item["candidates"] = [c.model_dump() for c in order[: params.per_kind]]
                if not ranked:
                    item["error"] = "nothing found"
                for candidate in order[:DOWNLOAD_TRIES]:
                    try:
                        item["file"] = await fetch_sound(folder, candidate)
                    except ProviderError as exc:
                        log.warning("Could not download %s: %s", candidate.id, exc)
                        item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
                        continue
                    item["error"] = None
                    used.add(candidate.id)
                    break
            except ProviderError as exc:
                item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
            ctx.check_cancelled()
            done[need.kind] = item
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} kind(s)")
        return {
            "items": [done[k.kind] for k in params.kinds],
            "skipped": finder.search.skipped,
            "failed": finder.search.failed,
        }

    async def download_one(ctx: JobContext) -> dict[str, Any]:
        params = DownloadParams(**ctx.params)
        folder = project_folder(params.directory)
        ctx.progress(0.1, params.candidate.provider)
        return await fetch_sound(folder, params.candidate)

    return {
        "sfx.ambience": ambience,
        "sfx.spots": spots,
        "sfx.search": search,
        "sfx.download": download_one,
    }


def register_sfx(
    queue: JobQueue,
    chain: LlmChain,
    sources: MediaSources,
    cache_dir: Path,
    http: httpx.AsyncClient,
    ffmpeg_dir: Path | None,
    pack: SfxPack | None = None,
) -> None:
    for kind, handler in make_handlers(
        chain, sources, SearchCache(cache_dir), http, ffmpeg_dir, pack
    ).items():
        queue.register(kind, handler, JobPool.CPU)
