"""Upscalers (ADR 0054): more pixels for small archive photos."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import httpx
from PIL import Image

from ..base import ProviderInfo
from .real_esrgan import RealEsrgan, UpscaleCancelledError


class Upscaler(Protocol):
    info: ProviderInfo
    # How many times larger each side comes out.
    scale: int

    async def ensure(
        self,
        progress: Callable[[float, str], None] | None = None,
        check_cancelled: Callable[[], None] | None = None,
    ) -> None: ...

    def upscale(
        self,
        image: Image.Image,
        report: Callable[[float, str], None] | None = None,
        stop: Callable[[], bool] | None = None,
    ) -> Image.Image: ...


def build_upscalers(http: httpx.AsyncClient, cache_dir: Path) -> dict[str, Upscaler]:
    return {"real_esrgan_general_x4v3": RealEsrgan(http, cache_dir / "upscale")}


__all__ = ["RealEsrgan", "UpscaleCancelledError", "Upscaler", "build_upscalers"]
