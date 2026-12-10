from __future__ import annotations

import asyncio
import json
from typing import Any, ClassVar

import pytest
from pydantic import ValidationError

from storycut_engine.pipeline import publish

PARAMS: dict[str, Any] = {
    "language": "ru",
    "topic": {"title": "Падение Константинополя", "summary": "1453"},
    "title": "Последний день",
    "genre": "top_n",
    "duration_us": 30 * 60_000_000,
    "chapters": [
        {"title": "Цепь", "text": "Весной  1453 года\nгород ждал."},
        {"title": "", "text": "x" * 2000},
    ],
}

ANSWER: dict[str, Any] = {
    "titles": ["Как пал Константинополь", "как пал константинополь", "Почему?", "1453", ""],
    "description": "Первый  абзац\nпродолжается.\n\n\n  Второй <b>абзац</b>.  ",
    "tags": ["#византия", "Мехмед II", "a, b", "x" * 80],
    "thumbnail_texts": ["Город пал", "Город пал", "1453"],
}


class FakeChain:
    def __init__(self, *answers: dict[str, Any]) -> None:
        self.answers = list(answers)
        self.prompts: list[str] = []

    async def generate(self, messages: Any, **_: Any) -> tuple[str, str]:
        self.prompts.append(messages[-1]["content"])
        return json.dumps(self.answers.pop(0), ensure_ascii=False), "fake"


class Ctx:
    params: ClassVar[dict[str, Any]] = PARAMS

    def progress(self, *_: Any) -> None:
        pass


def test_prompt_lists_chapters_and_counts() -> None:
    prompt = publish.youtube_prompt(PARAMS)
    assert "in Russian" in prompt
    assert '"Последний день" — top n, about 30 minutes long' in prompt
    assert "1. Цепь: Весной 1453 года город ждал." in prompt
    assert "2. (untitled): " + "x" * publish.MAX_CHAPTER_TEXT + "\n" in prompt + "\n"
    assert "x" * (publish.MAX_CHAPTER_TEXT + 1) not in prompt
    assert "5 different titles" in prompt


def test_duration_text() -> None:
    assert publish.duration_text(20_000_000) == "about 1 minute"
    assert publish.duration_text(90_000_000) == "about 2 minutes"
    assert publish.duration_text(125 * 60_000_000) == "about 125 minutes"
    prompt = publish.youtube_prompt({**PARAMS, "duration_us": 0})
    assert "unknown length" in prompt


def test_params_need_a_known_language_and_chapters() -> None:
    with pytest.raises(ValidationError):
        publish.YoutubeParams(**{**PARAMS, "language": "fr"})
    with pytest.raises(ValidationError):
        publish.YoutubeParams(**{**PARAMS, "chapters": []})


def test_answer_is_cleaned() -> None:
    answer = publish.YoutubeAnswer(**ANSWER)
    assert answer.titles == ["Как пал Константинополь", "Почему?", "1453"]
    assert answer.description == "Первый абзац продолжается.\n\nВторой bабзац/b."
    assert answer.tags == ["византия", "Мехмед II", "a b"]
    assert answer.thumbnail_texts == ["Город пал", "1453"]


def test_answer_needs_titles_description_and_tags() -> None:
    with pytest.raises(ValidationError):
        publish.YoutubeAnswer(**{**ANSWER, "titles": ["one", "two"]})
    with pytest.raises(ValidationError):
        publish.YoutubeAnswer(**{**ANSWER, "description": " <> "})
    with pytest.raises(ValidationError):
        publish.YoutubeAnswer(**{**ANSWER, "tags": []})


def test_job_retries_a_bad_answer() -> None:
    chain = FakeChain({"titles": ["one"]}, ANSWER)
    handler = publish.make_handlers(chain)["publish.youtube"]  # type: ignore[arg-type]
    result = asyncio.run(handler(Ctx()))
    assert result["provider"] == "fake"
    assert result["titles"][0] == "Как пал Константинополь"
    assert len(chain.prompts) == 2
