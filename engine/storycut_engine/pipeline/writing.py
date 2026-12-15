"""Steps 1-4: topics, story concepts, script by chapters, rewriting fragments.

Every function is a job handler. Jobs return results; the interface writes them into the
project (the project file stays the single source of truth and has one writer).
The web engine mirrors this module in app/src/web/pipeline/writing.ts.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain, Message
from ..providers.llm.structured import generate_structured, manual_prompt_text, parse_manual
from .genres import genre, script_lines

LANGUAGE_NAMES = {"en": "English", "ru": "Russian", "es": "Spanish", "de": "German"}
WORDS_PER_MINUTE = {"slow": 120, "medium": 145, "fast": 165}


# -- data -----------------------------------------------------------------------------------
class Topic(BaseModel):
    title: str = Field(min_length=1)
    summary: str = ""
    hook: str = ""
    visual_richness: int = 3

    @field_validator("visual_richness", mode="before")
    @classmethod
    def _clamp(cls, value: Any) -> int:
        try:
            return min(5, max(1, round(float(value))))
        except (TypeError, ValueError):
            return 3


class Narration(BaseModel):
    genre: str = "documentary"
    style: str = "dramatic"
    mood: str = "epic"
    pace: Literal["slow", "medium", "fast"] = "medium"
    audience: str = "general"
    duration_min: int = Field(20, ge=1, le=120)
    # A YouTube Short (ADR 0087): its length is counted in seconds.
    format: Literal["long", "short"] = "long"
    duration_s: int = Field(45, ge=15, le=90)
    # The narrator's real speech rate (words per minute at the chosen speed), measured from
    # the voice; when given it replaces the rate of `pace` (older projects have none).
    words_per_minute: int | None = Field(None, ge=60, le=260)


class ConceptChapter(BaseModel):
    title: str = Field(min_length=1)
    beats: list[str] = Field(default_factory=list)


class Concept(BaseModel):
    title: str = Field(min_length=1)
    logline: str = ""
    angle: str = ""
    chapters: list[ConceptChapter] = Field(min_length=1, max_length=20)


class TopicsAnswer(BaseModel):
    topics: list[Topic] = Field(min_length=1)


class ConceptsAnswer(BaseModel):
    concepts: list[Concept] = Field(min_length=1)


class ConceptAnswer(BaseModel):
    concept: Concept


class ChapterAnswer(BaseModel):
    paragraphs: list[str] = Field(min_length=1)

    @field_validator("paragraphs")
    @classmethod
    def _clean(cls, value: list[str]) -> list[str]:
        cleaned = [p.strip() for p in value if p.strip()]
        if not cleaned:
            raise ValueError("no paragraphs")
        return cleaned


class ExtendChapterAnswer(ChapterAnswer):
    """A new chapter inserted to reach the planned duration ("extend to duration")."""

    title: str = Field(min_length=1)
    beats: list[str] = Field(default_factory=list)


class RewriteAnswer(BaseModel):
    text: str = Field(min_length=1)


REWRITE_TASKS = {
    "rewrite": "Rewrite the fragment in other words, keeping its meaning and length.",
    "shorten": "Make the fragment about a third shorter without losing key facts.",
    "strengthen": "Make the fragment more gripping: stronger verbs, concrete details, tension.",
    "simplify": "Make the fragment simpler and clearer for a broad audience.",
    "dramatize": "Make the fragment more dramatic and emotional, without inventing facts.",
}


# -- shared helpers (same results as app/src/web/pipeline/writing.ts) -----------------------
def words_per_minute(narration: Narration) -> int:
    return narration.words_per_minute or WORDS_PER_MINUTE[narration.pace]


def rate_line(narration: Narration) -> str:
    if narration.words_per_minute:
        return (
            f"- speech rate: ~{narration.words_per_minute} words per minute (the narrator's voice)"
        )
    return f"- pace: {narration.pace} (~{words_per_minute(narration)} words per minute)"


def target_words(narration: Narration) -> int:
    if narration.format == "short":
        return narration.duration_s * words_per_minute(narration) // 60
    return narration.duration_min * words_per_minute(narration)


SHORT_LINES = [
    "- format: YouTube Short, vertical 9:16, one continuous piece without chapters",
    "- the very first sentence is the hook: a surprising fact or question, no greeting or intro",
    "- every sentence adds something new; short sentences, no filler",
    "- the last sentence leads back into the first one, so the video loops",
]

SHORT_POSITION = (
    "This is the whole Short: open with the hook in the first sentence, keep every sentence "
    "short and new, and let the last sentence lead back into the first so the video loops."
)


def chapter_range(narration: Narration) -> tuple[int, int]:
    if narration.format == "short":
        return 1, 1
    # Integer math only, so the web engine gets the same numbers (no rounding differences).
    n = min(12, max(3, (narration.duration_min + 2) // 5))
    return max(3, n - 1), min(12, n + 1)


def duration_line(narration: Narration) -> str:
    words = target_words(narration)
    if narration.format == "short":
        return f"- duration: {narration.duration_s} seconds (~{words} words)"
    return f"- duration: {narration.duration_min} minutes (~{words} words)"


def short_lines(narration: Narration) -> list[str]:
    """A Short's rules, then the structure of a Shorts genre (ADR 0088); long genres add nothing."""
    template = genre(narration.genre)
    extra = script_lines(narration.genre) if template and template.get("format") == "short" else []
    return [*SHORT_LINES, *extra]


