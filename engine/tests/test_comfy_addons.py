from __future__ import annotations

import io
import zipfile
from pathlib import Path

import httpx
import pytest

from storycut_engine.comfy_addons import (
    MODELS,
    NODE_FOLDER,
    comfy_root,
    download,
    status,
    unpack_node,
)
from storycut_engine.providers.base import ProviderError


def portable(tmp_path: Path) -> Path:
    root = tmp_path / "ComfyUI_windows_portable" / "ComfyUI"
    (root / "custom_nodes").mkdir(parents=True)
    (root / "main.py").write_text("")
    return root


def test_comfy_root_finds_portable_and_plain(tmp_path: Path) -> None:
    root = portable(tmp_path)
    assert comfy_root(root.parent) == root
    assert comfy_root(root) == root
    assert comfy_root(tmp_path) is None


def test_status_reports_missing_and_ready(tmp_path: Path) -> None:
    root = portable(tmp_path)
    assert status(root)["ready"] is False
    (root / "custom_nodes" / NODE_FOLDER).mkdir()
    (root / "custom_nodes" / NODE_FOLDER / "__init__.py").write_text("")
    for m in MODELS:
        (root / "models" / m.folder).mkdir(parents=True, exist_ok=True)
        (root / "models" / m.folder / m.name).write_bytes(b"x")
    assert status(root)["ready"] is True
    assert status(None)["folder"] is None


def test_unpack_node_strips_top_folder(tmp_path: Path) -> None:
    root = portable(tmp_path)
    archive = tmp_path / "node.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("ComfyUI_IPAdapter_plus-main/__init__.py", "")
        zf.writestr("ComfyUI_IPAdapter_plus-main/IPAdapterPlus.py", "")
    unpack_node(archive, root / "custom_nodes")
    assert (root / "custom_nodes" / NODE_FOLDER / "IPAdapterPlus.py").is_file()


def test_unpack_node_rejects_unsafe(tmp_path: Path) -> None:
    root = portable(tmp_path)
    archive = tmp_path / "node.zip"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../evil.py", "")
    archive.write_bytes(buf.getvalue())
    with pytest.raises(ProviderError):
        unpack_node(archive, root / "custom_nodes")


async def test_download_resumes_part(tmp_path: Path) -> None:
    body = b"0123456789"

    def handler(request: httpx.Request) -> httpx.Response:
        start = int(request.headers.get("range", "bytes=0-")[6:-1] or 0)
        return httpx.Response(206 if start else 200, content=body[start:])

    target = tmp_path / "m.safetensors"
    (tmp_path / "m.safetensors.part").write_bytes(body[:4])
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        await download(http, "https://x/m", target)
    assert target.read_bytes() == body
    assert not (tmp_path / "m.safetensors.part").exists()
