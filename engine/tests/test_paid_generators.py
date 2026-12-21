"""Cloudflare FLUX and kie.ai generators, the shared kie.ai key and spending limits (ADR 0071)."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.image import CloudflareImageProvider, KieImageProvider
from storycut_engine.providers.image.cloudflare import KLEIN, split_key
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.video import KieVideoProvider
from storycut_engine.providers.video.kie import seconds_for

from .conftest import TOKEN
from .test_media import wait_job


def png(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (90, 60, 30)).save(out, format="PNG")
    return out.getvalue()


async def no_sleep(_: float) -> None:
    pass


class FakeKie:
    """kie.ai: 4 credits ($0.02) per task, one poll while the task runs."""

    def __init__(self, credits: float = 100.0) -> None:
        self.credits = credits
        self.tasks: list[dict[str, Any]] = []
        self.polls = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/files/result.png"):
            return httpx.Response(200, content=png(32, 18), headers={"content-type": "image/png"})
        if url.endswith("/files/clip.mp4"):
            return httpx.Response(200, content=b"mp4", headers={"content-type": "video/mp4"})
        assert request.headers["Authorization"] == "Bearer kie-key"
        if "file-base64-upload" in url:
            return httpx.Response(
                200, json={"code": 200, "data": {"downloadUrl": "https://f/in.png"}}
            )
        if url.endswith("/chat/credit"):
            return httpx.Response(200, json={"code": 200, "data": self.credits})
        if url.endswith("/jobs/createTask"):
            body = json.loads(request.content)
            if self.credits < 4:
                return httpx.Response(200, json={"code": 402, "msg": "Insufficient credits"})
            self.tasks.append(body)
            return httpx.Response(
                200, json={"code": 200, "data": {"taskId": f"t{len(self.tasks)}"}}
            )
        if "/jobs/recordInfo" in url:
            self.polls += 1
            if self.polls % 2:
                return httpx.Response(200, json={"code": 200, "data": {"state": "generating"}})
            self.credits -= 4
            name = "clip.mp4" if "video" in self.tasks[-1]["model"] else "result.png"
            result = json.dumps({"resultUrls": [f"https://files.kie/files/{name}"]})
            return httpx.Response(
                200, json={"code": 200, "data": {"state": "success", "resultJson": result}}
            )
        return httpx.Response(404)


async def test_kie_image_and_video_providers() -> None:
    server = FakeKie()
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        painter = KieImageProvider(http, sleep=no_sleep)
        health = await painter.health({"key": "kie-key"})
        assert health.ok and "100 credits" in health.message
        image = await painter.generate("A ship", seed=3, options={"key": "kie-key"})
        assert image.extension == "png" and image.model == "google/nano-banana"
        assert server.tasks[0]["input"]["image_size"] == "16:9"
        assert await painter.balance_usd({"key": "kie-key"}) == pytest.approx(0.48)
        with pytest.raises(ProviderError) as missing:
            await painter.generate("x", seed=1, options={})
        assert missing.value.kind == "no_key"

        animator = KieVideoProvider(http, sleep=no_sleep)
        video = await animator.animate(
            ("a.png", png(8, 8)), "smoke", seed=1, frames=121, options={"key": "kie-key"}
        )
        assert video.download_url.endswith("clip.mp4")
        assert server.tasks[-1]["input"]["image_url"] == "https://f/in.png"
        server.credits = 1
        with pytest.raises(ProviderError) as poor:
            await painter.generate("x", seed=1, options={"key": "kie-key"})
        assert poor.value.kind == "quota"
    assert seconds_for(121, 10) == 5 and seconds_for(200, 10) == 10 and seconds_for(200, 5) == 5


async def test_cloudflare_provider() -> None:
    seen: list[httpx.Request] = []

    def server(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/tokens/verify"):
            return httpx.Response(200, json={"success": True})
        image = base64.b64encode(png(64, 64)).decode()
        return httpx.Response(200, json={"result": {"image": image}, "success": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        provider = CloudflareImageProvider(http)
        assert (await provider.health({"key": "acc:tok"})).ok
        image = await provider.generate("A ship", seed=2, options={"key": "acc:tok"})
        assert Image.open(io.BytesIO(image.data or b"")).size == (1344, 768)
        assert "/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell" in str(seen[-1].url)
        assert seen[-1].headers["Authorization"] == "Bearer tok"
        await provider.generate("A ship", seed=2, options={"key": "acc:tok", "model": KLEIN})
        assert b'name="width"' in seen[-1].content
    with pytest.raises(ProviderError):
        split_key("no-colon")


def test_one_kie_key_and_a_budget(tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    server = FakeKie()
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(server)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        # One key for pictures and videos.
        state = client.put("/api/providers/kie_image/key", json={"key": "kie-key"}).json()
        keys = {p["id"]: p["has_key"] for p in state["providers"]}
        assert keys["kie_image"] and keys["kie_video"]
        prices = {p["id"]: p["prices"] for p in state["providers"]}
        assert prices["kie_image"]["google/nano-banana"] == 0.02
        # A paid generator for this job only (it stays disabled in the settings).
        scenes = [{"id": f"s{i}", "prompt": "A ship"} for i in range(3)]
        params = {
            "directory": str(project_dir),
            "scenes": scenes,
            "provider": "kie_image",
            "budget_usd": 0.03,
        }
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        items = done["result"]["items"]
        assert items[0]["candidates"][0]["cost_usd"] == pytest.approx(0.02)
        assert [i["error"] is not None and i["error"].startswith("budget") for i in items] == [
            False,
            True,
            True,
        ]
        assert done["result"]["spent_usd"] == pytest.approx(0.02)
        assert len(server.tasks) == 1


async def test_cloudflare_through_the_storycut_worker() -> None:
    seen: list[httpx.Request] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.headers.get("Authorization") != "Bearer secret":
            return httpx.Response(401, json={"error": "wrong or missing token", "kind": "auth"})
        if request.url.path == "/health":
            return httpx.Response(200, json={"ok": True, "models": [], "version": 1})
        if json.loads(request.content).get("prompt") == "spent":
            return httpx.Response(429, json={"error": "neurons", "kind": "quota"})
        return httpx.Response(200, content=png(64, 64), headers={"Content-Type": "image/png"})

    base = "https://storycut-flux.me.workers.dev/"
    async with httpx.AsyncClient(transport=httpx.MockTransport(worker)) as http:
        provider = CloudflareImageProvider(http)
        options = {"key": "secret", "base_url": base}
        assert (await provider.health(options)).ok
        image = await provider.generate("A ship", seed=3, options={**options, "model": KLEIN})
        assert Image.open(io.BytesIO(image.data or b"")).size == (1344, 768)
        sent = json.loads(seen[-1].content)
        assert str(seen[-1].url) == "https://storycut-flux.me.workers.dev/image"
        assert sent["model"] == KLEIN and sent["seed"] == 3 and sent["width"] == 1344
        with pytest.raises(ProviderError) as spent:
            await provider.generate("spent", seed=1, options=options)
        assert spent.value.kind == "quota"
        with pytest.raises(ProviderError) as wrong:
            await provider.health({"key": "nope", "base_url": base})
        assert wrong.value.kind == "auth"
        with pytest.raises(ProviderError):
            await provider.health({"key": "secret", "base_url": "http://evil.example"})
