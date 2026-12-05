"""LLM provider interface."""

from __future__ import annotations

from typing import Literal, Protocol, TypedDict

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status


class Message(TypedDict):
    role: Literal["system", "user", "assistant"]
    content: str


class LlmOptions(TypedDict, total=False):
    model: str
    base_url: str


class LlmProvider(Protocol):
    info: ProviderInfo

    async def generate(
        self,
        messages: list[Message],
        *,
        key: str | None,
        options: LlmOptions,
        json_mode: bool = False,
        temperature: float = 0.8,
        max_tokens: int = 8192,
    ) -> str: ...

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus: ...


def model_of(info: ProviderInfo, options: LlmOptions) -> str:
    return options.get("model") or info.default_model or ""


def require_key(info: ProviderInfo, key: str | None) -> str:
    if info.needs_key and not key:
        raise ProviderError(info.id, "no_key", "API key is not set")
    return key or ""


async def post_json(
    http: httpx.AsyncClient,
    provider: str,
    url: str,
    body: dict[str, object],
    headers: dict[str, str] | None = None,
    timeout: float = 180.0,
) -> dict[str, object]:
    """POSTs JSON and maps transport and HTTP failures to ProviderError."""
    try:
        response = await http.post(url, json=body, headers=headers, timeout=timeout)
    except httpx.HTTPError as exc:
        raise ProviderError(provider, "unavailable", f"{type(exc).__name__}: {exc}") from exc
    return _decode(provider, response)


async def get_json(
    http: httpx.AsyncClient,
    provider: str,
    url: str,
    headers: dict[str, str] | None = None,
    timeout: float = 20.0,
) -> dict[str, object]:
    try:
        response = await http.get(url, headers=headers, timeout=timeout)
    except httpx.HTTPError as exc:
        raise ProviderError(provider, "unavailable", f"{type(exc).__name__}: {exc}") from exc
    return _decode(provider, response)


def _decode(provider: str, response: httpx.Response) -> dict[str, object]:
    if response.status_code >= 400:
        detail = response.text[:300].replace("\n", " ")
        raise ProviderError(
            provider,
            classify_status(response.status_code),
            f"HTTP {response.status_code}: {detail}",
        )
    try:
        data = response.json()
    except ValueError as exc:
        raise ProviderError(provider, "bad_response", "response is not JSON") from exc
    if not isinstance(data, dict):
        raise ProviderError(provider, "bad_response", "unexpected response shape")
    return data
