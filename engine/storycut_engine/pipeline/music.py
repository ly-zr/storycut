"""Step 9: background music chosen for every chapter (docs/audio.md#музыка, ADR 0033).

`music.plan` — the text model gives each chapter a mood and a musical style from the
catalogue (prompts/music_moods.json). `music.search` finds pieces for a chapter's mood in the
music sources (Wikimedia Commons recordings, Incompetech), ranks them, downloads enough of them
to cover the chapter and measures their loudness. `music.download` downloads another piece the
user picked. `music.generate` makes a piece for a chapter's mood with a local generator
(ACE-Step, ADR 0035), downloads it and measures it. `music.moments` reads the scenes of a
chapter and marks its climax (the music swells to it) and the line to be heard in silence
(ADR 0034). Jobs return results; the interface writes them into the chapters and lays the
music on the timeline (app/src/lib/music.ts). The web engine mirrors this module in
app/src/web/pipeline/music.ts (without generation: it needs a local server).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import subprocess
import uuid
from functools import cache
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..ffmpeg import find_tool
from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..models import ModelManager
from ..proc import NO_WINDOW
from ..prompts import render
from ..providers.base import ProviderError
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from ..providers.media import (
    MediaCandidate,
    MediaSources,
    SearchRequest,
    music_license_allowed,
)
from ..providers.music import GeneratedPiece, MusicGenerators
from .genres import music_line
from .media import SceneSearch, SearchCache, download
from .storyboard import SceneText
from .voice import project_folder
from .writing import Topic, language_name, messages, topic_block

log = logging.getLogger(__name__)

MOODS_PATH = Path(__file__).parent.parent / "prompts" / "music_moods.json"
MAX_CHAPTERS_PER_PLAN = 40
MAX_CHAPTERS_PER_SEARCH = 20
MAX_CHAPTER_TEXT = 4000
PER_CHAPTER = 8
SEARCH_LIMIT = 20
# Pieces laid one after another to cover a long chapter.
MAX_TRACKS = 4
# Neighbouring pieces overlap by this much (a crossfade), so each covers its length minus it.
CROSSFADE_US = 3_000_000
DEFAULT_MOOD = "calm"
DEFAULT_STYLE = "orchestral"
_ID = r"^[A-Za-z0-9_-]{1,64}$"
# Scenes of one chapter read by music.moments (a 20-minute chapter).
MAX_SCENES_PER_MOMENTS = 200
MOMENT_KINDS = ("swell", "pause")
MAX_ANCHOR = 80


@cache
def moods() -> dict[str, dict[str, Any]]:
    data = json.loads(MOODS_PATH.read_text("utf-8"))
    return {item["id"]: item for item in data["moods"]}


@cache
def styles() -> dict[str, dict[str, Any]]:
    data = json.loads(MOODS_PATH.read_text("utf-8"))
    return {item["id"]: item for item in data["styles"]}


def queries_for(source: str, mood: str, style: str) -> list[str]:
    """Search queries of a source for a mood in a style.

    A text query (Incompetech: words matched against moods and instruments) joins the mood's
    words with the style's; a list of queries (Wikimedia) of the style replaces the mood's.
    """
    m = moods().get(mood) or moods()[DEFAULT_MOOD]
    s = styles().get(style) or styles()[DEFAULT_STYLE]
    own, extra = m.get(source), s.get(source)
    if isinstance(own, str) or isinstance(extra, str):
        words = " ".join(w for w in (own, extra) if isinstance(w, str))
        return [words] if words else []
    if isinstance(extra, list):
        return [str(q) for q in extra]
    return [str(q) for q in own] if isinstance(own, list) else []


def caption_for(mood: str, style: str) -> str:
    """The text a music generator gets for a mood in a style (`ace_step` of music_moods.json)."""
    m = moods().get(mood) or moods()[DEFAULT_MOOD]
    s = styles().get(style) or styles()[DEFAULT_STYLE]
    parts = [s.get("ace_step"), m.get("ace_step"), "instrumental, no vocals"]
    return ", ".join(str(p) for p in parts if p)


# -- music.plan -------------------------------------------------------------------------------
class ChapterText(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=_ID)
    title: str = ""
    # The interface sends the beginning of the chapter's text.
    text: str = Field("", max_length=MAX_CHAPTER_TEXT)


class PlanParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    style: str = "dramatic"
    chapters: list[ChapterText] = Field(min_length=1, max_length=MAX_CHAPTERS_PER_PLAN)


class PlanAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    chapters: list[Any] = Field(default_factory=list)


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


def _choice(value: Any, known: dict[str, Any]) -> str:
    key = _clean(value).lower().replace(" ", "_").replace("-", "_")
    return key if key in known else ""


def clean_plan(items: list[Any], chapter_ids: list[str]) -> list[dict[str, str]]:
    """A mood and a style for every chapter, in order; what the model missed gets defaults.

    A chapter without a style takes the first style the model gave (one style per video).
    """
    given: dict[int, tuple[str, str]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        number = _number(item.get("chapter"))
        if not 1 <= number <= len(chapter_ids) or number in given:
            continue
        given[number] = (_choice(item.get("mood"), moods()), _choice(item.get("style"), styles()))
    first_style = next((s for _, s in (given[n] for n in sorted(given)) if s), DEFAULT_STYLE)
    out = []
    for number, chapter_id in enumerate(chapter_ids, start=1):
        mood, style = given.get(number, ("", ""))
        out.append(
            {"chapter_id": chapter_id, "mood": mood or DEFAULT_MOOD, "style": style or first_style}
        )
    return out


def _catalog_lines(items: dict[str, dict[str, Any]]) -> str:
    return "\n".join(f"- {item['id']} — {item['use']}" for item in items.values())


def plan_prompt(params: dict[str, Any]) -> str:
    p = PlanParams(**params)
    chapters = "\n".join(
        f"{index + 1}. {_clean(c.title) or '(untitled)'}: {_clean(c.text)}"
        for index, c in enumerate(p.chapters)
    )
    return render(
        "music",
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        genre_music=music_line(p.genre),
        chapters=chapters,
        moods=_catalog_lines(moods()),
        styles=_catalog_lines(styles()),
        language_name=language_name(p.language),
    )


# -- music.moments ----------------------------------------------------------------------------
class MomentsParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    style: str = "dramatic"
    chapter_title: str = ""
    scenes: list[SceneText] = Field(min_length=1, max_length=MAX_SCENES_PER_MOMENTS)


class MomentsAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    moments: list[Any] = Field(default_factory=list)


def clean_moments(items: list[Any], scene_ids: list[str]) -> list[dict[str, str]]:
    """At most one swell and one pause, in different scenes, in scene order."""
    chosen: dict[str, tuple[int, str]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = _clean(item.get("kind")).lower()
        number = _number(item.get("scene"))
        if kind not in MOMENT_KINDS or kind in chosen or not 1 <= number <= len(scene_ids):
            continue
        if any(n == number for n, _ in chosen.values()):
            continue
        chosen[kind] = (number, _clean(item.get("anchor"))[:MAX_ANCHOR])
    ordered = sorted(chosen.items(), key=lambda kv: (kv[1][0], kv[0]))
    return [
        {"scene_id": scene_ids[number - 1], "kind": kind, "anchor": anchor}
        for kind, (number, anchor) in ordered
    ]


def moments_prompt(params: dict[str, Any]) -> str:
    p = MomentsParams(**params)
    scenes = "\n".join(f"{index + 1}. {_clean(s.text)}" for index, s in enumerate(p.scenes))
    return render(
        "music_moments",
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        chapter_title=_clean(p.chapter_title),
        count=len(p.scenes),
        scenes=scenes,
    )


# -- loudness ---------------------------------------------------------------------------------
_INTEGRATED = re.compile(r"I:\s+(-?\d+(?:\.\d+)?) LUFS")


def parse_loudness(log_text: str) -> float | None:
    """Integrated loudness from the summary of FFmpeg's ebur128 filter (the last 'I:')."""
    found = _INTEGRATED.findall(log_text)
    if not found:
        return None
    value = float(found[-1])
    return value if value > -70 else None


