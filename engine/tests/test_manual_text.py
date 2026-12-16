"""Manual text mode (ADR 0070): prompts for web chats and pasted answers."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from storycut_engine.pipeline.writing import ChapterAnswer, make_handlers, plain_paragraphs
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.llm.structured import (
    MANUAL_TAIL,
    manual_prompt_text,
    parse_manual,
)

PARAMS: dict[str, Any] = {
    "language": "ru",
    "topic": {"title": "Падение Константинополя"},
    "narration": {"duration_min": 10},
    "concept": {"title": "1453", "chapters": [{"title": "Осада"}, {"title": "Штурм"}]},
    "chapter_index": 0,
}


class FakeCtx:
    def __init__(self, params: dict[str, Any]) -> None:
        self.params = params

    def progress(self, *_: Any) -> None:
        pass


class NoChain:
    async def generate(self, *_: Any, **__: Any) -> tuple[str, str]:
        raise AssertionError("manual mode must not call the text models")


def run(params: dict[str, Any]) -> dict[str, Any]:
    handler = make_handlers(NoChain())["script.chapter"]  # type: ignore[arg-type]
    return asyncio.run(handler(FakeCtx(params)))


def test_prompt_mode_returns_one_text() -> None:
    result = run({**PARAMS, "manual": "prompt"})
    prompt = result["manual_prompt"]
    assert "Осада" in prompt and prompt.endswith(MANUAL_TAIL)
    pair = [{"role": "system", "content": " a "}, {"role": "user", "content": "b"}]
    assert manual_prompt_text(pair) == f"a\n\nb\n\n{MANUAL_TAIL}"  # type: ignore[arg-type]


def test_pasted_json_and_plain_text() -> None:
    result = run({**PARAMS, "manual_answer": '```json\n{"paragraphs": ["Один.", "Два."]}\n```'})
    assert result["paragraphs"] == ["Один.", "Два."] and result["provider"] == "manual"
    pasted = "## Глава 1\n\nПервый абзац\nпродолжается.\n\n**Осада**\n\nВторой абзац."
    result = run({**PARAMS, "manual_answer": pasted})
    assert result["paragraphs"] == ["Первый абзац продолжается.", "Второй абзац."]


def test_bad_answers_are_explained() -> None:
    with pytest.raises(ProviderError, match="empty"):
        parse_manual("  ", ChapterAnswer, plain_paragraphs)
    with pytest.raises(ProviderError, match="not the expected JSON"):
        parse_manual("just words", ChapterAnswer)


class ScriptedChain:
    """Answers in turn; counts the calls."""

    def __init__(self, answers: list[str]) -> None:
        self.answers = answers
        self.calls = 0

    async def generate(self, *_: Any, **__: Any) -> tuple[str, str]:
        self.calls += 1
        return self.answers[min(self.calls, len(self.answers)) - 1], "fake"


def concepts_json(chapters: int) -> str:
    chapter = '{"title": "x", "beats": ["b"]}'
    return '{"concepts": [{"title": "A", "chapters": [' + ",".join([chapter] * chapters) + "]}]}"


def run_concepts(chain: ScriptedChain) -> dict[str, Any]:
    handler = make_handlers(chain)["script.concepts"]  # type: ignore[arg-type]
    params = {**PARAMS, "narration": {"duration_min": 20}}
    return asyncio.run(handler(FakeCtx(params)))


def test_concepts_ask_again_for_too_few_chapters() -> None:
    chain = ScriptedChain([concepts_json(3), concepts_json(8)])
    result = run_concepts(chain)
    assert len(result["concepts"][0]["chapters"]) == 8 and chain.calls == 2


def test_concepts_with_a_stubborn_model_are_still_taken() -> None:
    chain = ScriptedChain([concepts_json(3)])
    result = run_concepts(chain)
    assert len(result["concepts"][0]["chapters"]) == 3 and chain.calls == 4
