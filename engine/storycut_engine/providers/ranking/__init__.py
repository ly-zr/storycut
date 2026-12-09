"""Rankers of found media (ADR 0050): models that tell how well a picture fits a scene."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import httpx

from ..settings import ProviderSettings
from .clip import ClipRanker
from .clip_tokenizer import ClipTokenizer


def build_rankers(http: httpx.AsyncClient, cache_dir: Path) -> dict[str, ClipRanker]:
    return {"clip": ClipRanker(http, cache_dir / "clip")}


class Rankers:
    """The rankers of the user's settings: the first enabled one compares pictures."""

    def __init__(
        self, providers: dict[str, ClipRanker], settings: Callable[[], ProviderSettings]
    ) -> None:
        self.providers = providers
        self._settings = settings

    def active(self) -> ClipRanker | None:
        for entry in self._settings().ranking:
            provider = self.providers.get(entry.id)
            if provider is not None and entry.enabled:
                return provider
        return None


__all__ = ["ClipRanker", "ClipTokenizer", "Rankers", "build_rankers"]
