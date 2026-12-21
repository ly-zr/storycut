"""Depth estimators (ADR 0053): how near each point of a picture is, for the 2.5D parallax."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import httpx
import numpy as np
from PIL import Image

from ..base import ProviderInfo
from .depth_anything import DepthAnything


class DepthEstimator(Protocol):
    info: ProviderInfo

    async def ensure(
        self,
        progress: Callable[[float, str], None] | None = None,
        check_cancelled: Callable[[], None] | None = None,
    ) -> None: ...

    def estimate(self, image: Image.Image) -> np.ndarray:
        """Nearness 0..1 (1 the nearest), any size with the picture's proportions."""
        ...


def build_depth(http: httpx.AsyncClient, cache_dir: Path) -> dict[str, DepthEstimator]:
    return {"depth_anything_v2_small": DepthAnything(http, cache_dir / "depth")}


__all__ = ["DepthAnything", "DepthEstimator", "build_depth"]
