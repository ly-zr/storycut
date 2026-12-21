"""Pollinations: free online image generation without a key (ADR 0044).

https://pollinations.ai answers `GET https://image.pollinations.ai/prompt/{prompt}` with a
picture (JPEG). Anonymous use is rate limited (one picture at a time, a short pause between
them), so a 429 answer is waited out and tried again. The prompt leaves the computer: the
provider is off until the user turns it on.

Only models whose licenses allow monetized videos are offered: `flux` (FLUX.1-schnell, Apache
2.0) is the default; `turbo` (SDXL-Turbo, non-commercial) is refused.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from urllib.parse import quote, urlencode

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .comfyui import HEIGHT, WIDTH, GeneratedImage

log = logging.getLogger(__name__)

BASE_URL = "https://image.pollinations.ai"
DEFAULT_MODEL = "flux"
# Models whose pictures may not be used in monetized videos.
REFUSED_MODELS = {"turbo"}
# A generic name of the app, not of the user (the service asks apps to say who they are).
REFERRER = "storycut"
TIMEOUT_S = 180
RETRIES = 3
RETRY_WAIT_S = 12.0
MAX_BYTES = 30 * 1024 * 1024
TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}

Progress = Callable[[float, str], None]
Sleep = Callable[[float], Awaitable[None]]


def model_of(options: dict[str, str] | None) -> str:
    model = ((options or {}).get("model") or DEFAULT_MODEL).strip()
    if model in REFUSED_MODELS:
        raise ProviderError(
            "pollinations",
            "bad_request",
            f"{model} is not allowed in monetized videos; use {DEFAULT_MODEL}",
        )
    return model


def picture_url(base: str, prompt: str, seed: int, model: str, width: int, height: int) -> str:
    query = urlencode(
        {
            "width": width,
            "height": height,
            "seed": seed,
            "model": model,
            "nologo": "true",
            "private": "true",
            "enhance": "false",
            "referrer": REFERRER,
        }
    )
    return f"{base}/prompt/{quote(prompt, safe='')}?{query}"


class PollinationsProvider:
    info = ProviderInfo(
        id="pollinations",
        category="image",
        mode="free_api",
        name="Pollinations (FLUX online)",
        license="Pollinations",
        needs_key=False,
        key_url="https://pollinations.ai",
        default_model=DEFAULT_MODEL,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.http = http
        self._sleep = sleep

    @staticmethod
    def _base(options: dict[str, str] | None) -> str:
        return ((options or {}).get("base_url") or BASE_URL).rstrip("/")

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        base = self._base(options)
        model = model_of(options)
        try:
            response = await self.http.get(f"{base}/models", timeout=20)
        except httpx.HTTPError as exc:
            raise ProviderError("pollinations", "unavailable", f"no answer from {base}") from exc
        if response.status_code != 200:
            raise ProviderError(
                "pollinations",
                classify_status(response.status_code),
                f"HTTP {response.status_code}",
            )
        try:
            listed = response.json()
        except ValueError:
            listed = []
        models = [m for m in listed if isinstance(m, str) and m not in REFUSED_MODELS]
        if models and model not in models:
            # The public /models list lags behind: it has named only "sana" while flux still
            # draws, so a missing name is a note, not a failure.
            log.info("Pollinations does not list %s (lists %s)", model, models)
            models = [model, *models]
        return HealthStatus(ok=True, message=model, models=models)

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Nothing to free: the pictures are made on the service's computers."""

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
        """Makes one picture and downloads it. A reference and a negative prompt are not
        supported and are ignored (the style bible's rules then go into the prompt itself)."""
        model = model_of(options)
        if reference is not None:
            log.info("Pollinations has no IP-Adapter: the reference is not used")
        url = picture_url(self._base(options), prompt, seed, model, width, height)
        for attempt in range(RETRIES + 1):
            if progress:
                progress(0.2, f"Pollinations {model}")
            try:
                response = await self.http.get(url, timeout=TIMEOUT_S, follow_redirects=True)
            except httpx.HTTPError as exc:
                raise ProviderError("pollinations", "unavailable", f"no answer ({exc})") from exc
            if response.status_code == 429 and attempt < RETRIES:
                # Busy: anonymous use makes one picture at a time.
                if progress:
                    progress(0.1, "Pollinations: waiting for the queue")
                await self._sleep(RETRY_WAIT_S * (attempt + 1))
                continue
            if response.status_code != 200:
                # Only a dead service stops the other scenes; one bad answer does not.
                kind = "unavailable" if response.status_code >= 500 else "bad_response"
                if response.status_code in (401, 403, 429):
                    kind = classify_status(response.status_code)
                raise ProviderError("pollinations", kind, f"HTTP {response.status_code}")
            media_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
            ext = TYPES.get(media_type)
            data = response.content
            if ext is None or not data:
                raise ProviderError("pollinations", "bad_response", f"not a picture: {media_type}")
            if len(data) > MAX_BYTES:
                raise ProviderError("pollinations", "bad_response", "picture too large")
            return GeneratedImage(
                download_url=url,
                width=width,
                height=height,
                seed=seed,
                model=model,
                prompt=prompt,
                data=data,
                extension=ext,
            )
        raise ProviderError("pollinations", "quota", "the service stays busy")
