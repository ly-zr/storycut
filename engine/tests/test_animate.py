from __future__ import annotations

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
from storycut_engine.pipeline import animate
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.settings import ProviderSettings
from storycut_engine.providers.video import (
    PRESETS,
    WanVideoProvider,
    frames_for,
    video_preset_for,
)
from storycut_engine.providers.video.wan import TEXT_ENCODER, VAE, video_workflow

from .conftest import TOKEN
from .test_media import wait_job


def tiny_video(frames: int = 9, size: tuple[int, int] = (64, 36), fps: int = 24) -> bytes:
    """An MP4 whose frames get brighter, like the model's answer."""
    import av

    out = io.BytesIO()
    with av.open(out, mode="w", format="mp4") as container:
        stream = container.add_stream("libx264", rate=fps)
        stream.width, stream.height = size
        stream.pix_fmt = "yuv420p"
        for index in range(frames):
            image = Image.new("RGB", size, (index * 25 % 256, 40, 40))
            for packet in stream.encode(av.VideoFrame.from_image(image)):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return out.getvalue()


def picture_bytes(size: tuple[int, int] = (400, 300)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, (90, 120, 150)).save(out, format="PNG")
    return out.getvalue()


class FakeComfy:
    """A ComfyUI server with Wan 2.2: a prompt is done on the second look at its history."""

    def __init__(self, *, gguf: bool = True, fail: bool = False, video: bytes = b"") -> None:
        self.gguf = gguf
        self.fail = fail
        self.video = video or tiny_video()
        self.prompts: list[dict[str, Any]] = []
        self.uploads: list[bytes] = []
        self.looks = 0
        self.freed = 0
        self.deleted: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/system_stats":
            return httpx.Response(200, json={"devices": [{"name": "cuda:0 RTX 4050"}]})
        lists = {
            "UNETLoader": ("unet_name", ["wan2.2_ti2v_5B_fp16.safetensors"]),
            "UnetLoaderGGUF": ("unet_name", ["Wan2.2-TI2V-5B-Q4_K_M.gguf"] if self.gguf else []),
            "CLIPLoader": ("clip_name", [TEXT_ENCODER]),
            "VAELoader": ("vae_name", [VAE]),
            "SaveVideo": ("format", ["auto", "mp4"]),
        }
        if path.startswith("/object_info/"):
            node = path.rsplit("/", 1)[-1]
            if node not in lists or not lists[node][1]:
                return httpx.Response(200, json={})
            field, options = lists[node]
            spec = {field: ["COMBO", {"options": options}]}
            return httpx.Response(200, json={node: {"input": {"required": spec}}})
        if path == "/upload/image":
            self.uploads.append(request.content)
            return httpx.Response(200, json={"name": "start.png", "subfolder": "", "type": "input"})
        if path == "/prompt":
            self.prompts.append(json.loads(request.content)["prompt"])
            return httpx.Response(200, json={"prompt_id": f"v{len(self.prompts)}"})
        if path.startswith("/history/"):
            pid = path.rsplit("/", 1)[-1]
            self.looks += 1
            if self.looks % 2:
                return httpx.Response(200, json={})
            if self.fail:
                status = {
                    "status_str": "error",
                    "messages": [["execution_error", {"exception_message": "CUDA out of memory"}]],
                }
                return httpx.Response(200, json={pid: {"outputs": {}, "status": status}})
            video = {"filename": "storycut_video_00001_.mp4", "subfolder": "", "type": "output"}
            item = {
                "outputs": {"12": {"images": [video], "animated": [True]}},
                "status": {"status_str": "success", "completed": True},
            }
            return httpx.Response(200, json={pid: item})
        if path == "/view":
            assert request.url.params["filename"].endswith(".mp4")
            return httpx.Response(200, content=self.video)
        if path == "/free":
            self.freed += 1
            return httpx.Response(200)
        if path == "/queue":
            if request.method == "GET":
                return httpx.Response(200, json={"queue_running": [], "queue_pending": []})
            self.deleted += json.loads(request.content)["delete"]
            return httpx.Response(200)
        raise AssertionError(f"unexpected request: {request.method} {request.url}")