def measure_loudness(path: Path, ffmpeg_dir: Path | None) -> float | None:
    """Integrated loudness (LUFS, ITU-R BS.1770) of a file; None without FFmpeg or on error."""
    ffmpeg = find_tool("ffmpeg", ffmpeg_dir)
    if ffmpeg is None:
        return None
    command = [str(ffmpeg), "-hide_banner", "-nostats", "-i", str(path)]
    command += ["-filter_complex", "ebur128=framelog=quiet", "-f", "null", "-"]
    try:
        done = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        log.warning("Could not measure the loudness of %s: %s", path.name, exc)
        return None
    return parse_loudness(done.stderr)


# -- music.search -----------------------------------------------------------------------------
class ChapterNeed(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=_ID)
    mood: str = DEFAULT_MOOD
    style: str = DEFAULT_STYLE
    duration_us: int = Field(0, ge=0)
    # Candidate ids not to choose (used by other chapters).
    avoid: list[str] = Field(default_factory=list, max_length=500)


class SearchParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    chapters: list[ChapterNeed] = Field(min_length=1, max_length=MAX_CHAPTERS_PER_SEARCH)
    per_chapter: int = Field(PER_CHAPTER, ge=1, le=24)


class DownloadParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    candidate: MediaCandidate


class GenerateParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    chapter_id: str = Field(pattern=_ID)
    mood: str = DEFAULT_MOOD
    style: str = DEFAULT_STYLE
    duration_us: int = Field(0, ge=0)
    # The same seed makes the same piece again; none — a new one.
    seed: int | None = Field(None, ge=0, le=2**31 - 1)


