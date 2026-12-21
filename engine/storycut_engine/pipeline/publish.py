"""YouTube package of a video (stage 5): titles, description, tags and thumbnail texts.

`publish.youtube` reads the chapter titles and the start of each chapter's text and asks the
LLM for the parts of the YouTube page that need writing. Timecodes of chapters, the list of
sources and the attributions of assets are not written by the LLM: the interface adds them
from the project (app/src/lib/youtube.ts, ADR 0065). The web engine mirrors this module in
app/src/web/pipeline/publish.ts.
"""

from __future__ import annotations

import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from .writing import Topic, language_name, messages, topic_block

MAX_CHAPTERS = 60
MAX_CHAPTER_TEXT = 1500
TITLE_COUNT = 5
TAG_COUNT = 15
THUMBNAIL_COUNT = 3
DESCRIPTION_CHARS = 1000
# Hard limits of what the answer may bring (YouTube: title 100, tag 100, description 5000).
MAX_TITLE = 100
MAX_TAG = 60
MAX_THUMBNAIL_TEXT = 60
MAX_DESCRIPTION = 3000


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _plain(text: str) -> str:
    """YouTube refuses "<" and ">" in titles, descriptions and tags."""
    return text.replace("<", "").replace(">", "")


def clean_description(value: Any) -> str:
    """Paragraphs kept, spaces inside them cleaned, cut to the hard limit."""
    text = _plain(str(value or "").replace("\r\n", "\n"))
    paragraphs = [_clean(p) for p in re.split(r"\n\s*\n", text)]
    return "\n\n".join(p for p in paragraphs if p)[:MAX_DESCRIPTION].strip()


def _unique(values: list[str], limit: int) -> list[str]:
    out: dict[str, str] = {}
    for value in values:
        if value and value.lower() not in out:
            out[value.lower()] = value
    return list(out.values())[:limit]


def _texts(value: Any, max_chars: int) -> list[str]:
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        if isinstance(item, (dict, list)):
            continue
        text = _plain(_clean(item))
        if text and len(text) <= max_chars:
            out.append(text)
    return out


class ChapterText(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str = ""
    text: str = ""


class YoutubeParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    duration_us: int = Field(0, ge=0)
    chapters: list[ChapterText] = Field(min_length=1, max_length=MAX_CHAPTERS)

    @model_validator(mode="after")
    def _language(self) -> YoutubeParams:
        language_name(self.language)
        return self


class YoutubeAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    titles: list[str] = Field(default_factory=list)
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    thumbnail_texts: list[str] = Field(default_factory=list)

    @field_validator("titles", mode="before")
    @classmethod
    def _titles(cls, value: Any) -> list[str]:
        return _unique(_texts(value, MAX_TITLE), TITLE_COUNT)

    @field_validator("description", mode="before")
    @classmethod
    def _description(cls, value: Any) -> str:
        return clean_description(value)

    @field_validator("tags", mode="before")
    @classmethod
    def _tags(cls, value: Any) -> list[str]:
        tags = [t.lstrip("#").strip() for t in _texts(value, MAX_TAG)]
        return _unique([_clean(t.replace(",", " ")) for t in tags], TAG_COUNT * 2)

    @field_validator("thumbnail_texts", mode="before")
    @classmethod
    def _thumbnails(cls, value: Any) -> list[str]:
        return _unique(_texts(value, MAX_THUMBNAIL_TEXT), THUMBNAIL_COUNT)

    @model_validator(mode="after")
    def _complete(self) -> YoutubeAnswer:
        if len(self.titles) < 3:
            raise ValueError("at least 3 different titles are expected")
        if not self.description:
            raise ValueError("the description is empty")
        if not self.tags:
            raise ValueError("no tags")
        return self


def duration_text(duration_us: int) -> str:
    # Integer math, the same in the web engine (Python's round() rounds half to even).
    minutes = max(1, (duration_us + 30_000_000) // 60_000_000)
    return f"about {minutes} minute{'s' if minutes != 1 else ''}"


def youtube_prompt(params: dict[str, Any]) -> str:
    p = YoutubeParams(**params)
    chapters = "\n".join(
        f"{index + 1}. {_clean(c.title) or '(untitled)'}: {_clean(c.text)[:MAX_CHAPTER_TEXT]}"
        for index, c in enumerate(p.chapters)
    )
    return render(
        "youtube",
        language_name=language_name(p.language),
        topic=topic_block(Topic(**p.topic)),
        title=_clean(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        duration=duration_text(p.duration_us) if p.duration_us else "unknown length",
        chapters=chapters,
        title_count=TITLE_COUNT,
        description_chars=DESCRIPTION_CHARS,
        tag_count=TAG_COUNT,
        thumbnail_count=THUMBNAIL_COUNT,
    )


def make_handlers(chain: LlmChain) -> dict[str, Any]:
    async def youtube(ctx: JobContext) -> dict[str, Any]:
        params = YoutubeParams(**ctx.params)
        ctx.progress(0.05, "writing")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, youtube_prompt(ctx.params)),
            YoutubeAnswer,
            temperature=0.8,
            max_tokens=4096,
        )
        return {**answer.model_dump(), "provider": provider}

    return {"publish.youtube": youtube}


def register_publish(queue: JobQueue, chain: LlmChain) -> None:
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
