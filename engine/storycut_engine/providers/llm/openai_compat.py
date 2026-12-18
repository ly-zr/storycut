"""Services with an OpenAI-compatible chat API: Groq, Mistral, Cerebras, OpenRouter (free),
NVIDIA NIM and Cloudflare Workers AI (ADR 0125)."""

from __future__ import annotations

import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..settings import CustomLlm
from .base import AutoModel, LlmOptions, Message, get_json, post_json, require_key


class OpenAiCompatibleProvider:
    def __init__(
        self,
        http: httpx.AsyncClient,
        info: ProviderInfo,
        base_url: str,
        supports_json_mode: bool,
        preferred: list[str],
        prefer: re.Pattern[str] | None = None,
        model_filter: str | None = None,
    ) -> None:
        self._http = http
        self.info = info
        self._base_url = base_url
        self._json_mode = supports_json_mode
        self._model_filter = model_filter
        self._auto = AutoModel(info, preferred, self._models, prefer)

    def _endpoint(self, key: str) -> tuple[str, str]:
        """The API's base address and the bearer token for this key."""
        return self._base_url, key

    def _remember(self, key: str, options: LlmOptions) -> None:
        """Keeps the request's server address for `_models` (a Worker, Workers AI)."""

    def _headers(self, key: str) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {self._endpoint(key)[1]}"}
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
        self._remember(api_key, options)

        async def call(model: str) -> str:
            body: dict[str, Any] = {
                "model": model,
                "messages": list(messages),
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
            # Reasoning models spend the answer's tokens on thinking: keep it short.
            if "gpt-oss" in model:
                body["reasoning_effort"] = "low"
            url = f"{self._endpoint(api_key)[0]}/chat/completions"
            headers = self._headers(api_key)
            if json_mode and self._json_mode:
                body["response_format"] = {"type": "json_object"}
                try:
                    data = await post_json(self._http, self.info.id, url, body, headers=headers)
                except ProviderError as exc:
                    # Strict JSON mode refuses some long answers (Groq: json_validate_failed);
                    # the prompt asks for JSON anyway and the answer is parsed leniently.
                    if "json_validate_failed" not in exc.message:
                        raise
                    del body["response_format"]
                    data = await post_json(self._http, self.info.id, url, body, headers=headers)
            else:
                data = await post_json(self._http, self.info.id, url, body, headers=headers)
            if "error" in data:
                raise ProviderError(self.info.id, "unavailable", str(data["error"])[:300])
            return extract_text(self.info.id, data)

        return await self._auto.run(options, api_key, call)

    async def _models(self, api_key: str) -> list[str]:
        data = await get_json(
            self._http, self.info.id, f"{self._endpoint(api_key)[0]}/models", self._headers(api_key)
        )
        models = [str(m.get("id")) for m in data.get("data", [])]  # type: ignore[union-attr]
        if self._model_filter:
            models = [m for m in models if self._model_filter in m]
        return models

    async def health(self, *, key: str | None, options: LlmOptions) -> HealthStatus:
        api_key = require_key(self.info, key)
        self._remember(api_key, options)
        return self._auto.health(options, api_key, await self._models(api_key))


async def openrouter_credits(http: httpx.AsyncClient, key: str) -> dict[str, float]:
    """OpenRouter's own report on a key: free requests left today, credits left (if any)."""
    try:
        response = await http.get(
            "https://openrouter.ai/api/v1/key",
            headers={"Authorization": f"Bearer {key}"},
            timeout=15.0,
        )
        data = response.json().get("data") or {}
    except (httpx.HTTPError, ValueError, AttributeError):
        return {}
    quota: dict[str, float] = {}
    remaining = data.get("limit_remaining")
    if isinstance(remaining, int | float):
        quota["credits"] = float(remaining)
    # Free models: 50 requests a day, 1000 once the account bought 10 credits (2025 rules).
    quota["requests_day_limit"] = 50.0 if data.get("is_free_tier", True) else 1000.0
    return quota


def extract_text(provider: str, data: dict[str, Any]) -> str:
    choices = data.get("choices") or []
    if not choices:
        raise ProviderError(provider, "bad_response", "no choices in the answer")
    text = (choices[0].get("message") or {}).get("content") or ""
    if not text:
        reason = choices[0].get("finish_reason")
        raise ProviderError(provider, "bad_response", f"empty answer ({reason})")
    return str(text)


# Preferred models, best first: the first is the default (same lists in the web engine).
GROQ_MODELS = [
    "openai/gpt-oss-120b",
    "moonshotai/kimi-k2-instruct-0905",
    "moonshotai/kimi-k2-instruct",
    "meta-llama/llama-4-maverick-17b-128e-instruct",
    "qwen/qwen3-32b",
    "llama-3.3-70b-versatile",
    "openai/gpt-oss-20b",
    "llama-3.1-8b-instant",
]
OPENROUTER_MODELS = [
    "meta-llama/llama-3.3-70b-instruct:free",
    "deepseek/deepseek-chat-v3.1:free",
    "openai/gpt-oss-120b:free",
    "qwen/qwen3-235b-a22b:free",
    "google/gemma-3-27b-it:free",
]
MISTRAL_MODELS = [
    "mistral-large-latest",
    "mistral-medium-latest",
    "mistral-small-latest",
    "open-mistral-nemo",
]
CEREBRAS_MODELS = [
    "gpt-oss-120b",
    "qwen-3-235b-a22b-instruct-2507",
    "llama-3.3-70b",
    "qwen-3-32b",
    "llama3.1-8b",
]

NVIDIA_MODELS = [
    "openai/gpt-oss-120b",
    "deepseek-ai/deepseek-v4-flash",
    "qwen/qwen3-next-80b-a3b-instruct",
    "meta/llama-3.3-70b-instruct",
    "nvidia/llama-3.3-nemotron-super-49b-v1.5",
]
# Models the free daily quota of Workers AI covers (some newer ones need the paid plan).
WORKERS_AI_MODELS = [
    "@cf/openai/gpt-oss-120b",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/mistralai/mistral-small-3.1-24b-instruct",
    "@cf/qwen/qwen3-30b-a3b-fp8",
    "@cf/openai/gpt-oss-20b",
]
CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"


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
            default_model=GROQ_MODELS[0],
        ),
        "https://api.groq.com/openai/v1",
        supports_json_mode=True,
        preferred=GROQ_MODELS,
        prefer=re.compile("gpt-oss|kimi|llama|qwen"),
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
            default_model=OPENROUTER_MODELS[0],
        ),
        "https://openrouter.ai/api/v1",
        # Free models differ in JSON-mode support; the prompt asks for JSON instead.
        supports_json_mode=False,
        preferred=OPENROUTER_MODELS,
        prefer=re.compile("llama|deepseek|qwen|gpt-oss|gemma"),
        model_filter=":free",
    )


