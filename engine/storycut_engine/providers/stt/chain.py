"""Speech recognition with fallback: the local model first, then online providers.

Unlike the voice, word timings may come from any recognizer, so switching is safe.
"""

from __future__ import annotations

import logging
from pathlib import Path

from ..base import ProviderError, ProviderInfo
from ..limits import report_worker
from .base import Progress, RecognizedWord, SttProvider

log = logging.getLogger(__name__)

# Errors after which the next provider is tried; a broken file fails everywhere.
_FALLBACK = {"no_key", "auth", "billing", "quota", "unavailable"}


class SttChain:
    def __init__(self, providers: list[SttProvider]) -> None:
        self.providers = providers
        self.info: ProviderInfo = providers[0].info

    def unavailable_reason(self) -> str | None:
        reasons = [p.unavailable_reason() for p in self.providers]
        if any(r is None for r in reasons):
            return None
        return "no speech recognizer can run: " + "; ".join(
            f"{p.info.name}: {r}" for p, r in zip(self.providers, reasons, strict=True)
        )

    async def transcribe(
        self, path: Path, language: str, *, prompt: str | None, progress: Progress
    ) -> list[RecognizedWord]:
        errors: list[str] = []
        for provider in self.providers:
            reason = provider.unavailable_reason()
            if reason:
                errors.append(f"{provider.info.name}: {reason}")
                continue
            try:
                words = await provider.transcribe(path, language, prompt=prompt, progress=progress)
                report_worker(provider.info.name)
                return words
            except ProviderError as exc:
                if exc.kind not in _FALLBACK:
                    raise
                log.warning("Speech recognizer %s failed, trying the next: %s", exc.provider, exc)
                errors.append(f"{provider.info.name}: {exc.kind}: {exc.message}")
        raise ProviderError("stt", "unavailable", "; ".join(errors) or "no speech recognizer")
