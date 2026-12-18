"""Colorizers (ADR 0055): colors for black-and-white archive photos."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import httpx
from PIL import Image

from ..base import ProviderInfo
from .ddcolor import DDColor


class Colorizer(Protocol):
    info: ProviderInfo

    async def ensure(
        self,
        progress: Callable[[float, str], None] | None = None,
        check_cancelled: Callable[[], None] | None = None,
    ) -> None: ...

    def colorize(self, image: Image.Image) -> Image.Image: ...


def build_colorizers(http: httpx.AsyncClient, cache_dir: Path) -> dict[str, Colorizer]:
    return {"ddcolor": DDColor(http, cache_dir / "colorize")}


__all__ = ["Colorizer", "DDColor", "build_colorizers"]