# A generated piece covers its chapter, within these bounds; a longer chapter repeats it.
MIN_GENERATED_US = 30_000_000
MAX_GENERATED_US = 300_000_000
GENERATED_FALLBACK_US = 120_000_000


def generated_length_us(need_us: int) -> int:
    """How long a piece for a chapter of `need_us` is made: the chapter and both crossfades."""
    if need_us <= 0:
        return GENERATED_FALLBACK_US
    return max(MIN_GENERATED_US, min(MAX_GENERATED_US, need_us + 2 * CROSSFADE_US))


def generated_candidate(
    piece: GeneratedPiece, provider_id: str, mood: str, style: str
) -> MediaCandidate:
    """A generated piece as a candidate of the chapter: no author, free to use (ADR 0035)."""
    return MediaCandidate(
        id=f"{provider_id}:{uuid.uuid4().hex[:12]}",
        provider=provider_id,
        kind="audio",
        title=" · ".join(["ACE-Step", mood, style, *([str(piece.seed)] if piece.seed else [])]),
        page_url="",
        thumb_url="",
        download_url=piece.download_url,
        width=0,
        height=0,
        duration_us=round(piece.duration_s * 1_000_000),
        author="",
        license="Generated",
        license_url=None,
        attribution="",
        tags=[mood, style],
        prompt=piece.caption,
        seed=piece.seed,
        model=piece.model,
    )


def score(candidate: MediaCandidate, *, query_index: int, source_index: int, need_us: int) -> float:
    """Higher is better: relevance, then public domain (fewer Content ID claims) and length."""
    value = -0.5 * candidate.rank - 3.0 * query_index - 1.5 * source_index
    if candidate.license in ("PD", "CC0"):
        value += 2
    length = candidate.duration_us or 0
    if length >= 120_000_000:
        value += 2
    if need_us and length >= need_us:
        value += 1
    return value


