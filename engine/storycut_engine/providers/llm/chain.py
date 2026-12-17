"""Runs a request on the first LLM provider of the user's chain that can serve it."""

from __future__ import annotations

import logging
from collections.abc import Callable

from ..base import ProviderError
from ..limits import LIMITS, report_worker, worker_label
from ..secrets import SecretStore
from ..settings import ProviderSettings
from .base import LlmOptions, LlmProvider, Message, model_of

log = logging.getLogger(__name__)


class NoProviderError(Exception):
    """Every provider of the chain failed; the message lists why, provider by provider."""

    def __init__(self, errors: list[ProviderError]) -> None:
        if errors:
            detail = "; ".join(f"{e.provider}: {e.kind} ({e.message})" for e in errors)
        else:
            detail = "no text provider is enabled — open Settings → AI providers"
        super().__init__(f"no text provider could answer: {detail}")
        self.errors = errors


class LlmChain:
    def __init__(
        self,
        providers: dict[str, LlmProvider],
        settings: Callable[[], ProviderSettings],
        secrets: SecretStore,
    ) -> None:
        self.providers = providers
        self._settings = settings
        self._secrets = secrets

    def key_for(self, provider_id: str) -> str | None:
        provider = self.providers.get(provider_id)
        name = (provider.info.key_name if provider else None) or provider_id
        return self._secrets.get(f"{name}.api_key")

    async def generate(
        self,
        messages: list[Message],
        *,
        json_mode: bool = False,
        temperature: float = 0.8,
        max_tokens: int = 8192,
    ) -> tuple[str, str]:
        """Returns (text, provider id)."""
        errors: list[ProviderError] = []
        for entry in self._settings().llm:
            provider = self.providers.get(entry.id)
            if provider is None or not entry.enabled:
                continue
            key = self.key_for(entry.id)
            if provider.info.needs_key and not key:
                errors.append(ProviderError(entry.id, "no_key", "API key is not set"))
                continue
            if (remembered := LIMITS.blocked(entry.id)) is not None:
                errors.append(remembered)
                continue
            options: LlmOptions = {"model": entry.model, "base_url": entry.base_url}
            if entry.id == "workers_ai" and not entry.base_url:
                options["base_url"] = worker_url(self._settings())
            try:
                text = await provider.generate(
                    messages,
                    key=key,
                    options=options,
                    json_mode=json_mode,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
            except ProviderError as exc:
                log.warning("LLM provider %s failed, trying the next: %s", entry.id, exc)
                LIMITS.note(exc)
                errors.append(exc)
                continue
            passed = [e for e in errors if e.kind != "no_key"]
            report_worker(
                worker_label(provider.info.name, model_of(provider.info, options)), passed
            )
            return text, entry.id
        raise NoProviderError(errors)


def worker_url(settings: ProviderSettings) -> str:
    """The StoryCut Worker address of the Cloudflare picture provider (ADR 0125): Workers AI
    text goes through the same Worker unless its own entry names another one."""
    entry = next((e for e in settings.image if e.id == "cloudflare"), None)
    return entry.base_url if entry else ""
