"""Ollama: a local LLM server (https://ollama.com). Works offline."""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from .base import LlmOptions, Message, get_json, model_of, post_json

DEFAULT_URL = "http://127.0.0.1:11434"


class OllamaProvider:
    info = ProviderInfo(
        id="ollama",
        category="llm",
        mode="local",
        name="Ollama",
        license="ollama",
        needs_key=False,
        key_url="https://ollama.com/download",
        vram_mb=5500,
        languages=["en", "ru", "es", "de"],
        default_model="qwen3:8b",
    )

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    @staticmethod
    def _url(options: LlmOptions) -> str:
        return (options.get("base_url") or DEFAULT_URL).rstrip("/")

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
        body: dict[str, Any] = {
            "model": model_of(self.info, options),
            "messages": list(messages),
            "stream": False,
            "think": False,
            "options": {"temperature": temperature, "num_predict": max_tokens, "num_ctx": 16384},
        }
        if json_mode:
            body["format"] = "json"
        # Local generation of a long chapter on a laptop GPU can take minutes.
        data = await post_json(
            self._http, self.info.id, f"{self._url(options)}/api/chat", body, timeout=900
        )
        text = str((data.get("message") or {}).get("content") or "")  # type: ignore[union-attr]
        if not text:
            raise ProviderError(self.info.id, "bad_response", "empty answer")
        return text

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus:
        data = await get_json(self._http, self.info.id, f"{self._url(options)}/api/tags")
        models = [str(m.get("name")) for m in data.get("models", [])]  # type: ignore[union-attr]
        model = model_of(self.info, options)
        if model not in models and f"{model}:latest" not in models:
            return HealthStatus(
                ok=False,
                message=f"model {model} is not pulled (ollama pull {model})",
                models=models,
            )
        return HealthStatus(ok=True, message=model, models=models)