def narration_block(narration: Narration) -> str:
    return "\n".join(
        [
            f"- genre: {narration.genre.replace('_', ' ')}",
            f"- style: {narration.style.replace('_', ' ')}",
            f"- mood: {narration.mood.replace('_', ' ')}",
            rate_line(narration),
            f"- audience: {narration.audience.replace('_', ' ')}",
            duration_line(narration),
            *(
                short_lines(narration)
                if narration.format == "short"
                else script_lines(narration.genre)
            ),
        ]
    )


def topic_block(topic: Topic) -> str:
    parts = [topic.title]
    if topic.summary:
        parts.append(topic.summary)
    if topic.hook:
        parts.append(f"Hook: {topic.hook}")
    return " — ".join(parts)


def concept_json(concept: Concept) -> str:
    return json.dumps(concept.model_dump(), ensure_ascii=False, indent=1)


def messages(language: str, prompt: str) -> list[Message]:
    return [
        {"role": "system", "content": render("system", language_name=language_name(language))},
        {"role": "user", "content": prompt},
    ]


def language_name(language: str) -> str:
    if language not in LANGUAGE_NAMES:
        raise ValueError(f"unsupported language: {language}")
    return LANGUAGE_NAMES[language]


# -- prompts --------------------------------------------------------------------------------
def topics_prompt(params: dict[str, Any]) -> str:
    query = str(params.get("query", "")).strip()
    if not query:
        raise ValueError("query is empty")
    count = min(15, max(3, int(params.get("count", 12))))
    avoid = [str(t) for t in params.get("avoid", [])][:60]
    similar = params.get("similar_to")
    return render(
        "topics",
        query=query,
        count=count,
        similar_to=(
            "Make the topics close to this one in subject and spirit: "
            f"{topic_block(Topic(**similar))}\n"
            if similar
            else ""
        ),
        avoid=(
            "Do not repeat these already suggested topics: " + "; ".join(avoid) + "\n"
            if avoid
            else ""
        ),
    )


def concepts_prompt(params: dict[str, Any]) -> str:
    narration = Narration(**params.get("narration", {}))
    low, high = chapter_range(narration)
    return render(
        "concepts",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        count=min(6, max(1, int(params.get("count", 5)))),
        min_chapters=low,
        max_chapters=high,
    )


def refine_prompt(params: dict[str, Any]) -> str:
    narration = Narration(**params.get("narration", {}))
    low, high = chapter_range(narration)
    instruction = str(params.get("instruction", "")).strip()
    if not instruction:
        raise ValueError("instruction is empty")
    return render(
        "refine_concept",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        concept=concept_json(Concept(**params["concept"])),
        instruction=instruction,
        min_chapters=low,
        max_chapters=high,
    )


def merge_prompt(params: dict[str, Any]) -> str:
    narration = Narration(**params.get("narration", {}))
    low, high = chapter_range(narration)
    a, b = (Concept(**c) for c in params["concepts"][:2])
    return render(
        "merge_concepts",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        concept_a=concept_json(a),
        concept_b=concept_json(b),
        min_chapters=low,
        max_chapters=high,
    )


