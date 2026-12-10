"""JSON answers validated against a pydantic model, with up to two corrective retries."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from ..base import ProviderError
from .base import Message
from .chain import LlmChain

T = TypeVar("T", bound=BaseModel)

MAX_RETRIES = 2
_THINK = re.compile(r"<think>.*?</think>", re.DOTALL)
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$")


def extract_json(text: str) -> object:
    """Parses the JSON object in an LLM answer, tolerating code fences and reasoning blocks."""
    cleaned = _FENCE.sub("", _THINK.sub("", text).strip()).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start == -1 or end <= start:
            raise
        return json.loads(cleaned[start : end + 1])


async def generate_structured[T: BaseModel](
    chain: LlmChain,
    messages: list[Message],
    model: type[T],
    *,
    temperature: float = 0.8,
    max_tokens: int = 8192,
) -> tuple[T, str]:
    """Returns (validated answer, provider id). Retries with the error text on a bad answer."""
    history = list(messages)
    last_error = ""
    for _attempt in range(MAX_RETRIES + 1):
        text, provider = await chain.generate(
            history, json_mode=True, temperature=temperature, max_tokens=max_tokens
        )
        try:
            return model.model_validate(extract_json(text)), provider
        except (json.JSONDecodeError, ValidationError) as exc:
            last_error = str(exc)[:1500]
            history = [
                *messages,
                {"role": "assistant", "content": text[:6000]},
                {
                    "role": "user",
                    "content": "Your answer is not valid for the required JSON format. "
                    f"Error:\n{last_error}\n\nAnswer again with only the corrected JSON object.",
                },
            ]
    raise ProviderError("llm", "bad_response", f"invalid JSON after retries: {last_error}")


# -- manual mode: the user asks a web chat (claude.ai, ChatGPT...) and pastes the answer ------
MANUAL_TAIL = (
    "Reply with only the JSON object described above: no introduction, no comments, "
    "no Markdown around it."
)


def manual_prompt_text(messages: list[Message]) -> str:
    """One text to paste into a web chat: the system rules, the task and the answer format."""
    parts = [m["content"].strip() for m in messages if m["content"].strip()]
    return "\n\n".join([*parts, MANUAL_TAIL])


def parse_manual[T: BaseModel](
    text: str, model: type[T], plain: Callable[[str], dict[str, Any]] | None = None
) -> T:
    """Validates a pasted answer; plain text is accepted where the task allows it."""
    if not text.strip():
        raise ProviderError("manual", "bad_response", "the pasted answer is empty")
    try:
        return model.model_validate(extract_json(text))
    except (json.JSONDecodeError, ValidationError) as exc:
        if plain is not None:
            try:
                return model.model_validate(plain(text))
            except ValidationError:
                pass
        detail = f"the pasted answer is not the expected JSON: {str(exc)[:500]}"
        raise ProviderError("manual", "bad_response", detail) from exc
