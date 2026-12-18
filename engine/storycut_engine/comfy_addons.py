"""One-click install of IP-Adapter Plus into the user's ComfyUI (ADR 0127).

"A picture like this one" (ADR 0043) needs three things in ComfyUI: the custom node
ComfyUI_IPAdapter_plus (GPL-3.0, cubiq) in custom_nodes, the SDXL adapter
ip-adapter-plus_sdxl_vit-h.safetensors in models/ipadapter and the ViT-H image encoder in
models/clip_vision (both Apache 2.0, h94/IP-Adapter on Hugging Face). StoryCut downloads them
from the official sources straight into the ComfyUI folder the provider uses; nothing is
bundled. Big files are downloaded into `.part` files and resume after a cancel or a break.
ComfyUI reads custom nodes only when it starts, so a server StoryCut runs is restarted.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from .jobs.models import JobPool
from .jobs.queue import JobContext, JobQueue
from .providers.base import ProviderError
from .providers.image.comfyui import CLIP_VISION_FILE, IPADAPTER_FILE

log = logging.getLogger(__name__)

PROVIDER_ID = "comfyui"
NODE_FOLDER = "ComfyUI_IPAdapter_plus"
NODE_URL = "https://github.com/cubiq/ComfyUI_IPAdapter_plus/archive/refs/heads/main.zip"
HF = "https://huggingface.co/h94/IP-Adapter/resolve/main"
# The node archive is a few hundred kilobytes; anything far bigger is not it.
MAX_NODE_BYTES = 64 << 20


@dataclass(frozen=True)
class ModelFile:
    folder: str  # under ComfyUI/models
    name: str
    url: str
    size: int  # approximate, for the progress bar


MODELS = (
    ModelFile("ipadapter", IPADAPTER_FILE, f"{HF}/sdxl_models/{IPADAPTER_FILE}", 848_000_000),
    ModelFile(
        "clip_vision",
        CLIP_VISION_FILE,
        f"{HF}/models/image_encoder/model.safetensors",
        2_530_000_000,
    ),
)


def comfy_root(folder: Path) -> Path | None:
    """ComfyUI's own folder (the one with main.py) in a portable install or a plain clone."""
    for candidate in (folder, folder / "ComfyUI"):
        if (candidate / "main.py").is_file() and (candidate / "custom_nodes").is_dir():
            return candidate
    return None


def status(root: Path | None) -> dict[str, Any]:
    if root is None:
        return {"folder": None, "node": False, "files": {}, "ready": False}
    files = {m.name: (root / "models" / m.folder / m.name).is_file() for m in MODELS}
    node = (root / "custom_nodes" / NODE_FOLDER / "__init__.py").is_file()
    return {
        "folder": str(root),
        "node": node,
        "files": files,
        "ready": node and all(files.values()),
    }


def _safe_member(name: str) -> bool:
    path = Path(name)
    return not path.is_absolute() and ".." not in path.parts and not name.startswith(("/", "\\"))


def unpack_node(archive: Path, custom_nodes: Path) -> None:
    """Unpacks GitHub's branch zip (one top folder) into custom_nodes/ComfyUI_IPAdapter_plus."""
    target = custom_nodes / NODE_FOLDER
    temp = custom_nodes / f"{NODE_FOLDER}.tmp"
    shutil.rmtree(temp, ignore_errors=True)
    try:
        with zipfile.ZipFile(archive) as zf:
            names = zf.namelist()
            if not names or not all(_safe_member(n) for n in names):
                raise ProviderError(PROVIDER_ID, "bad_response", "the node archive is not valid")
            zf.extractall(temp)
        tops = [p for p in temp.iterdir() if p.is_dir()]
        source = tops[0] if len(tops) == 1 else temp
        if not (source / "__init__.py").is_file():
            raise ProviderError(PROVIDER_ID, "bad_response", "the node archive has no __init__.py")
        shutil.rmtree(target, ignore_errors=True)
        source.replace(target)
    finally:
        shutil.rmtree(temp, ignore_errors=True)


async def download(
    http: httpx.AsyncClient,
    url: str,
    target: Path,
    *,
    max_bytes: int | None = None,
    progress: Callable[[int, int], None] | None = None,
    cancelled: Callable[[], None] | None = None,
) -> None:
    """Downloads into target.part (resuming it) and renames it to target when complete."""
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    have = part.stat().st_size if part.is_file() else 0
    headers = {"Range": f"bytes={have}-"} if have else {}
    try:
        async with http.stream(
            "GET", url, headers=headers, timeout=120, follow_redirects=True
        ) as response:
            if response.status_code == 416 and have:  # the part is already whole
                part.replace(target)
                return
            if response.status_code == 200:
                have = 0  # the server ignored the range: start again
            elif response.status_code != 206:
                raise ProviderError(PROVIDER_ID, "unavailable", f"HTTP {response.status_code}")
            total = have + int(response.headers.get("content-length") or 0)
            with part.open("ab" if have else "wb") as file:
                async for chunk in response.aiter_bytes(1 << 20):
                    have += len(chunk)
                    if max_bytes is not None and have > max_bytes:
                        raise ProviderError(PROVIDER_ID, "bad_response", "the file is too big")
                    file.write(chunk)
                    if progress:
                        progress(have, total)
                    if cancelled:
                        cancelled()
    except httpx.HTTPError as exc:
        raise ProviderError(PROVIDER_ID, "unavailable", type(exc).__name__) from exc
    part.replace(target)


def register_comfy_addons(
    queue: JobQueue,
    http: httpx.AsyncClient,
    folder: Callable[[], Path | None],
    restart: Callable[[], Any],
) -> None:
    """`comfyui.ipadapter.install`: the node and both model files into the ComfyUI folder."""

    async def install(ctx: JobContext) -> dict[str, Any]:
        found = folder()
        root = comfy_root(found) if found else None
        if root is None:
            raise ProviderError(
                PROVIDER_ID,
                "unavailable",
                "ComfyUI is not found: set its folder in Settings → AI providers → ComfyUI",
            )
        before = status(root)
        steps = [m for m in MODELS if not before["files"][m.name]]
        total = sum(m.size for m in steps) + (0 if before["node"] else 1_000_000)
        done = 0

        def report(name: str) -> Callable[[int, int], None]:
            def inner(have: int, _size: int) -> None:
                ctx.progress(min(0.99, (done + have) / max(total, 1)), name)

            return inner

        if not before["node"]:
            ctx.progress(0.0, NODE_FOLDER)
            archive = root / "custom_nodes" / f"{NODE_FOLDER}.zip"
            archive.unlink(missing_ok=True)
            part = archive.with_name(archive.name + ".part")
            part.unlink(missing_ok=True)
            try:
                await download(
                    http, NODE_URL, archive, max_bytes=MAX_NODE_BYTES, cancelled=ctx.check_cancelled
                )
                await asyncio.to_thread(unpack_node, archive, root / "custom_nodes")
            finally:
                archive.unlink(missing_ok=True)
            done += 1_000_000
        for model in steps:
            await download(
                http,
                model.url,
                root / "models" / model.folder / model.name,
                progress=report(model.name),
                cancelled=ctx.check_cancelled,
            )
            done += model.size
        result = status(root)
        if not before["node"]:
            # ComfyUI loads custom nodes only at start.
            try:
                await restart()
            except Exception:  # the files are in place; the user can restart ComfyUI
                log.exception("Could not restart ComfyUI after installing IP-Adapter")
            result["restart_needed"] = True
        ctx.progress(1.0, "IP-Adapter")
        return result

    queue.register("comfyui.ipadapter.install", install, JobPool.CPU)