def mistral(http: httpx.AsyncClient) -> OpenAiCompatibleProvider:
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id="mistral",
            category="llm",
            mode="free_api",
            name="Mistral",
            license="mistral",
            needs_key=True,
            key_url="https://console.mistral.ai/api-keys",
            languages=["en", "ru", "es", "de"],
            default_model=MISTRAL_MODELS[0],
        ),
        "https://api.mistral.ai/v1",
        supports_json_mode=True,
        preferred=MISTRAL_MODELS,
        prefer=re.compile("mistral-(large|medium|small)"),
    )


def cerebras(http: httpx.AsyncClient) -> OpenAiCompatibleProvider:
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id="cerebras",
            category="llm",
            mode="free_api",
            name="Cerebras",
            license="cerebras",
            needs_key=True,
            key_url="https://cloud.cerebras.ai/platform",
            languages=["en", "ru", "es", "de"],
            default_model=CEREBRAS_MODELS[0],
        ),
        "https://api.cerebras.ai/v1",
        supports_json_mode=True,
        preferred=CEREBRAS_MODELS,
        prefer=re.compile("gpt-oss|qwen|llama"),
    )


def nvidia(http: httpx.AsyncClient) -> OpenAiCompatibleProvider:
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id="nvidia",
            category="llm",
            mode="free_api",
            name="NVIDIA NIM",
            license="nvidia",
            needs_key=True,
            key_url="https://build.nvidia.com/settings/api-keys",
            languages=["en", "ru", "es", "de"],
            default_model=NVIDIA_MODELS[0],
        ),
        "https://integrate.api.nvidia.com/v1",
        # JSON mode differs between the hosted models; the prompt asks for JSON instead.
        supports_json_mode=False,
        preferred=NVIDIA_MODELS,
        prefer=re.compile("gpt-oss|deepseek|qwen|llama|nemotron"),
    )