def chapter_prompt(params: dict[str, Any]) -> tuple[str, int]:
    narration = Narration(**params.get("narration", {}))
    concept = Concept(**params["concept"])
    index = int(params["chapter_index"])
    if not 0 <= index < len(concept.chapters):
        raise ValueError(f"chapter_index {index} is out of range")
    chapter = concept.chapters[index]
    total = len(concept.chapters)
    words = max(80, target_words(narration) // total)
    if narration.format == "short":
        words = max(30, target_words(narration))
        position = SHORT_POSITION
    elif index == 0:
        position = (
            "This is the opening: hook the viewer in the first 2-3 sentences (within 30 seconds) "
            "with the most intriguing question or moment, then promise what the video will reveal."
        )
    elif index == total - 1:
        position = (
            "This is the final chapter: resolve the open questions, give the payoff and a short "
            "memorable ending."
        )
    else:
        position = (
            "End the chapter with a mini-climax or an open question that leads to the next one."
        )
    previous = str(params.get("previous_ending", "")).strip()
    outline = "\n".join(
        f"{i + 1}. {c.title}: " + "; ".join(c.beats) for i, c in enumerate(concept.chapters)
    )
    prompt = render(
        "chapter",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        title=concept.title,
        logline=concept.logline,
        angle=concept.angle,
        outline=outline,
        number=index + 1,
        total=total,
        chapter_title=chapter.title,
        beats="\n".join(f"- {b}" for b in chapter.beats) or "- (free)",
        target_words=words,
        wpm=words_per_minute(narration),
        position=position,
        previous=(
            f'The previous chapter ends with:\n"""\n{previous[-1500:]}\n"""\n' if previous else ""
        ),
    )
    return prompt, words


EXTEND_PARAGRAPHS_ANSWER = '{"paragraphs": ["first new paragraph", "..."]}'
EXTEND_CHAPTER_ANSWER = (
    '{"title": "the new chapter title", "beats": ["key beat", "..."], '
    '"paragraphs": ["first paragraph", "..."]}'
)


def extend_prompt(params: dict[str, Any]) -> tuple[str, int]:
    """ "Extend to duration": new paragraphs inside a chapter, or a new chapter between two.

    The interface plans where the missing time goes and never asks for text after the final
    chapter; this prompt only writes one insertion.
    """
    narration = Narration(**params.get("narration", {}))
    concept = Concept(**params["concept"])
    total = len(concept.chapters)
    mode = str(params.get("mode", "paragraphs"))
    words = min(3000, max(40, int(params.get("words", 150))))
    if mode == "paragraphs":
        index = int(params["chapter_index"])
        if not 0 <= index < total:
            raise ValueError(f"chapter_index {index} is out of range")
        count = min(8, max(1, int(params.get("count", 1))))
        task = (
            f"Write {count} new paragraph(s), about {words} words in all, to insert inside "
            f'chapter {index + 1} of {total}, "{concept.chapters[index].title}", between the '
            "text before and the text after. They deepen this chapter: concrete details, "
            "context, a vivid episode or a fact that fits its beats, without moving the story "
            "past the text after."
        )
        answer = EXTEND_PARAGRAPHS_ANSWER
    elif mode == "chapter":
        index = int(params["after_chapter_index"])
        if not 0 <= index < total - 1:
            raise ValueError("a new chapter goes between two chapters, never after the final one")
        task = (
            f"Write a new chapter of about {words} words to insert between chapter {index + 1} "
            f'"{concept.chapters[index].title}" and chapter {index + 2} '
            f'"{concept.chapters[index + 1].title}". It tells a part of the story the outline '
            "skips: an episode, context or turn that belongs between them. Give it a short "
            "title and 2-4 key beats. End it so that the next chapter follows naturally."
        )
        answer = EXTEND_CHAPTER_ANSWER
    else:
        raise ValueError(f"unknown extend mode: {mode}")
    before = str(params.get("before", "")).strip()
    after = str(params.get("after", "")).strip()
    prompt = render(
        "extend",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        title=concept.title,
        logline=concept.logline,
        angle=concept.angle,
        outline="\n".join(
            f"{i + 1}. {c.title}: " + "; ".join(c.beats) for i, c in enumerate(concept.chapters)
        ),
        task=task,
        wpm=words_per_minute(narration),
        before=before[-1500:] or "(the beginning)",
        after=after[:1500] or "(the end of the chapter)",
        answer=answer,
    )
    return prompt, words


def rewrite_prompt(params: dict[str, Any]) -> str:
    mode = str(params.get("mode", "rewrite"))
    text = str(params.get("text", "")).strip()
    if not text:
        raise ValueError("text is empty")
    instruction = str(params.get("instruction", "")).strip()
    task = instruction if mode == "custom" else REWRITE_TASKS.get(mode)
    if not task:
        raise ValueError(f"unknown rewrite mode: {mode}")
    context = str(params.get("context", "")).strip()
    return render(
        "rewrite",
        context=f"Video: {context}\n" if context else "",
        text=text,
        task=task,
        language_name=language_name(str(params.get("language", "en"))),
    )


def count_words(paragraphs: list[str]) -> int:
    return sum(len(p.split()) for p in paragraphs)


# -- manual mode (ADR 0070) ------------------------------------------------------------------
_HEADING = re.compile(r"^\s*(#+\s|\*\*[^*]+\*\*\s*$)")


def plain_paragraphs(text: str) -> dict[str, Any]:
    """A chapter pasted as plain text: paragraphs split by blank lines, headings dropped."""
    blocks = re.split(r"\n\s*\n", text.strip())
    paragraphs = [
        " ".join(line.strip() for line in block.splitlines() if not _HEADING.match(line))
        for block in blocks
    ]
    return {"paragraphs": [p for p in paragraphs if p.strip()]}


def plain_text(text: str) -> dict[str, Any]:
    return {"text": text.strip()}


def manual_request(ctx: JobContext, msgs: list[Message]) -> dict[str, Any] | None:
    """manual="prompt": the job only returns the text to paste into a web chat."""
    if ctx.params.get("manual") == "prompt":
        return {"manual_prompt": manual_prompt_text(msgs)}
    return None


async def ask[T: BaseModel](
    chain: LlmChain,
    ctx: JobContext,
    msgs: list[Message],
    model: type[T],
    plain: Callable[[str], dict[str, Any]] | None = None,
    **options: Any,
) -> tuple[T, str]:
    """The chain's answer, or the answer the user pasted from a web chat (manual_answer)."""
    pasted = ctx.params.get("manual_answer")
    if isinstance(pasted, str):
        return parse_manual(pasted, model, plain), "manual"
    return await generate_structured(chain, msgs, model, **options)


# -- job handlers ---------------------------------------------------------------------------
def make_handlers(chain: LlmChain) -> dict[str, Any]:
    def lang(ctx: JobContext) -> str:
        return str(ctx.params.get("language", "en"))

    async def topics(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), topics_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        answer, provider = await ask(chain, ctx, msgs, TopicsAnswer)
        return {"topics": [t.model_dump() for t in answer.topics], "provider": provider}

    async def concepts(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), concepts_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        answer, provider = await ask(chain, ctx, msgs, ConceptsAnswer, max_tokens=12000)
        return {"concepts": [c.model_dump() for c in answer.concepts], "provider": provider}

    async def refine(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), refine_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        answer, provider = await ask(chain, ctx, msgs, ConceptAnswer)
        return {"concept": answer.concept.model_dump(), "provider": provider}

    async def merge(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), merge_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        answer, provider = await ask(chain, ctx, msgs, ConceptAnswer)
        return {"concept": answer.concept.model_dump(), "provider": provider}

    async def chapter(ctx: JobContext) -> dict[str, Any]:
        prompt, words = chapter_prompt(ctx.params)
        msgs = messages(lang(ctx), prompt)
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, f"writing ~{words} words")
        answer, provider = await ask(
            chain,
            ctx,
            msgs,
            ChapterAnswer,
            plain_paragraphs,
            temperature=0.85,
            max_tokens=max(4096, words * 4),
        )
        return {
            "chapter_index": int(ctx.params["chapter_index"]),
            "paragraphs": answer.paragraphs,
            "words": count_words(answer.paragraphs),
            "provider": provider,
        }

    async def extend(ctx: JobContext) -> dict[str, Any]:
        prompt, words = extend_prompt(ctx.params)
        msgs = messages(lang(ctx), prompt)
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, f"writing ~{words} words")
        chapter_mode = ctx.params.get("mode") == "chapter"
        model: type[ChapterAnswer] = ExtendChapterAnswer if chapter_mode else ChapterAnswer
        answer, provider = await ask(
            chain,
            ctx,
            msgs,
            model,
            None if chapter_mode else plain_paragraphs,
            temperature=0.8,
            max_tokens=max(4096, words * 4),
        )
        out: dict[str, Any] = {
            "mode": "chapter" if chapter_mode else "paragraphs",
            "paragraphs": answer.paragraphs,
            "words": count_words(answer.paragraphs),
            "provider": provider,
        }
        if isinstance(answer, ExtendChapterAnswer):
            out["title"] = answer.title.strip()
            out["beats"] = [b.strip() for b in answer.beats if b.strip()][:6]
        return out

    async def rewrite(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), rewrite_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        answer, provider = await ask(chain, ctx, msgs, RewriteAnswer, plain_text, temperature=0.7)
        return {"text": answer.text.strip(), "provider": provider}

    return {
        "script.topics": topics,
        "script.concepts": concepts,
        "script.refine_concept": refine,
        "script.merge_concepts": merge,
        "script.extend": extend,
        "script.chapter": chapter,
        "script.rewrite": rewrite,
    }


def register_writing(queue: JobQueue, chain: LlmChain) -> None:
    # Online APIs and the Ollama server do the work: these are network jobs.
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
