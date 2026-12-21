"""Frees the VRAM other local servers hold before a GPU voice-over (ADR 0095).

Chatterbox runs in its own server and needs about 4 GB; on the reference 6 GB laptop it is
slow or fails while Ollama, ComfyUI or Stable Diffusion WebUI keep their models loaded. Each
of them has a call that unloads its models without stopping the server; the next request
that needs them loads them again. Only servers the user enabled are asked, and every failure
is ignored: a server that is not running holds no memory.
"""

from __future__ import annotations

import logging

import httpx

from ..providers.image.a1111 import BASE_URL as A1111_URL
from ..providers.image.comfyui import DEFAULT_URL as COMFYUI_URL
from ..providers.llm.ollama import DEFAULT_URL as OLLAMA_URL
from ..providers.settings import ChainEntry, ProviderSettings

log = logging.getLogger(__name__)

TIMEOUT_S = 5.0


def _enabled(chain: list[ChainEntry], provider_id: str) -> ChainEntry | None:
    return next((e for e in chain if e.id == provider_id and e.enabled), None)


def _base(entry: ChainEntry, default: str) -> str:
    return (entry.base_url or default).rstrip("/")


async def free_gpu_servers(http: httpx.AsyncClient, settings: ProviderSettings) -> list[str]:
    """Asks the enabled local servers to unload their models; returns what was unloaded."""
    freed: list[str] = []

    if entry := _enabled(settings.llm, "ollama"):
        base = _base(entry, OLLAMA_URL)
        try:
            response = await http.get(f"{base}/api/ps", timeout=TIMEOUT_S)
            loaded = [str(m.get("name")) for m in response.json().get("models", [])]
            for name in loaded:
                # keep_alive 0 unloads the model at once (Ollama API, /api/generate).
                await http.post(
                    f"{base}/api/generate",
                    json={"model": name, "keep_alive": 0},
                    timeout=TIMEOUT_S,
                )
                freed.append(f"ollama:{name}")
        except (httpx.HTTPError, ValueError, AttributeError) as exc:
            log.debug("Ollama: nothing unloaded (%s)", exc)

    comfy = _enabled(settings.image, "comfyui") or _enabled(settings.video, "comfyui_video")
    if comfy is not None:
        base = _base(comfy, COMFYUI_URL)
        try:
            response = await http.post(
                f"{base}/free", json={"unload_models": True, "free_memory": True}, timeout=TIMEOUT_S
            )
            if response.status_code == 200:
                freed.append("comfyui")
        except httpx.HTTPError as exc:
            log.debug("ComfyUI: nothing unloaded (%s)", exc)

    if entry := _enabled(settings.image, "a1111"):
        base = _base(entry, A1111_URL)
        try:
            response = await http.post(f"{base}/sdapi/v1/unload-checkpoint", timeout=TIMEOUT_S)
            if response.status_code == 200:
                freed.append("a1111")
        except httpx.HTTPError as exc:
            log.debug("A1111: nothing unloaded (%s)", exc)

    if freed:
        log.info("Freed VRAM for the voice server: %s", ", ".join(freed))
    return freed
