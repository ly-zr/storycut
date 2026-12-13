"""Cloudflare Workers AI: free FLUX pictures with the user's own account (ADR 0071).

The free plan gives 10,000 "neurons" a day (reset at 00:00 UTC): about 250 FLUX.1-schnell
pictures, or about 60 FLUX.2-klein-4B pictures at 1344x768. The key is the account id and an
API token with the "Workers AI" permission, saved together as `ACCOUNT_ID:TOKEN`.

FLUX.1-schnell makes square 1024x1024 pictures: the middle 16:9 band is cut out and scaled
to the frame. FLUX.2-klein-4B takes the size directly (multipart input). Both models are
Apache 2.0, so the pictures may be used in monetized videos.

With a server address (`base_url`) the pictures come from the user's StoryCut Worker
(worker/storycut-worker.js, ADR 0072) instead: the key is then the Worker's own secret, and the
same Worker serves the web version.
"""

from __future__ import annotations

import base64
import io
from typing import Any

import httpx
from PIL import Image

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .comfyui import HEIGHT, WIDTH, GeneratedImage, Progress

API_URL = "https://api.cloudflare.com/client/v4"
SCHNELL = "@cf/black-forest-labs/flux-1-schnell"
KLEIN = "@cf/black-forest-labs/flux-2-klein-4b"
MODELS = [SCHNELL, KLEIN]
TIMEOUT_S = 120


def split_key(key: str | None) -> tuple[str, str]:
    """`ACCOUNT_ID:TOKEN` → the two parts."""
    account, _, token = (key or "").strip().partition(":")
    if not account or not token:
        raise ProviderError(
            "cloudflare",
            "no_key",
            "save the key as ACCOUNT_ID:API_TOKEN (Settings → AI providers → Cloudflare)",
        )
    return account.strip(), token.strip()


