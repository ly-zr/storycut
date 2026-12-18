"""Common provider types: description, health and errors."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

Category = Literal[
    "llm",
    "tts",
    "stt",
    "image",
    "video",
    "music",
    "media",
    "sfx",
    "ranking",
    "depth",
    "upscale",
    "colorize",
]
Mode = Literal["local", "free_api", "user_key", "manual"]


class ProviderInfo(BaseModel):
    """What the settings screen shows about a provider."""

    id: str
    category: Category
    mode: Mode
    name: str
    license: str  # entry in docs/licenses.md
    needs_key: bool
    key_url: str | None = None  # where to get a free key
    vram_mb: int | None = None
    languages: list[str] | None = None
    default_model: str | None = None
    # Paid services (ADR 0071): an approximate price in USD per `price_unit` for each model,
    # shown before a job runs. The service's own balance is the real measure of spending.
    prices: dict[str, float] | None = None
    price_unit: Literal["image", "second"] | None = None
    # Providers sharing one key (kie.ai for pictures and videos) store it under this name.
    key_name: str | None = None


class HealthStatus(BaseModel):
    ok: bool
    message: str = ""
    models: list[str] = []
    # A code the interface explains, for a provider that works but badly: "cpu" — a local
    # model runs on the processor, 10-30 times slower than on the GPU.
    warning: str = ""
    # Real remaining free quota the service reported (rate-limit headers, OpenRouter /key):
    # keys like requests_day, requests_minute, tokens_minute, credits; the UI names them.
    quota: dict[str, float] = {}


class ProviderError(Exception):
    """A provider could not serve the request; the chain may try the next one.

    `kind` lets the user see why: no key, bad key, quota exhausted, service down, bad answer.
    """

    def __init__(
        self,
        provider: str,
        kind: Literal[
            "no_key", "auth", "billing", "quota", "unavailable", "bad_request", "bad_response"
        ],
        message: str,
    ) -> None:
        super().__init__(f"{provider}: {kind}: {message}")
        self.provider = provider
        self.kind = kind
        self.message = message


def classify_status(
    status: int,
) -> Literal["auth", "billing", "quota", "unavailable", "bad_request"]:
    if status in (401, 403):
        return "auth"
    # 402: the account has no plan or budget for this API (Mistral without the free
    # "Experiment" plan answers "You need a subscription to access this API").
    if status == 402:
        return "billing"
    if status == 429:
        return "quota"
    if status >= 500 or status in (404, 408):
        return "unavailable"
    return "bad_request"
