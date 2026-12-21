"""Clips from a picture on kie.ai (paid, the user's key; ADR 0071).

The start picture is uploaded to kie.ai, a task makes a 5-second clip (10 s where the clip
needs it and the model can), and the clip's address is returned; the animate job downloads it
at once (kie.ai keeps files for 14 days). Prices are approximate, in USD per second.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderInfo
from ..image.comfyui import Progress
from ..kie import KEY_NAME, PRICING_URL, KieClient, Sleep, credits_to_usd, require_key
from .wan import FPS, GeneratedVideo

TIMEOUT_S = 900

Build = Callable[[str, str, int, int], dict[str, Any]]


def _wan(prompt: str, image: str, seconds: int, seed: int) -> dict[str, Any]:
    return {"prompt": prompt, "image_url": image, "resolution": "720p", "seed": seed}


def _kling(prompt: str, image: str, seconds: int, seed: int) -> dict[str, Any]:
    return {"prompt": prompt, "image_url": image, "duration": str(seconds)}


def _seedance(prompt: str, image: str, seconds: int, seed: int) -> dict[str, Any]:
    return {
        "prompt": prompt,
        "image_url": image,
        "resolution": "720p",
        "duration": str(seconds),
        "seed": seed,
    }


def _hailuo(prompt: str, image: str, seconds: int, seed: int) -> dict[str, Any]:
    return {"prompt": prompt, "image_url": image, "duration": "6" if seconds <= 6 else "10"}


# Model id → (input builder, approximate USD per second, longest clip in seconds).
MODELS: dict[str, tuple[Build, float, int]] = {
    "wan/2-2-a14b-image-to-video-turbo": (_wan, 0.08, 5),
    "kling/v2-1-standard": (_kling, 0.05, 10),
    "bytedance/v1-lite-image-to-video": (_seedance, 0.04, 10),
    "hailuo/02-image-to-video-standard": (_hailuo, 0.05, 10),
}
DEFAULT_MODEL = next(iter(MODELS))


def seconds_for(frames: int, longest: int) -> int:
    """The clip length to order: 5 s, or 10 s when the clip needs more and the model can."""
    needed = frames / FPS
    return 10 if needed > 5.05 and longest >= 10 else 5


class KieVideoProvider:
    info = ProviderInfo(
        id="kie_video",
        category="video",
        mode="user_key",
        name="kie.ai (paid: Wan, Kling, Seedance, Hailuo)",
        license="kie.ai",
        needs_key=True,
        key_url=PRICING_URL,
        default_model=DEFAULT_MODEL,
        prices={m: price for m, (_, price, _) in MODELS.items()},
        price_unit="second",
        key_name=KEY_NAME,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.kie = KieClient(http, "kie_video", sleep)

    @staticmethod
    def model(options: dict[str, str] | None) -> str:
        return ((options or {}).get("model") or DEFAULT_MODEL).strip()

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        key = require_key("kie_video", (options or {}).get("key"))
        credits = await self.kie.credits(key)
        message = f"{self.model(options)} · {credits:g} credits (≈ ${credits_to_usd(credits):g})"
        return HealthStatus(ok=True, message=message, models=list(MODELS))

    async def balance_usd(self, options: dict[str, str] | None = None) -> float:
        """What is left on kie.ai, in USD: read before and after work to know the real cost."""
        key = require_key(self.info.id, (options or {}).get("key"))
        return credits_to_usd(await self.kie.credits(key))

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Nothing to free: the clips are made on kie.ai."""

    async def animate(
        self,
        picture: tuple[str, bytes],
        prompt: str,
        *,
        seed: int,
        frames: int,
        size: str = "hd",
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
    ) -> GeneratedVideo:
        key = require_key("kie_video", (options or {}).get("key"))
        model = self.model(options)
        build, _, longest = MODELS.get(model, (_kling, 0.0, 10))
        seconds = seconds_for(frames, longest)
        if progress:
            progress(0.02, "kie.ai: uploading the picture")
        image = await self.kie.upload(key, picture[0], picture[1], "image/png")
        urls = await self.kie.run(
            key, model, build(prompt, image, seconds, seed), timeout_s=TIMEOUT_S, progress=progress
        )
        return GeneratedVideo(
            download_url=urls[0],
            width=1280,
            height=720,
            frames=seconds * FPS,
            fps=FPS,
            seed=seed,
            model=model,
            prompt=prompt,
        )