def pick(ranked: list[MediaCandidate], need_us: int, avoid: set[str]) -> list[MediaCandidate]:
    """Pieces to lay one after another until the chapter is covered (at most MAX_TRACKS).

    Pieces not in `avoid` go first; a chapter gets pieces of other chapters only when its
    own run out.
    """
    order = [c for c in ranked if c.id not in avoid] + [c for c in ranked if c.id in avoid]
    chosen: list[MediaCandidate] = []
    covered = 0
    for candidate in order:
        if chosen and covered >= need_us:
            break
        if len(chosen) >= MAX_TRACKS:
            break
        chosen.append(candidate)
        covered += max(0, (candidate.duration_us or 0) - CROSSFADE_US)
    return chosen


class MusicSearch:
    """Finds and ranks pieces for a mood in the music sources."""

    def __init__(self, search: SceneSearch) -> None:
        self.search = search
        self.sources = [(p, k) for p, k in search.sources if "audio" in p.kinds]

    async def find(self, need: ChapterNeed, want: int) -> list[MediaCandidate]:
        scored: dict[str, tuple[float, MediaCandidate]] = {}
        errors: list[str] = []
        for source_index, (provider, key) in enumerate(self.sources):
            pid = provider.info.id
            if pid in self.search.failed:
                continue
            for query_index, query in enumerate(queries_for(pid, need.mood, need.style)):
                request = SearchRequest(query=query, kind="audio", limit=SEARCH_LIMIT)
                try:
                    found = await self.search.ask(provider, key, request)
                except ProviderError as exc:
                    errors.append(f"{pid}: {exc.kind} ({exc.message[:120]})")
                    break
                for candidate in found:
                    if candidate.id in scored or not music_license_allowed(candidate.license):
                        continue
                    value = score(
                        candidate,
                        query_index=query_index,
                        source_index=source_index,
                        need_us=need.duration_us,
                    )
                    scored[candidate.id] = (value, candidate)
                if len(scored) >= want * 2:
                    break
        if not scored and errors:
            raise ProviderError("music", "unavailable", "; ".join(errors[:6]))
        ranked = sorted(scored.values(), key=lambda item: -item[0])
        return [candidate for _, candidate in ranked]


async def fetch_track(
    http: httpx.AsyncClient, folder: Path, candidate: MediaCandidate, ffmpeg_dir: Path | None
) -> dict[str, Any]:
    """Downloads a piece (once) and returns its asset fields with its loudness."""
    file = await download(http, folder, candidate)
    file["loudness_lufs"] = await asyncio.to_thread(
        measure_loudness, folder / file["path"], ffmpeg_dir
    )
    return file


