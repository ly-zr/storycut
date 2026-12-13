"""Moments of a long video for Shorts (ADR 0088).

`shorts.pick` reads the scenes of the long video — their words and times on its timeline — and
asks the LLM for moments that make a Short on their own: runs of whole scenes with a hook at
the start and a complete thought. The interface cuts the Shorts from the answer
(app/src/lib/shortCuts.ts). The web engine mirrors this module in
app/src/web/pipeline/shorts.ts: same params, prompt and result.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from .writing import Topic, language_name, messages, topic_block

MAX_PICKS = 10
MAX_SCENES = 900
MAX_SCENE_TEXT = 400
MAX_TITLE = 100
MAX_DESCRIPTION = 500
MAX_HASHTAGS = 8
MAX_HASHTAG = 40


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def clock(us: int) -> str:
    """m:ss of a time on the timeline."""
    seconds = max(0, us) // 1_000_000
    return f"{seconds // 60}:{seconds % 60:02d}"


def tenths(us: int) -> str:
    """Seconds with one decimal, rounded half up (the same in the web engine)."""
    t = (max(0, us) + 50_000) // 100_000
    return f"{t // 10}.{t % 10}"


class PickScene(BaseModel):
    model_config = ConfigDict(extra="ignore")

    text: str = ""
    start_us: int = Field(ge=0)
    end_us: int = Field(ge=0)


class Span(BaseModel):
    model_config = ConfigDict(extra="ignore")

    start_us: int = Field(ge=0)
    end_us: int = Field(ge=0)


class PickParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str
    title: str = ""
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    genre: str = "documentary"
    count: int = Field(3, ge=1, le=MAX_PICKS)
    max_s: int = Field(60, ge=15, le=90)
    scenes: list[PickScene] = Field(min_length=1, max_length=MAX_SCENES)
    taken: list[Span] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def _language(self) -> PickParams:
        language_name(self.language)
        return self


class Pick(BaseModel):
    model_config = ConfigDict(extra="ignore")

    first: int
    last: int
    title: str = ""
    description: str = ""
    hashtags: list[str] = Field(default_factory=list)

    @field_validator("title", mode="before")
    @classmethod
    def _title(cls, value: Any) -> str:
        return _clean(value)[:MAX_TITLE]

    @field_validator("description", mode="before")
    @classmethod
    def _description(cls, value: Any) -> str:
        return _clean(value)[:MAX_DESCRIPTION]

    @field_validator("hashtags", mode="before")
    @classmethod
    def _hashtags(cls, value: Any) -> list[str]:
        if isinstance(value, str):
            value = value.split()
        if not isinstance(value, list):
            return []
        out: dict[str, str] = {}
        for item in value:
            if isinstance(item, (dict, list)):
                continue
            tag = "".join(_clean(item).lstrip("#").split())
            if tag and len(tag) <= MAX_HASHTAG and tag.lower() not in out:
                out[tag.lower()] = tag
        return list(out.values())[:MAX_HASHTAGS]


class PickAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    shorts: list[Pick] = Field(default_factory=list)


def pick_prompt(params: dict[str, Any]) -> str:
    p = PickParams(**params)
    scenes = "\n".join(
        f"{i + 1}. [{clock(s.start_us)}, {tenths(s.end_us - s.start_us)} s] "
        f"{_clean(s.text)[:MAX_SCENE_TEXT]}"
        for i, s in enumerate(p.scenes)
    )
    taken = ""
    if p.taken:
        spans = ", ".join(f"{clock(t.start_us)}–{clock(t.end_us)}" for t in p.taken)  # noqa: RUF001
        taken = f"\n- these parts are Shorts already, choose other ones: {spans}."
    return render(
        "shorts_pick",
        language_name=language_name(p.language),
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        scenes=scenes,
        count=p.count,
        min_s=p.max_s // 2,
        max_s=p.max_s,
        taken=taken,
    )


def checked_picks(answer: PickAnswer, scene_count: int, count: int) -> list[dict[str, Any]]:
    """Picks with scene numbers inside the video, counted from 0; at least one is expected."""
    out: list[dict[str, Any]] = []
    for pick in answer.shorts:
        first, last = sorted((pick.first, pick.last))
        if first < 1 or last > scene_count:
            continue
        out.append({**pick.model_dump(), "first": first - 1, "last": last - 1})
    if not out:
        raise ValueError("no moment with scene numbers of the video")
    return out[:count]


def make_handlers(chain: LlmChain) -> dict[str, Any]:
    async def pick(ctx: JobContext) -> dict[str, Any]:
        params = PickParams(**ctx.params)
        ctx.progress(0.05, "reading")
        scene_count = len(params.scenes)
        answer, provider = await generate_structured(
            chain,
            messages(params.language, pick_prompt(ctx.params)),
            PickAnswer,
            temperature=0.7,
            max_tokens=4096,
        )
        return {"shorts": checked_picks(answer, scene_count, params.count), "provider": provider}

    return {"shorts.pick": pick}


def register_shorts(queue: JobQueue, chain: LlmChain) -> None:
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
