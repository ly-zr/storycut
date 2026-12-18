"""LLM provider interface."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable
from typing import Literal, Protocol, TypedDict, TypeVar

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status

log = logging.getLogger(__name__)
T = TypeVar("T")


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


# Seconds to wait before asking an overloaded service again (Gemini answers 503 "The model
# is overloaded" at busy hours). Tests set this to zeros.
RETRY_DELAYS: list[float] = [3.0, 8.0]
_TRANSIENT_STATUS = {500, 502, 503, 504}


# The last rate-limit headers each provider answered with (ADR 0126): Settings shows them.
LAST_QUOTA: dict[str, dict[str, float]] = {}

# Header -> quota key. Groq and Cerebras send these on every chat answer.
_QUOTA_HEADERS = {
    "x-ratelimit-remaining-requests": "requests_day",
    "x-ratelimit-remaining-requests-day": "requests_day",
    "x-ratelimit-remaining-tokens": "tokens_minute",
    "x-ratelimit-remaining-tokens-minute": "tokens_minute",
    "x-ratelimit-remaining-requests-minute": "requests_minute",
}


def record_quota(provider: str, headers: httpx.Headers) -> None:
    """Keeps the remaining quota a service reported in its rate-limit headers."""
    found: dict[str, float] = {}
    for header, name in _QUOTA_HEADERS.items():
        value = headers.get(header)
        if value is None:
            continue
        try:
            found[name] = float(value)
        except ValueError:
            continue
    if found:
        LAST_QUOTA[provider] = found


async def post_json(
    http: httpx.AsyncClient,
    provider: str,
    url: str,
    body: dict[str, object],
    headers: dict[str, str] | None = None,
    timeout: float = 180.0,
) -> dict[str, object]:
    """POSTs JSON and maps transport and HTTP failures to ProviderError.

    A busy service (HTTP 500/502/503/504, or a refused connection) is asked again after a
    short pause; a timeout is not, since the request already waited `timeout` seconds.
    """
    for attempt in range(len(RETRY_DELAYS) + 1):
        last = attempt == len(RETRY_DELAYS)
        try:
            response = await http.post(url, json=body, headers=headers, timeout=timeout)
            record_quota(provider, response.headers)
        except httpx.ConnectError as exc:
            if last:
                raise ProviderError(
                    provider, "unavailable", f"{type(exc).__name__}: {exc}"
                ) from exc
            log.warning("%s: connection failed (%s), retrying", provider, exc)
        except httpx.HTTPError as exc:
            raise ProviderError(provider, "unavailable", f"{type(exc).__name__}: {exc}") from exc
        else:
            if response.status_code not in _TRANSIENT_STATUS or last:
                return _decode(provider, response)
            log.warning("%s: HTTP %s, retrying", provider, response.status_code)
        await asyncio.sleep(RETRY_DELAYS[attempt])
    raise AssertionError("unreachable")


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


# -- default model that follows the service ------------------------------------------------
# Free services retire models often (Groq dropped llama-3.3-70b-versatile). When the user
# has not chosen a model and the default one is gone, an available one is picked instead.
# Twin of AutoModel in app/src/web/providers/llm.ts.

NOT_CHAT = re.compile(
    r"whisper|guard|tts|embed|image|audio|live|orpheus|playai|compound|aqa|imagen|veo"
    r"|robotics|computer-use|native-audio",
    re.IGNORECASE,
)
MODEL_GONE = re.compile(
    r"decommission|model_not_found|not[_ ]found|does not exist|no endpoints|is not supported"
    r"|deprecated|no longer available|unavailable for free",
    re.IGNORECASE,
)
# How many models a request tries when the default ones are gone.
MAX_MODEL_TRIES = 4


def suggested_models(message: str) -> list[str]:
    """Models an error message suggests instead ("please use models/gemini-…")."""
    return re.findall(r"models/([\w.-]+\w)", message)


def pick_model(
    models: list[str], preferred: list[str], prefer: re.Pattern[str] | None = None
) -> str | None:
    """The first preferred model the service has, else one matching `prefer`, else any chat."""
    for model in preferred:
        if model in models:
            return model
    chat = [m for m in models if not NOT_CHAT.search(m)]
    if prefer is not None:
        for model in chat:
            if prefer.search(model):
                return model
    return chat[0] if chat else None


OVERLOADED = re.compile(r"HTTP 50[234]|overloaded|high demand|UNAVAILABLE", re.IGNORECASE)


def is_overloaded(error: ProviderError) -> bool:
    """The service is busy with this model right now (after the retries of post_json)."""
    return error.kind == "unavailable" and bool(OVERLOADED.search(error.message))


def is_model_gone(error: ProviderError) -> bool:
    """The error says the requested model does not exist (any more)."""
    if error.kind not in ("unavailable", "bad_request"):
        return False
    return bool(MODEL_GONE.search(error.message))


class AutoModel:
    def __init__(
        self,
        info: ProviderInfo,
        preferred: list[str],
        list_models: Callable[[str], Awaitable[list[str]]],
        prefer: re.Pattern[str] | None = None,
    ) -> None:
        self._info = info
        self._preferred = preferred
        self._list = list_models
        self._prefer = prefer
        # The replacement for a retired default model, by API key.
        self._picked: dict[str, str] = {}

    def current(self, options: LlmOptions, key: str) -> str:
        return options.get("model") or self._picked.get(key) or self._info.default_model or ""

    async def run(self, options: LlmOptions, key: str, call: Callable[[str], Awaitable[T]]) -> T:
        """Runs `call` with the model; with available ones if a default model is gone.

        An overloaded default model is also swapped for the next available one for this
        request, without remembering the swap: the default comes back once it is free.
        """
        model = self.current(options, key)
        tried: list[str] = []
        gone = False
        models: list[str] | None = None
        while True:
            try:
                result = await call(model)
            except ProviderError as exc:
                if options.get("model"):
                    raise
                if is_model_gone(exc):
                    gone = True
                elif not is_overloaded(exc):
                    raise
                tried.append(model)
                if len(tried) >= MAX_MODEL_TRIES:
                    raise
                if models is None:
                    models = await self._list(key)
                left = [m for m in models if m not in tried]
                # A model the service itself suggests comes first, if the key can use it.
                preferred = [*suggested_models(exc.message), *self._preferred]
                next_model = pick_model(left, preferred, self._prefer)
                if next_model is None:
                    raise
                log.warning(
                    "%s: model %s failed (%s), trying %s",
                    self._info.id,
                    model,
                    exc.message[:120],
                    next_model,
                )
                model = next_model
                continue
            if gone:
                self._picked[key] = model
            return result

    def health(self, options: LlmOptions, key: str, models: list[str]) -> HealthStatus:
        """The health of a service given its models: the chosen model, or a picked one."""
        if options.get("model"):
            model = options["model"]
            if model not in models:
                return HealthStatus(
                    ok=False, message=f"model {model} is not available", models=models
                )
            return HealthStatus(ok=True, message=model, models=models)
        current = self.current(options, key)
        picked = current if current in models else pick_model(models, self._preferred, self._prefer)
        if picked is None:
            return HealthStatus(ok=False, message="no suitable model is available", models=models)
        if picked == self._info.default_model:
            self._picked.pop(key, None)
        else:
            self._picked[key] = picked
        return HealthStatus(ok=True, message=picked, models=models)


# -- a real request for the Settings check -------------------------------------------------
PROBE: list[Message] = [{"role": "user", "content": "Reply with the single word: OK"}]


async def probe(
    provider: LlmProvider, key: str | None, options: LlmOptions, status: HealthStatus
) -> HealthStatus:
    """Checks that the service really generates text, not only lists its models.

    Jobs failed while the check was green: a model list needs no plan or free capacity, a
    generation does (Mistral 402 without a plan, Gemini 503 when overloaded). An empty or
    odd answer still proves the service generates, so only refusals fail the check.
    """
    if not status.ok:
        return status
    try:
        await provider.generate(PROBE, key=key, options=options, temperature=0.0, max_tokens=256)
    except ProviderError as exc:
        if exc.kind == "bad_response":
            return status
        return HealthStatus(
            ok=False,
            message=f"{exc.kind}: the model list answers, but generation fails: {exc.message}",
            models=status.models,
        )
    return status
