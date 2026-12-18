"""Anthropic Claude API: an optional paid text provider with the user's own key (ADR 0081).

Raw HTTP like the other text providers, so the engine and the web engine share one shape
(twin: `anthropic` in app/src/web/providers/llm.ts).
"""

from __future__ import annotations

import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from .base import AutoModel, LlmOptions, Message, get_json, post_json, require_key

API = "https://api.anthropic.com/v1"
API_VERSION = "2026-10-21"
# Server-side fallback when a safety classifier declines (routes by refusal category).
FALLBACK_BETA = "server-side-fallback-2026-07-01"
# Preferred models, best first: the first is the default (same list in the web engine).
MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
# A long chapter at medium effort can take minutes.
TIMEOUT_S = 600.0


def headers(key: str) -> dict[str, str]:
    return {"x-api-key": key, "anthropic-version": API_VERSION}


def request_body(
    model: str, messages: list[Message], max_tokens: int, json_mode: bool
) -> dict[str, Any]:
    """System messages go to the top-level `system` field; sampling settings are not sent
    (the current API version refuses them), effort keeps a script chapter affordable."""
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    if json_mode:
        system = f"{system}\n\nAnswer with JSON only, without any text around it.".strip()
    turns = [
        {"role": m["role"], "content": m["content"]} for m in messages if m["role"] != "system"
    ]
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max(max_tokens, 16000),
        "messages": turns,
        "output_config": {"effort": "medium"},
        "fallbacks": "default",
    }
    if system:
        body["system"] = system
    return body


def extract_text(data: dict[str, Any]) -> str:
    stop = data.get("stop_reason")
    if stop == "refusal":
        details = data.get("stop_details") or {}
        raise ProviderError("anthropic", "bad_response", f"refused ({details.get('category')})")
    text = "".join(
        str(block.get("text", ""))
        for block in data.get("content") or []
        if isinstance(block, dict) and block.get("type") == "text"
    )
    if not text:
        raise ProviderError("anthropic", "bad_response", f"empty answer ({stop})")
    return text


class AnthropicProvider:
    info = ProviderInfo(
        id="anthropic",
        category="llm",
        mode="user_key",
        name="Claude (Anthropic API, paid)",
        license="anthropic",
        needs_key=True,
        key_url="https://platform.claude.com/settings/keys",
        languages=["en", "ru", "es", "de"],
        default_model=MODELS[0],
    )

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http
        self._auto = AutoModel(self.info, MODELS, self._models, re.compile("claude"))

    async def generate(
        self,
        messages: list[Message],
        *,
        key: str | None,
        options: LlmOptions,
        json_mode: bool = False,
        temperature: float = 0.8,
        max_tokens: int = 8192,
    ) -> str:
        api_key = require_key(self.info, key)

        async def call(model: str) -> str:
            data = await post_json(
                self._http,
                self.info.id,
                f"{API}/messages",
                request_body(model, messages, max_tokens, json_mode),
                headers={**headers(api_key), "anthropic-beta": FALLBACK_BETA},
                timeout=TIMEOUT_S,
            )
            return extract_text(data)

        return await self._auto.run(options, api_key, call)

    async def _models(self, api_key: str) -> list[str]:
        data = await get_json(self._http, self.info.id, f"{API}/models?limit=100", headers(api_key))
        return [str(m.get("id")) for m in data.get("data", [])]  # type: ignore[union-attr]

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus:
        api_key = require_key(self.info, key)
        return self._auto.health(options, api_key, await self._models(api_key))
