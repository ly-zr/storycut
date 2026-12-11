"""Google Gemini API (free tier with a personal key from Google AI Studio)."""

from __future__ import annotations

import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from .base import AutoModel, LlmOptions, Message, get_json, post_json, require_key

API = "https://generativelanguage.googleapis.com/v1beta"
# Preferred models, best first: the first is the default (same list in the web engine).
# "gemini-flash-latest" follows Google's newest Flash model.
MODELS = [
    "gemini-flash-latest",
    "gemini-3.5-flash",
    "gemini-3-flash",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash",
]


class GeminiProvider:
    info = ProviderInfo(
        id="gemini",
        category="llm",
        mode="free_api",
        name="Google Gemini",
        license="gemini",
        needs_key=True,
        key_url="https://aistudio.google.com/apikey",
        languages=["en", "ru", "es", "de"],
        default_model=MODELS[0],
    )

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http
        self._auto = AutoModel(self.info, MODELS, self._models, re.compile("flash"))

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
        system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
        contents = [
            {
                "role": "model" if m["role"] == "assistant" else "user",
                "parts": [{"text": m["content"]}],
            }
            for m in messages
            if m["role"] != "system"
        ]
        config: dict[str, Any] = {"temperature": temperature, "maxOutputTokens": max_tokens}
        if json_mode:
            config["responseMimeType"] = "application/json"
        body: dict[str, Any] = {"contents": contents, "generationConfig": config}
        if system:
            body["systemInstruction"] = {"parts": [{"text": system}]}

        async def call(model: str) -> str:
            data = await post_json(
                self._http,
                self.info.id,
                f"{API}/models/{model}:generateContent",
                body,
                headers={"x-goog-api-key": api_key},
            )
            return extract_text(data)

        return await self._auto.run(options, api_key, call)

    async def _models(self, api_key: str) -> list[str]:
        data = await get_json(
            self._http, self.info.id, f"{API}/models?pageSize=200", {"x-goog-api-key": api_key}
        )
        return [
            str(m.get("name", "")).removeprefix("models/")
            for m in data.get("models", [])  # type: ignore[union-attr]
            if "generateContent" in (m.get("supportedGenerationMethods") or [])
        ]

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus:
        api_key = require_key(self.info, key)
        return self._auto.health(options, api_key, await self._models(api_key))


def extract_text(data: dict[str, Any]) -> str:
    candidates = data.get("candidates") or []
    if not candidates:
        reason = (data.get("promptFeedback") or {}).get("blockReason", "no candidates")
        raise ProviderError("gemini", "bad_response", f"empty answer ({reason})")
    first = candidates[0]
    parts = (first.get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
    if not text:
        raise ProviderError("gemini", "bad_response", f"empty answer ({first.get('finishReason')})")
    return text
