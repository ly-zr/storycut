from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pytest

from storycut_engine.pipeline.sfx import queries_for
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.media.base import SearchRequest
from storycut_engine.sfxpack import (
    PackCategory,
    PackProvider,
    SfxPack,
    categories,
    copy_sound,
    release_url,
)


def archive(sounds: list[dict[str, Any]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("index.json", json.dumps({"sounds": sounds}))
        for s in sounds:
            zf.writestr(s["file"], b"OggS fake audio")
    return buf.getvalue()


SOUNDS = [
    {
        "id": "cannon_001",
        "kind": "cannon",
        "file": "cannon/cannon_001.ogg",
        "duration_s": 2.5,
        "author": "a",
        "source": "freesound",
        "source_url": "https://freesound.org/s/1/",
    },
    {"id": "cannon_002", "kind": "cannon", "file": "cannon/cannon_002.ogg", "duration_s": 30},
    {"id": "sword_001", "kind": "sword", "file": "sword/sword_001.ogg", "duration_s": 1.2},
]


def client(data: bytes, manifest: dict[str, Any]) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == release_url("manifest.json"):
            return httpx.Response(200, json=manifest)
        if str(request.url) == release_url("battle.zip"):
            return httpx.Response(200, content=data)
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_every_catalogue_kind_has_a_category() -> None:
    kinds = {k for ks in categories().values() for k in ks}
    assert "cannon" in kinds and "wind" in kinds and "whoosh" in kinds
    assert queries_for("sfxpack", "cannon", "spots") == ["cannon"]
    assert queries_for("sfxpack", "nonsense", "spots") == []


async def test_install_search_and_copy(tmp_path: Path) -> None:
    data = archive(SOUNDS)
    category = PackCategory(
        id="battle",
        archive="battle.zip",
        sha256=hashlib.sha256(data).hexdigest(),
        size=len(data),
        count=3,
        kinds=["cannon", "sword"],
    )
    manifest = {"tag": "sfx-pack-v1", "categories": [category.model_dump()]}
    pack = SfxPack(tmp_path / "pack")
    async with client(data, manifest) as http:
        assert (await pack.manifest(http)).categories[0].id == "battle"
        assert await pack.install(http, category) == 3
    assert pack.installed()["battle"]["count"] == 3

    provider = PackProvider(pack)
    found = await provider.search(
        SearchRequest(query="cannon", kind="sound", limit=10, max_duration_s=12), key=None
    )
    assert [c.id for c in found] == ["sfxpack:cannon_001"]
    assert found[0].license == "CC0" and found[0].page_url.startswith("https://freesound")

    project = tmp_path / "project"
    file = copy_sound(pack, project, found[0])
    assert (project / file["path"]).read_bytes() == b"OggS fake audio"

    pack.remove("battle")
    assert pack.installed() == {}


async def test_a_damaged_archive_is_refused(tmp_path: Path) -> None:
    data = archive(SOUNDS)
    category = PackCategory(
        id="battle", archive="battle.zip", sha256="0" * 64, size=len(data), count=3
    )
    pack = SfxPack(tmp_path / "pack")
    async with client(data, {"tag": "x", "categories": []}) as http:
        with pytest.raises(ProviderError, match="SHA-256"):
            await pack.install(http, category)
    assert not (tmp_path / "pack" / "battle").exists()
