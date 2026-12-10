"""LLM provider interface."""

from __future__ import annotations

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
        """Runs `call` with the model; with available ones if a default model is gone."""
        model = self.current(options, key)
        tried: list[str] = []
        models: list[str] | None = None
        while True:
            try:
                result = await call(model)
            except ProviderError as exc:
                if options.get("model") or not is_model_gone(exc):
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
                log.warning("%s: model %s is gone, trying %s", self._info.id, model, next_model)
                model = next_model
                continue
            if tried:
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
