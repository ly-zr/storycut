from __future__ import annotations

import httpx

from .anthropic import AnthropicProvider
from .base import LlmOptions, LlmProvider, Message
from .chain import LlmChain, NoProviderError
from .gemini import GeminiProvider
from .ollama import OllamaProvider
from .openai_compat import cerebras, groq, mistral, nvidia, openrouter, workers_ai


def build_llm_providers(http: httpx.AsyncClient) -> dict[str, LlmProvider]:
    providers: list[LlmProvider] = [
        GeminiProvider(http),
        groq(http),
        mistral(http),
        cerebras(http),
        nvidia(http),
        workers_ai(http),
        openrouter(http),
        OllamaProvider(http),
        AnthropicProvider(http),
    ]
    return {p.info.id: p for p in providers}


__all__ = [
    "LlmChain",
    "LlmOptions",
    "LlmProvider",
    "Message",
    "NoProviderError",
    "build_llm_providers",
]
