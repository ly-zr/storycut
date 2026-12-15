"""Language versions of a video (stage 5): translation of the script and on-screen texts.

The interface submits `script.translate` with one chapter of the source version: its title and
paragraphs, each paragraph cut into parts where scenes change, so the translated scenes keep
their pictures (ADR 0063). The same job translates texts of motion graphics (`kind: texts`).
A glossary of names and terms, gathered from earlier chapters, keeps the translation
consistent; the answer brings the terms of this chapter. The web engine mirrors this module in
app/src/web/pipeline/translate.ts.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from .writing import language_name, messages

MAX_ITEMS = 200
MAX_PARTS = 40
MAX_PART_CHARS = 4000
MAX_TERMS = 300
MAX_TERM_CHARS = 80
MAX_NEW_TERMS = 100

WHAT = {
    "chapter": "one chapter of the voice-over script",
    "texts": "on-screen texts of motion graphics",
    "gist": "working texts of a video project (story, script, scene notes, search queries)",
}
STYLE = {
    "chapter": "The narrator reads this chapter aloud. Keep the meaning, the facts, the tone and "
    "the length: do not add, drop or explain anything. It must sound natural, not translated.",
    "texts": "These are short on-screen texts: dates, captions, labels, list items. Keep them as "
    "short as the original; line breaks stay line breaks.",
    "gist": "The author reads this only to understand the text in their own language. Translate "
    "faithfully and plainly, keep names and numbers, add no comments.",
}


class Term(BaseModel):
    model_config = ConfigDict(extra="ignore")

    source: str = Field(min_length=1, max_length=MAX_TERM_CHARS)
    target: str = Field(min_length=1, max_length=MAX_TERM_CHARS)


class Item(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_.:-]{1,64}$")
    parts: list[str] = Field(min_length=1, max_length=MAX_PARTS)

    @field_validator("parts")
    @classmethod
    def _parts(cls, value: list[str]) -> list[str]:
        if any(len(p) > MAX_PART_CHARS for p in value):
            raise ValueError(f"a part is longer than {MAX_PART_CHARS} characters")
        if not any(p.strip() for p in value):
            raise ValueError("an item has no text")
        return value


class TranslateParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    source_language: str
    language: str
    # "gist": "Show translation" for the author, into the interface language (not a version).
    kind: Literal["chapter", "texts", "gist"] = "chapter"
    context: str = ""
    title: str = ""
    glossary: list[Term] = Field(default_factory=list, max_length=MAX_TERMS)
    items: list[Item] = Field(min_length=1, max_length=MAX_ITEMS)

    @model_validator(mode="after")
    def _languages(self) -> TranslateParams:
        language_name(self.source_language)
        language_name(self.language)
        if self.source_language == self.language:
            raise ValueError("source and target languages are the same")
        return self


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _part(value: Any) -> str:
    """A translated part: spaces cleaned, line breaks of on-screen texts kept."""
    lines = [_clean(line) for line in str(value or "").replace("\r\n", "\n").split("\n")]
    return "\n".join(line for line in lines if line)


class AnswerItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = ""
    parts: list[str] = Field(default_factory=list)

    @field_validator("id", mode="before")
    @classmethod
    def _id(cls, value: Any) -> str:
        return _clean(value)

    @field_validator("parts", mode="before")
    @classmethod
    def _parts(cls, value: Any) -> list[str]:
        if isinstance(value, str):
            value = [value]
        if not isinstance(value, list):
            return []
        return [_part(v) for v in value if not isinstance(v, (dict, list))]


def answer_model(ids: list[str], titled: bool) -> type[BaseModel]:
    """The answer must translate every item (and the title, when there is one)."""
    expected = list(dict.fromkeys(ids))

    class Answer(BaseModel):
        model_config = ConfigDict(extra="ignore")

        title: str = ""
        items: list[AnswerItem] = Field(default_factory=list)
        terms: list[Any] = Field(default_factory=list)

        @field_validator("title", mode="before")
        @classmethod
        def _title(cls, value: Any) -> str:
            return _clean(value)

        @model_validator(mode="after")
        def _complete(self) -> Answer:
            got = {i.id for i in self.items if any(p for p in i.parts)}
            missing = [i for i in expected if i not in got]
            if missing:
                raise ValueError(f"items not translated: {', '.join(missing[:10])}")
            if titled and not self.title:
                raise ValueError("the title is not translated")
            return self

    return Answer


def glossary_text(terms: list[Term]) -> str:
    if not terms:
        return "  (none yet)"
    return "\n".join(f"  - {_clean(t.source)} → {_clean(t.target)}" for t in terms)


def translate_prompt(params: dict[str, Any]) -> str:
    p = TranslateParams(**params)
    title = _clean(p.title) if p.kind == "chapter" else ""
    items = [{"id": i.id, "parts": [_part(x) for x in i.parts]} for i in p.items]
    return render(
        "translate",
        what=WHAT[p.kind],
        source_name=language_name(p.source_language),
        language_name=language_name(p.language),
        context=_clean(p.context) or "(untitled)",
        style=STYLE[p.kind],
        glossary=glossary_text(p.glossary),
        title=f'\nChapter title: "{title}"\n' if title else "",
        title_hint="the translated chapter title" if title else "",
        items=json.dumps(items, ensure_ascii=False, indent=1),
    )


def clean_terms(raw: list[Any]) -> list[dict[str, str]]:
    """New terms of the answer: both sides given and short, each source once."""
    out: dict[str, dict[str, str]] = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        source, target = _clean(item.get("source")), _clean(item.get("target"))
        if not source or not target or len(source) > MAX_TERM_CHARS or len(target) > MAX_TERM_CHARS:
            continue
        out.setdefault(source.lower(), {"source": source, "target": target})
        if len(out) >= MAX_NEW_TERMS:
            break
    return list(out.values())


def translation_result(params: TranslateParams, answer: Any) -> dict[str, Any]:
    by_id: dict[str, list[str]] = {}
    for item in answer.items:
        # A later item with the same id replaces an earlier one, unless it is empty.
        if any(item.parts) or item.id not in by_id:
            by_id[item.id] = item.parts
    return {
        "kind": params.kind,
        "title": answer.title if params.kind == "chapter" and _clean(params.title) else "",
        "items": [{"id": i.id, "parts": by_id[i.id]} for i in params.items],
        "terms": clean_terms(answer.terms),
    }


def make_handlers(chain: LlmChain) -> dict[str, Any]:
    async def translate(ctx: JobContext) -> dict[str, Any]:
        params = TranslateParams(**ctx.params)
        chars = sum(len(p) for i in params.items for p in i.parts)
        ctx.progress(0.05, f"translating {len(params.items)} item(s)")
        titled = params.kind == "chapter" and bool(_clean(params.title))
        answer, provider = await generate_structured(
            chain,
            messages(params.language, translate_prompt(ctx.params)),
            answer_model([i.id for i in params.items], titled),
            temperature=0.3,
            max_tokens=max(4096, chars + 1024),
        )
        return {**translation_result(params, answer), "provider": provider}

    return {"script.translate": translate}


def register_translate(queue: JobQueue, chain: LlmChain) -> None:
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