class WorkersAiProvider(OpenAiCompatibleProvider):
    """Cloudflare Workers AI text models: the free daily quota shared with FLUX pictures.

    The key is the Cloudflare image key (key_name "cloudflare"): `ACCOUNT_ID:TOKEN` for the
    OpenAI-compatible REST API, or the StoryCut Worker's own secret when a Worker address is
    set (worker/storycut-worker.js serves /v1/chat/completions through its AI binding).
    """

    def __init__(self, http: httpx.AsyncClient) -> None:
        super().__init__(
            http,
            ProviderInfo(
                id="workers_ai",
                category="llm",
                mode="free_api",
                name="Cloudflare Workers AI",
                license="cloudflare",
                needs_key=True,
                key_name="cloudflare",
                key_url="https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
                languages=["en", "ru", "es", "de"],
                default_model=WORKERS_AI_MODELS[0],
            ),
            CLOUDFLARE_API,
            supports_json_mode=False,
            preferred=WORKERS_AI_MODELS,
            prefer=re.compile("gpt-oss|llama-3.3|mistral-small|qwen3"),
            model_filter="@cf/",
        )
        self._workers: dict[str, str] = {}

    def _remember(self, key: str, options: LlmOptions) -> None:
        worker = (options.get("base_url") or "").strip().rstrip("/")
        if worker:
            self._workers[key] = worker
        else:
            self._workers.pop(key, None)

    def _endpoint(self, key: str) -> tuple[str, str]:
        if worker := self._workers.get(key):
            return f"{worker}/v1", key
        account, _, token = key.strip().partition(":")
        if not account or not token:
            raise ProviderError(
                self.info.id,
                "no_key",
                "save the Cloudflare key as ACCOUNT_ID:API_TOKEN or set the Worker address",
            )
        return f"{CLOUDFLARE_API}/accounts/{account.strip()}/ai/v1", token.strip()

    async def _models(self, api_key: str) -> list[str]:
        if api_key in self._workers:
            return await super()._models(api_key)
        base, token = self._endpoint(api_key)
        account_url = base.removesuffix("/ai/v1")
        data = await get_json(
            self._http,
            self.info.id,
            f"{account_url}/ai/models/search?task=Text%20Generation&per_page=100",
            {"Authorization": f"Bearer {token}"},
        )
        found = data.get("result") or []
        return [str(m.get("name")) for m in found if isinstance(m, dict)]  # type: ignore[union-attr]


def workers_ai(http: httpx.AsyncClient) -> WorkersAiProvider:
    return WorkersAiProvider(http)


def custom(http: httpx.AsyncClient, service: CustomLlm) -> OpenAiCompatibleProvider:
    """A service the user added (ADR 0082): LM Studio, vLLM, OpenAI, DeepSeek, xAI and others.

    JSON mode is not asked for: services differ in support, and the prompt asks for JSON anyway.
    """
    model = service.model.strip()
    return OpenAiCompatibleProvider(
        http,
        ProviderInfo(
            id=service.id,
            category="llm",
            mode="user_key" if service.needs_key else "local",
            name=service.name,
            license="custom",
            needs_key=service.needs_key,
            languages=["en", "ru", "es", "de"],
            default_model=model or None,
        ),
        service.base_url.rstrip("/"),
        supports_json_mode=False,
        preferred=[model] if model else [],
    )
