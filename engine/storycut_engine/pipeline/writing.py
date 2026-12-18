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
from ..providers.base import ProviderError
from ..providers.llm import LlmChain, Message
from ..providers.llm.structured import generate_structured, manual_prompt_text, parse_manual
from .genres import genre, script_lines

LANGUAGE_NAMES = {"en": "English", "ru": "Russian", "es": "Spanish", "de": "German"}
WORDS_PER_MINUTE = {"slow": 120, "medium": 145, "fast": 165}
MIN_CHAPTERS = 3
MAX_CHAPTERS = 20
# The script asks for a little more text than planned: models write 20-40% short.
OVERSHOOT_PERCENT = 110
WORDS_PER_PARAGRAPH = 70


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
    # A chapter count the user chose in the wizard; none = from the duration.
    chapters: int | None = Field(None, ge=MIN_CHAPTERS, le=MAX_CHAPTERS)


class ConceptChapter(BaseModel):
    title: str = Field(min_length=1)
    beats: list[str] = Field(default_factory=list)


class Concept(BaseModel):
    title: str = Field(min_length=1)
    logline: str = ""
    angle: str = ""
    hook: str = ""
    payoff: str = ""
    # Script craft (docs/script-craft.md): the stakes, the open loop and the ring image.
    stakes: str = ""
    question: str = ""
    ring: str = ""
    chapters: list[ConceptChapter] = Field(min_length=1, max_length=MAX_CHAPTERS)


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


class ShowableRewrite(BaseModel):
    n: int
    text: str = Field(min_length=1)


class ShowableAnswer(BaseModel):
    rewrites: list[ShowableRewrite] = Field(default_factory=list)


class FullChapter(BaseModel):
    title: str = ""
    paragraphs: list[str] = Field(min_length=1)


class FullScriptAnswer(BaseModel):
    chapters: list[FullChapter] = Field(min_length=1)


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


