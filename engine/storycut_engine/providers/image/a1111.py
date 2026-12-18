"""Stable Diffusion WebUI (AUTOMATIC1111) and its forks Forge / reForge as an image generator
(ADR 0082): a local server the user runs with `--api`; StoryCut only calls its HTTP API.

`POST /sdapi/v1/txt2img` answers with base64 PNG pictures. The checkpoint is the server's own
(the user picks it there or in the model field); its license is the user's responsibility, as
with ComfyUI models (docs/licenses.md).
"""

from __future__ import annotations

import base64
import binascii
import logging
from collections.abc import Callable
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .comfyui import HEIGHT, NEGATIVE, WIDTH, GeneratedImage

log = logging.getLogger(__name__)

BASE_URL = "http://127.0.0.1:7860"
STEPS = 28
CFG = 6.0
SAMPLER = "DPM++ 2M"
TIMEOUT_S = 15 * 60
INSTALL_HINT = "start Stable Diffusion WebUI (A1111 or Forge) with the --api flag"

Progress = Callable[[float, str], None]


def txt2img_body(
    prompt: str, negative: str, seed: int, width: int, height: int, model: str
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "prompt": prompt,
        "negative_prompt": ", ".join(p for p in (negative, NEGATIVE) if p),
        "seed": seed,
        "width": width,
        "height": height,
        "steps": STEPS,
        "cfg_scale": CFG,
        "sampler_name": SAMPLER,
        "batch_size": 1,
        "n_iter": 1,
    }
    if model:
        # Switches the server's checkpoint for this picture only.
        body["override_settings"] = {"sd_model_checkpoint": model}
        body["override_settings_restore_afterwards"] = True
    return body


class A1111Provider:
    info = ProviderInfo(
        id="a1111",
        category="image",
        mode="local",
        name="Stable Diffusion WebUI (A1111 / Forge)",
        license="a1111",
        needs_key=False,
        key_url="https://github.com/AUTOMATIC1111/stable-diffusion-webui",
        vram_mb=4500,
    )

    def __init__(self, http: httpx.AsyncClient) -> None:
        self.http = http

    @staticmethod
    def _base(options: dict[str, str] | None) -> str:
        return ((options or {}).get("base_url") or BASE_URL).rstrip("/")

    async def _request(
        self, method: str, url: str, body: dict[str, Any] | None = None, timeout: float = 20
    ) -> Any:
        try:
            response = await self.http.request(method, url, json=body, timeout=timeout)
        except httpx.HTTPError as exc:
            raise ProviderError(
                "a1111", "unavailable", f"no answer from {url}; {INSTALL_HINT}"
            ) from exc
        if response.status_code == 404:
            raise ProviderError("a1111", "unavailable", f"no API at {url}; {INSTALL_HINT}")
        if response.status_code >= 400:
            raise ProviderError(
                "a1111",
                classify_status(response.status_code),
                f"HTTP {response.status_code}: {response.text[:200]}",
            )
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderError("a1111", "bad_response", "the answer is not JSON") from exc

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        listed = await self._request("GET", f"{self._base(options)}/sdapi/v1/sd-models")
        models = [str(m.get("title") or m.get("model_name")) for m in listed if isinstance(m, dict)]
        model = (options or {}).get("model", "").strip()
        if model and not any(model in m for m in models):
            return HealthStatus(
                ok=False, message=f"bad_request: no checkpoint {model}", models=models
            )
        if not models:
            return HealthStatus(ok=False, message="bad_request: the server has no checkpoints")
        return HealthStatus(ok=True, message=model or models[0], models=models)

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Unloads the checkpoint so the next heavy model has the video memory (6 GB laptops)."""
        try:
            await self._request("POST", f"{self._base(options)}/sdapi/v1/unload-checkpoint")
        except ProviderError as exc:
            log.info("A1111 did not unload its checkpoint: %s", exc)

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
        """One picture; a reference needs ControlNet extensions and is not used."""
        model = (options or {}).get("model", "").strip()
        if reference is not None:
            log.info("A1111: the reference picture is not used (no IP-Adapter through the API)")
        if progress:
            progress(0.1, "Stable Diffusion WebUI")
        base = self._base(options)
        data = await self._request(
            "POST",
            f"{base}/sdapi/v1/txt2img",
            txt2img_body(prompt, negative, seed, width, height, model),
            timeout=TIMEOUT_S,
        )
        images = data.get("images") if isinstance(data, dict) else None
        if not images:
            raise ProviderError("a1111", "bad_response", "no picture in the answer")
        try:
            png = base64.b64decode(str(images[0]).split(",")[-1])
        except (binascii.Error, ValueError) as exc:
            raise ProviderError("a1111", "bad_response", "the picture is not base64") from exc
        return GeneratedImage(
            download_url=f"{base}/sdapi/v1/txt2img",
            width=width,
            height=height,
            seed=seed,
            model=model or "a1111",
            prompt=prompt,
            data=png,
            extension="png",
        )