async def _no_sleep(_: float) -> None:
    return None


def test_presets_frames_and_workflow() -> None:
    assert video_preset_for("").id == "wan22-5b-gguf"
    assert video_preset_for("wan22-5b").gguf is False
    assert video_preset_for("my_wan.gguf").gguf is True
    assert all("wan2.2" in p.file.lower() for p in PRESETS.values())
    # 4n+1 frames, enough for the clip at 24 fps, at most 5 s.
    assert frames_for(5_000_000) == 121
    assert frames_for(2_000_000) == 49
    assert frames_for(8_000_000) == 121
    assert frames_for(100_000) == 17
    assert all((frames_for(d * 100_000) - 1) % 4 == 0 for d in range(1, 120))
    graph = video_workflow(PRESETS["wan22-5b-gguf"], "start.png", "smoke", 5, 1280, 704, 49)
    assert graph["1"]["class_type"] == "UnetLoaderGGUF"
    assert graph["8"]["inputs"]["length"] == 49 and graph["8"]["inputs"]["start_image"] == ["7", 0]
    assert graph["9"]["inputs"]["seed"] == 5 and graph["12"]["class_type"] == "SaveVideo"
    fp16 = video_workflow(PRESETS["wan22-5b"], "start.png", "smoke", 5, 832, 480, 17)
    assert fp16["1"]["class_type"] == "UNETLoader"


def test_play_order() -> None:
    assert animate.play_order(4, False) == [0, 1, 2, 3]
    assert animate.play_order(4, True) == [0, 1, 2, 3, 2, 1, 0]
    assert animate.play_order(1, True) == [0]


def test_source_index() -> None:
    # The model's video is long enough: real time.
    assert [animate.source_index(i, 6, 121, 24, 30) for i in (0, 5)] == [0, 4]
    # The clip is twice as long: each model frame shows twice at the same rate.
    assert [animate.source_index(i, 20, 10, 24, 24) for i in range(4)] == [0, 0, 1, 1]
    assert animate.source_index(19, 20, 10, 24, 24) == 9


async def test_provider_animates_and_reports_missing_files() -> None:
    server = FakeComfy()
    provider = WanVideoProvider(httpx.AsyncClient(transport=httpx.MockTransport(server)), _no_sleep)
    health = await provider.health({})
    assert health.ok and "wan22-5b-gguf" in health.message and "wan22-5b" in health.models
    video = await provider.animate(("a.png", b"png"), "smoke rises", seed=3, frames=33)
    assert video.frames == 33 and video.width == 1280 and video.fps == 24
    assert "filename=storycut_video_00001_.mp4" in video.download_url
    assert server.uploads and server.prompts[0]["8"]["inputs"]["length"] == 33

    lacking = FakeComfy(gguf=False)
    provider = WanVideoProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(lacking)), _no_sleep
    )
    health = await provider.health({})
    assert not health.ok and "Wan2.2-TI2V-5B-Q4_K_M.gguf" in health.message
    with pytest.raises(ProviderError, match="Q4_K_M"):
        await provider.animate(("a.png", b"png"), "smoke", seed=1, frames=17)
    # The fp16 preset is there.
    assert (await provider.health({"model": "wan22-5b"})).ok

    failing = FakeComfy(fail=True)
    provider = WanVideoProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(failing)), _no_sleep
    )
    with pytest.raises(ProviderError, match="out of memory"):
        await provider.animate(("a.png", b"png"), "smoke", seed=1, frames=17, size="draft")
    assert failing.prompts[0]["8"]["inputs"]["width"] == 832


def test_video_chain_in_settings() -> None:
    settings = ProviderSettings().normalized([], known_video=["comfyui_video"])
    assert [(e.id, e.enabled) for e in settings.video] == [("comfyui_video", False)]
    old = ProviderSettings.model_validate({"llm": []})
    assert old.video[0].id == "comfyui_video"