def make_handlers(
    chain: LlmChain,
    sources: MediaSources,
    cache_: SearchCache,
    http: httpx.AsyncClient,
    ffmpeg_dir: Path | None,
    generators: MusicGenerators | None = None,
    models: ModelManager | None = None,
) -> dict[str, Any]:
    async def plan(ctx: JobContext) -> dict[str, Any]:
        params = PlanParams(**ctx.params)
        count = len(params.chapters)
        ctx.progress(0.05, f"reading {count} chapter(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, plan_prompt(ctx.params)),
            PlanAnswer,
            temperature=0.4,
            max_tokens=max(1024, count * 60),
        )
        items: list[Any] = answer.chapters  # type: ignore[attr-defined]
        return {
            "chapters": clean_plan(items, [c.id for c in params.chapters]),
            "provider": provider,
        }

    async def find_moments(ctx: JobContext) -> dict[str, Any]:
        params = MomentsParams(**ctx.params)
        count = len(params.scenes)
        ctx.progress(0.05, f"reading {count} scene(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, moments_prompt(ctx.params)),
            MomentsAnswer,
            temperature=0.3,
            max_tokens=1024,
        )
        items: list[Any] = answer.moments  # type: ignore[attr-defined]
        return {
            "moments": clean_moments(items, [s.id for s in params.scenes]),
            "provider": provider,
        }

    async def search(ctx: JobContext) -> dict[str, Any]:
        params = SearchParams(**ctx.params)
        folder = project_folder(params.directory)
        finder = MusicSearch(SceneSearch(sources, cache_))
        if not finder.sources:
            raise ValueError("no music source is enabled — open Settings → AI providers")
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        # Pieces chosen earlier in this job are not repeated in the following chapters.
        used = {t["candidate_id"] for d in done.values() for t in d.get("tracks", [])}
        total = len(params.chapters)
        for index, need in enumerate(params.chapters):
            if need.id in done:
                continue
            ctx.progress(index / total, f"chapter {index + 1}/{total}")
            item: dict[str, Any] = {"id": need.id, "candidates": [], "tracks": [], "error": None}
            try:
                ranked = await finder.find(need, params.per_chapter)
                avoid = set(need.avoid) | used
                chosen = pick(ranked, need.duration_us, avoid)
                shown = chosen + [c for c in ranked if c not in chosen]
                item["candidates"] = [
                    c.model_dump() for c in shown[: max(params.per_chapter, len(chosen))]
                ]
                if not ranked:
                    item["error"] = "nothing found"
                for candidate in chosen:
                    try:
                        track = await fetch_track(http, folder, candidate, ffmpeg_dir)
                    except ProviderError as exc:
                        log.warning("Could not download %s: %s", candidate.id, exc)
                        item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
                        continue
                    item["tracks"].append(track)
                    used.add(candidate.id)
                    ctx.check_cancelled()
                if item["tracks"]:
                    item["error"] = None
            except ProviderError as exc:
                item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
            ctx.check_cancelled()
            done[need.id] = item
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} chapter(s)")
        return {
            "items": [done[c.id] for c in params.chapters],
            "skipped": finder.search.skipped,
            "failed": finder.search.failed,
        }

    async def download_one(ctx: JobContext) -> dict[str, Any]:
        params = DownloadParams(**ctx.params)
        folder = project_folder(params.directory)
        ctx.progress(0.1, params.candidate.provider)
        return await fetch_track(http, folder, params.candidate, ffmpeg_dir)

    async def generate(ctx: JobContext) -> dict[str, Any]:
        params = GenerateParams(**ctx.params)
        folder = project_folder(params.directory)
        active = generators.active() if generators else None
        if active is None:
            raise ValueError(
                "no music generator is enabled — open Settings → AI providers → Music generation"
            )
        provider, options = active
        if models is not None:
            # The generator runs in its own process: free the VRAM our idle models hold.
            await models.unload_all()
        caption = caption_for(params.mood, params.style)
        ctx.progress(0.02, provider.info.name)

        def progress(part: float, message: str) -> None:
            ctx.check_cancelled()
            ctx.progress(0.02 + 0.88 * part, message)

        piece = await provider.generate(
            caption,
            generated_length_us(params.duration_us) / 1_000_000,
            seed=params.seed,
            options=options,
            progress=progress,
        )
        ctx.check_cancelled()
        ctx.progress(0.92, "download")
        candidate = generated_candidate(piece, provider.info.id, params.mood, params.style)
        file = await fetch_track(http, folder, candidate, ffmpeg_dir)
        return {"candidate": candidate.model_dump(), "file": file}

    return {
        "music.plan": plan,
        "music.moments": find_moments,
        "music.search": search,
        "music.download": download_one,
        "music.generate": generate,
    }


def register_music(
    queue: JobQueue,
    chain: LlmChain,
    sources: MediaSources,
    cache_dir: Path,
    http: httpx.AsyncClient,
    ffmpeg_dir: Path | None,
    generators: MusicGenerators | None = None,
    models: ModelManager | None = None,
) -> None:
    handlers = make_handlers(
        chain, sources, SearchCache(cache_dir), http, ffmpeg_dir, generators, models
    )
    for kind, handler in handlers.items():
        # Generation holds the GPU: one job at a time, like the other heavy models.
        pool = JobPool.GPU if kind == "music.generate" else JobPool.CPU
        queue.register(kind, handler, pool)