def to_frame(data: bytes, width: int, height: int) -> bytes:
    """The middle of a square picture, cut to the frame's shape and size, as PNG.

    A wide frame keeps a band of rows, a tall one (a Short, ADR 0087) a band of columns.
    """
    picture = Image.open(io.BytesIO(data)).convert("RGB")
    pw, ph = picture.size
    band = min(ph, round(pw * height / width))
    top = (ph - band) // 2
    cols = min(pw, round(ph * width / height))
    left = (pw - cols) // 2
    box = (0, top, pw, top + band) if width >= height else (left, 0, left + cols, ph)
    framed = picture.crop(box).resize((width, height), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    framed.save(out, format="PNG")
    return out.getvalue()


class CloudflareImageProvider:
    info = ProviderInfo(
        id="cloudflare",
        category="image",
        mode="free_api",
        name="Cloudflare Workers AI (FLUX, free daily quota)",
        license="Apache-2.0",
        needs_key=True,
        key_url="https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
        default_model=SCHNELL,
    )

    def __init__(self, http: httpx.AsyncClient) -> None:
        self.http = http

    @staticmethod
    def model(options: dict[str, str] | None) -> str:
        return ((options or {}).get("model") or SCHNELL).strip()

    async def _post(self, account: str, token: str, model: str, **kwargs: Any) -> Any:
        url = f"{API_URL}/accounts/{account}/ai/run/{model}"
        try:
            response = await self.http.post(
                url, headers={"Authorization": f"Bearer {token}"}, timeout=TIMEOUT_S, **kwargs
            )
        except httpx.HTTPError as exc:
            raise ProviderError("cloudflare", "unavailable", f"no answer ({exc})") from exc
        if response.status_code != 200:
            text = response.text[:300]
            kind = classify_status(response.status_code)
            if "neurons" in text.lower() or "limit" in text.lower():
                kind = "quota"  # the free daily quota is used up
            raise ProviderError("cloudflare", kind, f"HTTP {response.status_code}: {text}")
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderError("cloudflare", "bad_response", "not JSON") from exc

    @staticmethod
    def worker(options: dict[str, str] | None) -> tuple[str, str] | None:
        """The StoryCut Worker's address and secret, when the settings give an address."""
        base = ((options or {}).get("base_url") or "").strip().rstrip("/")
        if not base:
            return None
        if not base.startswith("https://") and not base.startswith("http://127.0.0.1"):
            raise ProviderError(
                "cloudflare", "bad_request", "the Worker address must start with https://"
            )
        token = ((options or {}).get("key") or "").strip()
        if not token:
            raise ProviderError(
                "cloudflare", "no_key", "save the Worker's STORYCUT_TOKEN as the Cloudflare key"
            )
        return base, token

    async def _worker_call(
        self, base: str, token: str, method: str, path: str, **kwargs: Any
    ) -> httpx.Response:
        try:
            response = await self.http.request(
                method,
                f"{base}{path}",
                headers={"Authorization": f"Bearer {token}"},
                timeout=TIMEOUT_S,
                **kwargs,
            )
        except httpx.HTTPError as exc:
            raise ProviderError("cloudflare", "unavailable", f"no answer ({exc})") from exc
        if response.status_code != 200:
            try:
                body = response.json()
                kind = str(body.get("kind") or classify_status(response.status_code))
                text = str(body.get("error") or "")
            except ValueError:
                kind, text = classify_status(response.status_code), response.text[:300]
            raise ProviderError("cloudflare", kind, f"Worker HTTP {response.status_code}: {text}")
        return response

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        worker = self.worker(options)
        if worker:
            await self._worker_call(*worker, "GET", "/health")
            return HealthStatus(ok=True, message=f"Worker · {self.model(options)}", models=MODELS)
        _, token = split_key((options or {}).get("key"))
        try:
            response = await self.http.get(
                f"{API_URL}/user/tokens/verify",
                headers={"Authorization": f"Bearer {token}"},
                timeout=20,
            )
        except httpx.HTTPError as exc:
            raise ProviderError("cloudflare", "unavailable", f"no answer ({exc})") from exc
        if response.status_code != 200:
            raise ProviderError(
                "cloudflare", classify_status(response.status_code), "the token is not valid"
            )
        return HealthStatus(ok=True, message=self.model(options), models=MODELS)

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Nothing to free: the pictures are made on Cloudflare."""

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
        model = self.model(options)
        if progress:
            progress(0.2, f"Cloudflare {model.rsplit('/', 1)[-1]}")
        worker = self.worker(options)
        if worker:
            asked = {"prompt": prompt[:2048], "model": model, "width": width, "height": height}
            response = await self._worker_call(
                *worker, "POST", "/image", json={**asked, "seed": seed}
            )
            return self._picture(response.content, prompt, seed, width, height, model)
        account, token = split_key((options or {}).get("key"))
        if model == KLEIN:
            fields = {
                "prompt": prompt[:2048],
                "width": str(width - width % 16),
                "height": str(height - height % 16),
                "seed": str(seed),
            }
            body = await self._post(
                account, token, model, files={k: (None, v) for k, v in fields.items()}
            )
        else:
            body = await self._post(
                account, token, model, json={"prompt": prompt[:2048], "steps": 6}
            )
        encoded = ((body or {}).get("result") or {}).get("image")
        if not encoded:
            raise ProviderError("cloudflare", "bad_response", "no picture in the answer")
        try:
            raw = base64.b64decode(encoded)
        except ValueError as exc:
            raise ProviderError("cloudflare", "bad_response", f"not a picture ({exc})") from exc
        return self._picture(raw, prompt, seed, width, height, model)

    @staticmethod
    def _picture(
        raw: bytes, prompt: str, seed: int, width: int, height: int, model: str
    ) -> GeneratedImage:
        try:
            data = to_frame(raw, width, height)
        except (ValueError, OSError) as exc:
            raise ProviderError("cloudflare", "bad_response", f"not a picture ({exc})") from exc
        return GeneratedImage(
            download_url="",
            width=width,
            height=height,
            seed=seed,
            model=model.rsplit("/", 1)[-1],
            prompt=prompt,
            data=data,
            extension="png",
        )