def test_animate_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("storycut_engine.providers.image.comfyui.asyncio.sleep", _no_sleep)
    server = FakeComfy(video=tiny_video(frames=9))
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(server)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        (project_dir / "media").mkdir(exist_ok=True)
        (project_dir / "media" / "photo.png").write_bytes(picture_bytes())
        params = {
            "directory": str(project_dir),
            "path": "media/photo.png",
            "duration_us": 600_000,
            "width": 128,
            "height": 72,
            "fps": 25,
            "prompt": "Smoke rises from the chimney.",
            "seed": 11,
        }
        # Disabled by default: the job says where to turn it on.
        job = client.post("/api/jobs", json={"kind": "image.animate", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "Video generation" in failed["error"]

        state = client.get("/api/providers").json()
        assert any(
            p["id"] == "comfyui_video" and p["category"] == "video" for p in state["providers"]
        )
        chain = [{**e, "enabled": True} for e in state["settings"]["video"]]
        client.put(
            "/api/providers/settings", json={**state["settings"], "video": chain}
        ).raise_for_status()
        assert client.post("/api/providers/comfyui_video/test").json()["ok"] is True

        job = client.post("/api/jobs", json={"kind": "image.animate", "params": params}).json()
        assert job["pool"] == "gpu"
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        result = done["result"]
        assert result["path"].startswith("media/animate_") and result["reused"] is False
        assert result["frames"] == 15 and result["duration_us"] == 600_000
        assert result["seed"] == 11 and result["prompt"].startswith("Smoke rises from the chimney,")
        assert server.freed >= 1
        # The model got the picture cropped to its 16:9 size.
        assert server.prompts[0]["8"]["inputs"]["length"] == 17
        body = server.uploads[0]
        start = Image.open(io.BytesIO(body[body.index(b"\x89PNG") :]))
        assert start.size == (1280, 704)

        import av

        with av.open(str(project_dir / result["path"])) as container:
            stream = container.streams.video[0]
            assert (stream.width, stream.height) == (128, 72)
            assert sum(1 for _ in container.decode(stream)) == 15
        assert not list((project_dir / "cache" / "animate").glob("*.mp4"))

        # The same seed: the same file, not made again.
        job = client.post("/api/jobs", json={"kind": "image.animate", "params": params}).json()
        again = wait_job(client, job["id"])
        assert again["result"]["reused"] is True and len(server.prompts) == 1

        # Longer than twice the model's video: refused, unless it plays forward and back.
        too_long = {**params, "duration_us": 11_000_000}
        job = client.post("/api/jobs", json={"kind": "image.animate", "params": too_long}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "forward and back" in failed["error"]

        # Boomerang: the model makes half, the clip plays it forward and back.
        there_and_back = {**params, "duration_us": 1_200_000, "boomerang": True, "seed": 12}
        job = client.post("/api/jobs", json={"kind": "image.animate", "params": there_and_back})
        done = wait_job(client, job.json()["id"])
        assert done["status"] == "done", done
        assert server.prompts[-1]["8"]["inputs"]["length"] == 17
        assert done["result"]["frames"] == 30


def test_animate_job_server_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("storycut_engine.providers.image.comfyui.asyncio.sleep", _no_sleep)
    server = FakeComfy(fail=True)
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(server)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        (project_dir / "media").mkdir(exist_ok=True)
        (project_dir / "media" / "photo.png").write_bytes(picture_bytes())
        state = client.get("/api/providers").json()
        chain = [{**e, "enabled": True} for e in state["settings"]["video"]]
        client.put("/api/providers/settings", json={**state["settings"], "video": chain})
        params = {
            "directory": str(project_dir),
            "path": "media/photo.png",
            "duration_us": 1_000_000,
        }
        job = client.post("/api/jobs", json={"kind": "image.animate", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "out of memory" in failed["error"]
        assert server.freed >= 1