def chapter_target(narration: Narration) -> int:
    """About one chapter per 3 minutes, or the count the user chose (ADR 0096)."""
    if narration.format == "short":
        return 1
    if narration.chapters:
        return narration.chapters
    # Integer math only, so the web engine gets the same numbers (no rounding differences).
    return min(MAX_CHAPTERS, max(MIN_CHAPTERS, (narration.duration_min + 4) // 3))


def chapter_range(narration: Narration) -> tuple[int, int]:
    n = chapter_target(narration)
    if narration.format == "short":
        return 1, 1
    if narration.chapters:
        return n, n
    return max(MIN_CHAPTERS, n - 1), min(MAX_CHAPTERS, n + 1)


def chapter_values(narration: Narration) -> dict[str, Any]:
    """The chapter numbers every concept prompt is told."""
    low, high = chapter_range(narration)
    n = chapter_target(narration)
    return {
        "target_chapters": n,
        "min_chapters": low,
        "max_chapters": high,
        "chapter_minutes": max(1, narration.duration_min // n),
    }


def concept_fits(concept: Concept, low: int, high: int) -> None:
    count = len(concept.chapters)
    if count < low:
        raise ValueError(
            f"the concept has {count} chapters, it needs at least {low}: "
            "split chapters or add the parts of the story that are missing"
        )
    if count > high:
        raise ValueError(f"the concept has {count} chapters, at most {high} are allowed")


def strict_concepts(low: int, high: int) -> type[ConceptsAnswer]:
    """ConceptsAnswer that rejects a wrong chapter count, so the model is asked again."""

    class Strict(ConceptsAnswer):
        @field_validator("concepts")
        @classmethod
        def _count(cls, value: list[Concept]) -> list[Concept]:
            for concept in value:
                concept_fits(concept, low, high)
            return value

    return Strict


def strict_concept(low: int, high: int) -> type[ConceptAnswer]:
    class Strict(ConceptAnswer):
        @field_validator("concept")
        @classmethod
        def _count(cls, value: Concept) -> Concept:
            concept_fits(value, low, high)
            return value

    return Strict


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
    return render(
        "concepts",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        count=min(6, max(1, int(params.get("count", 5)))),
        **chapter_values(narration),
    )


def refine_prompt(params: dict[str, Any]) -> str:
    narration = Narration(**params.get("narration", {}))
    instruction = str(params.get("instruction", "")).strip()
    if not instruction:
        raise ValueError("instruction is empty")
    return render(
        "refine_concept",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        concept=concept_json(Concept(**params["concept"])),
        instruction=instruction,
        **chapter_values(narration),
    )


def merge_prompt(params: dict[str, Any]) -> str:
    narration = Narration(**params.get("narration", {}))
    a, b = (Concept(**c) for c in params["concepts"][:2])
    return render(
        "merge_concepts",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        concept_a=concept_json(a),
        concept_b=concept_json(b),
        **chapter_values(narration),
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
            "This is the opening: start cold with a concrete scene in the middle of events (no "
            'greeting, no "in this video"), hook the viewer within 30 seconds, say what is at '
            "stake, ask the open question the video will answer, then step back to how it began."
        )
    elif index == total - 1:
        position = (
            "This is the final chapter: answer the open question, give the payoff and close the "
            "ring: return to the image of the opening, now with a new meaning, in a short "
            "memorable ending."
        )
    else:
        position = "End the chapter with a turn or an open question that leads to the next one."
    previous = str(params.get("previous_ending", "")).strip()
    asked = words * OVERSHOOT_PERCENT // 100
    prompt = render(
        "chapter",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        title=concept.title,
        logline=concept.logline,
        angle=concept.angle,
        hook_payoff=hook_payoff(concept, index, total),
        outline=outline_text(concept),
        number=index + 1,
        total=total,
        chapter_title=chapter.title,
        beats="\n".join(f"- {b}" for b in chapter.beats) or "- (free)",
        target_words=asked,
        paragraphs=max(2, (asked + WORDS_PER_PARAGRAPH // 2) // WORDS_PER_PARAGRAPH),
        wpm=words_per_minute(narration),
        language_name=language_name(str(params.get("language", "en"))),
        position=position,
        earlier=earlier_block(concept, index, params.get("earlier")),
        previous=(
            f'The previous chapter ends with:\n"""\n{previous[-1500:]}\n"""\n' if previous else ""
        ),
        next=next_block(concept, index),
    )
    return prompt, words


def outline_text(concept: Concept) -> str:
    return "\n".join(
        f"{i + 1}. {c.title}: " + "; ".join(c.beats) for i, c in enumerate(concept.chapters)
    )


def hook_payoff(concept: Concept, index: int, total: int) -> str:
    """The concept's hook, stakes, open question and ring for the chapters that use them.

    Older concepts have none of them.
    """
    first, last = index == 0, index == total - 1
    lines = []
    if concept.hook and first:
        lines.append(f"Hook of the video (cold open): {concept.hook}")
    if concept.stakes and first:
        lines.append(f"Stakes (say them within the first 30 seconds): {concept.stakes}")
    if concept.question and (first or last):
        lines.append(f"Open question (asked at the start, answered at the end): {concept.question}")
    if concept.payoff and (first or last):
        lines.append(f"Payoff of the video: {concept.payoff}")
    if concept.ring and (first or last):
        lines.append(
            f"Ring image (shown in the opening, returns in the final scene): {concept.ring}"
        )
    return "\n".join(lines) + ("\n" if lines else "")


EARLIER_CHARS = 600


def earlier_block(concept: Concept, index: int, written: Any) -> str:
    """What earlier chapters already told: their written gist, else their beats.

    Chapters written in parallel have no text yet, so the beats stand in for it.
    """
    texts = [str(t).strip() for t in written] if isinstance(written, list) else []
    lines = []
    for i in range(index):
        text = texts[i] if i < len(texts) else ""
        gist = text[:EARLIER_CHARS] if text else "; ".join(concept.chapters[i].beats)
        if gist:
            lines.append(f"{i + 1}. {concept.chapters[i].title}: {gist}")
    if not lines:
        return ""
    return "Already told in earlier chapters (do not repeat it):\n" + "\n".join(lines) + "\n"


def next_block(concept: Concept, index: int) -> str:
    """A bridge: the chapter's ending leads into what the next chapter opens with."""
    if index + 1 >= len(concept.chapters):
        return ""
    after = concept.chapters[index + 1]
    first = after.beats[0] if after.beats else after.title
    return (
        f'The next chapter, "{after.title}", opens with: {first}. '
        "Lead towards it without telling it.\n"
    )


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
        outline=outline_text(concept),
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


def full_prompt(params: dict[str, Any]) -> tuple[str, int]:
    """The whole script in one request (manual mode for a web chat with a long answer)."""
    narration = Narration(**params.get("narration", {}))
    concept = Concept(**params["concept"])
    total = len(concept.chapters)
    words = target_words(narration)
    asked = words * OVERSHOOT_PERCENT // 100
    prompt = render(
        "full_script",
        topic=topic_block(Topic(**params["topic"])),
        narration=narration_block(narration),
        title=concept.title,
        logline=concept.logline,
        angle=concept.angle,
        hook_payoff=full_hook_payoff(concept),
        outline="\n".join(
            f"{i + 1}. {c.title}\n" + ("\n".join(f"   - {b}" for b in c.beats) or "   - (free)")
            for i, c in enumerate(concept.chapters)
        ),
        total=total,
        target_words=asked,
        chapter_words=max(80, asked // total),
        wpm=words_per_minute(narration),
        language_name=language_name(str(params.get("language", "en"))),
    )
    return prompt, words


def full_hook_payoff(concept: Concept) -> str:
    """Every craft field at once: the whole script is one answer."""
    pairs = [
        ("Hook of the video (cold open)", concept.hook),
        ("Stakes", concept.stakes),
        ("Open question (asked at the start, answered at the end)", concept.question),
        ("Payoff of the video", concept.payoff),
        ("Ring image (shown in the opening, returns in the final scene)", concept.ring),
    ]
    lines = [f"{label}: {value}" for label, value in pairs if value]
    return "\n".join(lines) + ("\n" if lines else "")


_CHAPTER_HEADING = re.compile(
    r"^\s*(#+\s+.*|\*\*[^*]+\*\*\s*|(chapter|глава|capítulo|capitulo|kapitel)\s+\d+.*)$",
    re.IGNORECASE,
)


def plain_chapters(text: str) -> dict[str, Any]:
    """A whole script pasted as text: chapters under heading lines, paragraphs by blank lines."""
    chapters: list[dict[str, Any]] = []
    block: list[str] = []
    title = ""

    def flush() -> None:
        paragraphs = plain_paragraphs("\n".join(block))["paragraphs"]
        if paragraphs:
            chapters.append({"title": title, "paragraphs": paragraphs})

    for line in text.strip().splitlines():
        if _CHAPTER_HEADING.match(line):
            flush()
            block = []
            title = line.strip().strip("#*").strip()
        else:
            block.append(line)
    flush()
    return {"chapters": chapters}


def showable_prompt(params: dict[str, Any]) -> tuple[str, list[str]]:
    """ "Make paragraphs showable": only the paragraphs with nothing to show are rewritten."""
    paragraphs = [str(p).strip() for p in params.get("paragraphs", []) if str(p).strip()]
    if not paragraphs:
        raise ValueError("paragraphs are empty")
    context = str(params.get("context", "")).strip()
    prompt = render(
        "showable",
        context=f"Video: {context}\n" if context else "",
        paragraphs="\n\n".join(f"{i + 1}. {p}" for i, p in enumerate(paragraphs)),
        language_name=language_name(str(params.get("language", "en"))),
    )
    return prompt, paragraphs


def showable_rewrites(answer: ShowableAnswer, paragraphs: list[str]) -> list[dict[str, Any]]:
    """Valid rewrites by 0-based index; numbers out of range and unchanged texts are dropped."""
    out: dict[int, str] = {}
    for item in answer.rewrites:
        index = item.n - 1
        text = item.text.strip()
        if 0 <= index < len(paragraphs) and text and text != paragraphs[index]:
            out[index] = text
    return [{"index": i, "text": out[i]} for i in sorted(out)]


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


async def ask_counted[T: BaseModel](
    chain: LlmChain,
    ctx: JobContext,
    msgs: list[Message],
    strict: type[T],
    lenient: type[T],
    **options: Any,
) -> tuple[T, str]:
    """Asks with the chapter count checked; a model that never gets it right is not a failure.

    A pasted (manual) answer is taken as it is.
    """
    if isinstance(ctx.params.get("manual_answer"), str):
        return await ask(chain, ctx, msgs, lenient)
    try:
        return await generate_structured(chain, msgs, strict, **options)
    except ProviderError as exc:
        if exc.kind != "bad_response":
            raise
        ctx.progress(0.5, "the chapter count is off; taking the answer as it is")
        return await generate_structured(chain, msgs, lenient, **options)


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
        low, high = chapter_range(Narration(**ctx.params.get("narration", {})))
        answer, provider = await ask_counted(
            chain, ctx, msgs, strict_concepts(low, high), ConceptsAnswer, max_tokens=16000
        )
        return {"concepts": [c.model_dump() for c in answer.concepts], "provider": provider}

    async def refine(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), refine_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        # The user may ask for another number of chapters here: no count check.
        answer, provider = await ask(chain, ctx, msgs, ConceptAnswer)
        return {"concept": answer.concept.model_dump(), "provider": provider}

    async def merge(ctx: JobContext) -> dict[str, Any]:
        msgs = messages(lang(ctx), merge_prompt(ctx.params))
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "asking the text model")
        low, high = chapter_range(Narration(**ctx.params.get("narration", {})))
        answer, provider = await ask_counted(
            chain, ctx, msgs, strict_concept(low, high), ConceptAnswer
        )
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

    async def showable(ctx: JobContext) -> dict[str, Any]:
        prompt, paragraphs = showable_prompt(ctx.params)
        msgs = messages(lang(ctx), prompt)
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, "looking for paragraphs with nothing to show")
        answer, provider = await ask(
            chain, ctx, msgs, ShowableAnswer, temperature=0.6, max_tokens=8000
        )
        return {"rewrites": showable_rewrites(answer, paragraphs), "provider": provider}

    async def full(ctx: JobContext) -> dict[str, Any]:
        prompt, words = full_prompt(ctx.params)
        msgs = messages(lang(ctx), prompt)
        if (manual := manual_request(ctx, msgs)) is not None:
            return manual
        ctx.progress(0.05, f"writing ~{words} words")
        answer, provider = await ask(
            chain,
            ctx,
            msgs,
            FullScriptAnswer,
            plain_chapters,
            temperature=0.85,
            max_tokens=max(8192, words * 4),
        )
        expected = len(Concept(**ctx.params["concept"]).chapters)
        if len(answer.chapters) != expected:
            raise ValueError(
                f"the answer has {len(answer.chapters)} chapters, the script has {expected}: "
                "ask the chat to keep the chapters of the plan"
            )
        chapters = [[p.strip() for p in c.paragraphs if p.strip()] for c in answer.chapters]
        return {
            "chapters": [{"paragraphs": p, "words": count_words(p)} for p in chapters],
            "words": sum(count_words(p) for p in chapters),
            "provider": provider,
        }

    return {
        "script.full": full,
        "script.showable": showable,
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
