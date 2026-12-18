"""Pictures from kie.ai (paid, the user's key; ADR 0071).

Each model takes its own input fields; the ones below make a 16:9 landscape picture (9:16 for
a Short, ADR 0087). The prices are approximate (kie.ai's price list, 2026-12) and only shown
before a job: the balance on kie.ai is the real measure.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..kie import KEY_NAME, PRICING_URL, KieClient, Progress, Sleep, credits_to_usd, require_key
from .comfyui import HEIGHT, WIDTH, GeneratedImage

TIMEOUT_S = 300
MAX_BYTES = 30 * 1024 * 1024
TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


def _nano_banana(prompt: str, seed: int, tall: bool = False) -> dict[str, Any]:
    return {"prompt": prompt, "output_format": "png", "image_size": "9:16" if tall else "16:9"}


def _seedream(prompt: str, seed: int, tall: bool = False) -> dict[str, Any]:
    return {
        "prompt": prompt,
        "image_size": "portrait_16_9" if tall else "landscape_16_9",
        "image_resolution": "1K",
        "max_images": 1,
        "seed": seed,
    }


def _ideogram(prompt: str, seed: int, tall: bool = False) -> dict[str, Any]:
    size = "portrait_16_9" if tall else "landscape_16_9"
    return {"prompt": prompt, "rendering_speed": "TURBO", "image_size": size}


def _generic(prompt: str, seed: int, tall: bool = False) -> dict[str, Any]:
    return {"prompt": prompt, "aspect_ratio": "9:16" if tall else "16:9"}


# Model id → (input builder, approximate USD per picture). The first is the default.
MODELS = {
    "google/nano-banana": (_nano_banana, 0.02),
    "bytedance/seedream-v4-text-to-image": (_seedream, 0.025),
    "ideogram/v3-text-to-image": (_ideogram, 0.0175),
}
DEFAULT_MODEL = next(iter(MODELS))


class KieImageProvider:
    info = ProviderInfo(
        id="kie_image",
        category="image",
        mode="user_key",
        name="kie.ai (paid: Nano Banana, Seedream…)",
        license="kie.ai",
        needs_key=True,
        key_url=PRICING_URL,
        default_model=DEFAULT_MODEL,
        prices={m: price for m, (_, price) in MODELS.items()},
        price_unit="image",
        key_name=KEY_NAME,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.http = http
        self.kie = KieClient(http, "kie_image", sleep)

    @staticmethod
    def model(options: dict[str, str] | None) -> str:
        return ((options or {}).get("model") or DEFAULT_MODEL).strip()

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        key = require_key("kie_image", (options or {}).get("key"))
        credits = await self.kie.credits(key)
        message = f"{self.model(options)} · {credits:g} credits (≈ ${credits_to_usd(credits):g})"
        return HealthStatus(ok=True, message=message, models=list(MODELS))

    async def balance_usd(self, options: dict[str, str] | None = None) -> float:
        """What is left on kie.ai, in USD: read before and after work to know the real cost."""
        key = require_key(self.info.id, (options or {}).get("key"))
        return credits_to_usd(await self.kie.credits(key))

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Nothing to free: the pictures are made on kie.ai."""

    async def generate(
        self,
        prompt: str,
        *,
        seed: int,
        width: int = WIDTH,
        height: int = HEIGHT,
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
        reference: tuple[str, bytes] | None = None,
        reference_weight: float = 0.6,
        negative: str = "",
    ) -> GeneratedImage:
        key = require_key("kie_image", (options or {}).get("key"))
        model = self.model(options)
        build = MODELS.get(model, (_generic, 0.0))[0]
        urls = await self.kie.run(
            key, model, build(prompt, seed, height > width), timeout_s=TIMEOUT_S, progress=progress
        )
        try:
            response = await self.http.get(urls[0], timeout=120, follow_redirects=True)
        except httpx.HTTPError as exc:
            raise ProviderError("kie_image", "unavailable", f"download: {exc}") from exc
        media_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
        ext = TYPES.get(media_type) or urls[0].rsplit(".", 1)[-1].lower()
        if response.status_code != 200 or ext not in TYPES.values() or not response.content:
            raise ProviderError("kie_image", "bad_response", f"not a picture: {media_type}")
        if len(response.content) > MAX_BYTES:
            raise ProviderError("kie_image", "bad_response", "picture too large")
        return GeneratedImage(
            download_url=urls[0],
            width=width,
            height=height,
            seed=seed,
            model=model,
            prompt=prompt,
            data=response.content,
            extension="jpg" if ext == "jpeg" else ext,
        )
