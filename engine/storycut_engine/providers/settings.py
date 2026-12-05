"""Provider settings (chain order, models, endpoints) kept in <data dir>/providers.json.

Keys are not here: they live in the system secret storage (see secrets.py).
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

log = logging.getLogger(__name__)

DEFAULT_LLM_CHAIN = ("gemini", "groq", "openrouter", "ollama")


class ChainEntry(BaseModel):
    id: str
    enabled: bool = True
    model: str = ""  # empty: the provider's default
    base_url: str = ""  # for local servers (Ollama)


def _default_llm() -> list[ChainEntry]:
    # Ollama needs a separate install, so it starts disabled.
    return [ChainEntry(id=pid, enabled=pid != "ollama") for pid in DEFAULT_LLM_CHAIN]


class ProviderSettings(BaseModel):
    llm: list[ChainEntry] = Field(default_factory=_default_llm)

    def normalized(self, known_llm: list[str]) -> ProviderSettings:
        """Drops unknown providers and appends newly added ones (disabled) at the end."""
        seen = [e for e in self.llm if e.id in known_llm]
        ids = {e.id for e in seen}
        seen += [ChainEntry(id=pid, enabled=False) for pid in known_llm if pid not in ids]
        return ProviderSettings(llm=seen)


class SettingsStore:
    def __init__(self, path: Path) -> None:
        self._path = path

    def load(self) -> ProviderSettings:
        try:
            return ProviderSettings.model_validate_json(self._path.read_text("utf-8"))
        except FileNotFoundError:
            return ProviderSettings()
        except (ValidationError, ValueError, OSError) as exc:
            log.warning("Ignoring broken %s: %s", self._path, exc)
            return ProviderSettings()

    def save(self, settings: ProviderSettings) -> None:
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings.model_dump(), indent=2), "utf-8")
        os.replace(tmp, self._path)
