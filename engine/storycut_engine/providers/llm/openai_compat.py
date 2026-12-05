"""Services with an OpenAI-compatible chat API: Groq and OpenRouter (free models)."""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from .base import LlmOptions, Message, get_json, model_of, post_json, require_key


class OpenAiCompatibleProvider:
    def __init__(
        self,
        http: httpx.AsyncClient,
        info: ProviderInfo,
        base_url: str,
        supports_json_mode: bool,
        model_filter: str | None = None,
    ) -> None:
        self._http = http
        self.info = info
        self._base_url = base_url
        self._json_mode = supports_json_mode
        self._model_filter = model_filter

    def _headers(self, key: str) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {key}"}
        if self.info.id == "openrouter":
            headers["X-Title"] = "StoryCut"
        return headers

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
        body: dict[str, Any] = {
            "model": model_of(self.info, options),
            "messages": list(messages),
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_mode and self._json_mode:
            body["response_format"] = {"type": "json_object"}
        data = await post_json(
            self._http,
            self.info.id,
            f"{self._base_url}/chat/completions",
            body,
            headers=self._headers(api_key),
        )
        if "error" in data:
            raise ProviderError(self.info.id, "unavailable", str(data["error"])[:300])
        return extract_text(self.info.id, data)

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus:
        api_key = require_key(self.info, key)
        data = await get_json(
            self._http, self.info.id, f"{self._base_url}/models", self._headers(api_key)
        )
        models = [str(m.get("id")) for m in data.get("data", [])]  # type: ignore[union-attr]
        if self._model_filter:
            models = [m for m in models if self._model_filter in m]
        model = model_of(self.info, options)
        if model not in models:
            return HealthStatus(ok=False, message=f"model {model} is not available", models=models)
        return HealthStatus(ok=True, message=model, models=models)


def extract_text(provider: str, data: dict[str, Any]) -> str:
    choices = data.get("choices") or []
    if not choices:
        raise ProviderError(provider, "bad_response", "no choices in the answer")
    text = (choices[0].get("message") or {}).get("content") or ""
    if not text:
        reason = choices[0].get("finish_reason")
        raise ProviderError(provider, "bad_response", f"empty answer ({reason})")
    return str(text)


def groq(http: httpx.AsyncClient) -> OpenAiCompatibleProvider:
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id="groq",
            category="llm",
            mode="free_api",
            name="Groq",
            license="groq",
            needs_key=True,
            key_url="https://console.groq.com/keys",
            languages=["en", "ru", "es", "de"],
            default_model="llama-3.3-70b-versatile",
        ),
        "https://api.groq.com/openai/v1",
        supports_json_mode=True,
    )


def openrouter(http: httpx.AsyncClient) -> OpenAiCompatibleProvider:
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id="openrouter",
            category="llm",
            mode="free_api",
            name="OpenRouter (free models)",
            license="openrouter",
            needs_key=True,
            key_url="https://openrouter.ai/keys",
            languages=["en", "ru", "es", "de"],
            default_model="meta-llama/llama-3.3-70b-instruct:free",
        ),
        "https://openrouter.ai/api/v1",
        # Free models differ in JSON-mode support; the prompt asks for JSON instead.
        supports_json_mode=False,
        model_filter=":free",
    )
