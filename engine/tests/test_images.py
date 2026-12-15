from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import images
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.image import PRESETS, ComfyUiProvider, preset_for
from storycut_engine.providers.image.comfyui import combo_options, node_error_text, workflow
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.settings import ProviderSettings

from .conftest import TOKEN
from .test_media import wait_job

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 3000


class FakeComfy:
    """The ComfyUI server: a prompt is done on the second look at its history."""

    def __init__(
        self,
        *,
        checkpoints: tuple[str, ...] = ("sdxl_lightning_4step.safetensors", "my_model.safetensors"),
        gguf: bool = True,
        fail: bool = False,
        ipadapter: bool = True,
    ) -> None:
        self.ipadapter = ipadapter
        self.uploads: list[bytes] = []
        self.checkpoints = checkpoints
        self.gguf = gguf
        self.fail = fail
        self.prompts: list[dict[str, Any]] = []
        self.looks = 0
        self.freed = 0
        self.deleted: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "127.0.0.1" and request.url.port == 8188
        path = request.url.path
        if path == "/system_stats":
            return httpx.Response(200, json={"devices": [{"name": "cuda:0 RTX 4050"}]})
        if path == "/object_info/CheckpointLoaderSimple":
            spec = {"ckpt_name": [list(self.checkpoints)]}
            return httpx.Response(
                200, json={"CheckpointLoaderSimple": {"input": {"required": spec}}}
            )
        if path == "/object_info/UnetLoaderGGUF":
            if not self.gguf:
                return httpx.Response(200, json={})
            spec = {"unet_name": ["COMBO", {"options": ["flux1-schnell-Q4_K_S.gguf"]}]}
            return httpx.Response(200, json={"UnetLoaderGGUF": {"input": {"required": spec}}})
        if path == "/object_info/IPAdapterModelLoader":
            if not self.ipadapter:
                return httpx.Response(200, json={})
            spec = {"ipadapter_file": [["ip-adapter-plus_sdxl_vit-h.safetensors"]]}
            return httpx.Response(200, json={"IPAdapterModelLoader": {"input": {"required": spec}}})
        if path == "/object_info/CLIPVisionLoader":
            spec = {"clip_name": [["CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors"]]}
            return httpx.Response(200, json={"CLIPVisionLoader": {"input": {"required": spec}}})
        if path == "/upload/image":
            self.uploads.append(request.content)
            return httpx.Response(200, json={"name": "ref.png", "subfolder": "", "type": "input"})
        if path == "/prompt":
            body = json.loads(request.content)
            self.prompts.append(body["prompt"])
            return httpx.Response(200, json={"prompt_id": f"p{len(self.prompts)}", "number": 1})
        if path.startswith("/history/"):
            pid = path.rsplit("/", 1)[-1]
            self.looks += 1
            if self.looks % 2:
                return httpx.Response(200, json={})
            if self.fail:
                status = {
                    "status_str": "error",
                    "completed": False,
                    "messages": [["execution_error", {"exception_message": "CUDA out of memory"}]],
                }
                return httpx.Response(200, json={pid: {"outputs": {}, "status": status}})
            image = {"filename": f"storycut_{pid}.png", "subfolder": "", "type": "output"}
            item = {
                "outputs": {"7": {"images": [image]}},
                "status": {"status_str": "success", "completed": True},
            }
            return httpx.Response(200, json={pid: item})
        if path == "/view":
            assert request.url.params["type"] == "output"
            return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})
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


def test_presets_and_workflows() -> None:
    assert preset_for("").id == "sdxl-lightning"
    assert preset_for("sdxl").steps == 25
    own = preset_for("juggernaut_lightning.safetensors")
    assert own.file == "juggernaut_lightning.safetensors" and own.steps == 4
    assert preset_for("other.gguf").family == "flux"
    # No non-commercial model among the presets (monetized videos).
    assert all("turbo" not in p.file.lower() for p in PRESETS.values())

    sdxl = workflow(PRESETS["sdxl-lightning"], "a castle", 5, 1344, 768)
    sampler = sdxl["5"]["inputs"]
    assert sampler["seed"] == 5 and sampler["steps"] == 4 and sampler["scheduler"] == "sgm_uniform"
    assert sdxl["4"]["inputs"]["width"] == 1344 and sdxl["2"]["inputs"]["text"] == "a castle"
    assert "watermark" in sdxl["3"]["inputs"]["text"]
    flux = workflow(PRESETS["flux-schnell"], "a castle", 5, 1344, 768)
    assert flux["1"]["class_type"] == "UnetLoaderGGUF"
    assert flux["7"]["inputs"]["negative"] == ["5", 0]
    assert "13" not in sdxl and sdxl["5"]["inputs"]["model"] == ["1", 0]

    like = workflow(PRESETS["sdxl"], "a castle", 5, 1344, 768, "ref.png", 1.7)
    assert like["10"]["inputs"]["image"] == "ref.png"
    assert like["13"]["class_type"] == "IPAdapterAdvanced"
    assert like["13"]["inputs"]["weight"] == 1.0
    assert like["5"]["inputs"]["model"] == ["13", 0]
    assert "13" not in workflow(PRESETS["flux-schnell"], "x", 5, 1344, 768, "ref.png")


def test_answer_parsing() -> None:
    old = {"N": {"input": {"required": {"f": [["a", "b"], {}]}}}}
    new = {"N": {"input": {"required": {"f": ["COMBO", {"options": ["c"]}]}}}}
    assert combo_options(old, "N", "f") == ["a", "b"]
    assert combo_options(new, "N", "f") == ["c"]
    assert combo_options({}, "N", "f") == []
    refused = {
        "error": {"message": "Prompt outputs failed validation"},
        "node_errors": {"1": {"errors": [{"message": "Value not in list", "details": "x.ckpt"}]}},
    }
    assert "Value not in list: x.ckpt" in node_error_text(refused)


def test_full_prompt() -> None:
    assert images.full_prompt("  A castle,  ", "") == f"A castle, {images.STYLE_TAIL}"
    assert images.full_prompt("A castle.", "oil painting") == "A castle, oil painting"


async def test_provider_generates() -> None:
    server = FakeComfy()
    provider = ComfyUiProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(server)), sleep=_no_sleep
    )
    seen: list[float] = []
    image = await provider.generate("a ship", seed=42, progress=lambda p, _m: seen.append(p))
    assert image.download_url == (
        "http://127.0.0.1:8188/view?filename=storycut_p1.png&subfolder=&type=output"
    )
    assert image.seed == 42 and image.model == "sdxl-lightning" and image.width == 1344
    assert server.prompts[0]["1"]["inputs"]["ckpt_name"] == "sdxl_lightning_4step.safetensors"
    assert seen and all(0 <= p <= 0.95 for p in seen)

    health = await provider.health()
    assert health.ok and "RTX 4050" in health.message
    assert health.models[:2] == ["sdxl-lightning", "flux-schnell"]
    assert "my_model.safetensors" in health.models
    missing = await provider.health({"model": "sdxl", "base_url": ""})
    assert not missing.ok and "sd_xl_base_1.0.safetensors" in missing.message

    await provider.free()
    assert server.freed == 1

    await provider.generate("a ship", seed=1, reference=("a.png", PNG), reference_weight=0.5)
    assert server.uploads and server.prompts[-1]["13"]["inputs"]["weight"] == 0.5
    assert server.prompts[-1]["10"]["inputs"]["image"] == "ref.png"


async def test_reference_needs_ipadapter() -> None:
    server = FakeComfy(ipadapter=False)
    provider = ComfyUiProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(server)), sleep=_no_sleep
    )
    health = await provider.health()
    assert health.ok and "no IP-Adapter" in health.message
    with pytest.raises(ProviderError) as refused:
        await provider.generate("x", seed=1, reference=("a.png", PNG))
    assert refused.value.kind == "bad_request" and "IPAdapter" in refused.value.message
    assert not server.prompts


def test_read_reference(tmp_path: Path) -> None:
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "a.png").write_bytes(PNG)
    assert images.read_reference(tmp_path, "media/a.png") == ("a.png", PNG)
    for bad in ("../x.png", "media/none.png", "project.json"):
        with pytest.raises(ProviderError):
            images.read_reference(tmp_path, bad)


async def test_provider_errors_and_cancel() -> None:
    provider = ComfyUiProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(FakeComfy(fail=True))), sleep=_no_sleep
    )
    with pytest.raises(ProviderError) as failed:
        await provider.generate("x", seed=1)
    assert failed.value.kind == "bad_response" and "out of memory" in failed.value.message

    server = FakeComfy()
    provider = ComfyUiProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(server)), sleep=_no_sleep
    )

    def stop(_part: float, _message: str) -> None:
        raise RuntimeError("cancelled")

    with pytest.raises(RuntimeError):
        await provider.generate("x", seed=1, progress=stop)
    assert server.deleted == ["p1"]

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    down = ComfyUiProvider(httpx.AsyncClient(transport=httpx.MockTransport(refuse)))
    with pytest.raises(ProviderError) as missing:
        await down.health()
    assert missing.value.kind == "unavailable" and "run_nvidia_gpu.bat" in missing.value.message


def test_image_chain_in_settings() -> None:
    settings = ProviderSettings().normalized(["gemini"], [], [], [], ["comfyui"])
    assert [(e.id, e.enabled) for e in settings.image] == [("comfyui", False)]
    old = ProviderSettings.model_validate({"llm": []})
    assert [e.id for e in old.normalized([], [], [], [], ["comfyui"]).image] == ["comfyui"]


def test_generate_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def instant(_: float) -> None:
        return None

    monkeypatch.setattr("storycut_engine.providers.image.comfyui.asyncio.sleep", instant)
    server = FakeComfy()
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
        params = {
            "directory": str(project_dir),
            "scenes": [
                {"id": "s1", "prompt": "Roman legion on a hill"},
                {"id": "s2", "prompt": "A harbour at dawn", "seed": 7},
            ],
        }
        # Disabled by default: the job says where to turn it on.
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "Image generation" in failed["error"]

        state = client.get("/api/providers").json()
        assert any(p["id"] == "comfyui" and p["category"] == "image" for p in state["providers"])
        chain = [{**e, "enabled": True} for e in state["settings"]["image"]]
        client.put(
            "/api/providers/settings", json={**state["settings"], "image": chain}
        ).raise_for_status()
        assert client.post("/api/providers/comfyui/test").json()["ok"] is True

        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        assert job["pool"] == "gpu"
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        items = done["result"]["items"]
        assert [i["id"] for i in items] == ["s1", "s2"]
        first, second = items
        candidate = first["candidates"][0]
        assert candidate["provider"] == "comfyui" and candidate["license"] == "Generated"
        assert candidate["kind"] == "image" and candidate["thumb_url"] == ""
        assert candidate["prompt"].startswith("Roman legion on a hill, documentary")
        assert first["chosen"]["candidate_id"] == candidate["id"]
        assert (project_dir / first["chosen"]["path"]).read_bytes() == PNG
        assert first["chosen"]["path"].endswith(".png")
        assert candidate["path"] == first["chosen"]["path"]
        assert second["candidates"][0]["seed"] == 7
        assert server.prompts[1]["5"]["inputs"]["seed"] == 7
        assert server.freed >= 1

        # A picture like the first one: its file is the reference.
        like = {
            "directory": str(project_dir),
            "scenes": [
                {"id": "s3", "prompt": "The legion again", "reference": first["chosen"]["path"]}
            ],
        }
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": like}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done" and done["result"]["items"][0]["chosen"], done
        assert server.uploads and "13" in server.prompts[-1]


def test_generate_job_without_server(tmp_path: Path) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(refuse)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        state = client.get("/api/providers").json()
        chain = [{**e, "enabled": True} for e in state["settings"]["image"]]
        client.put(
            "/api/providers/settings", json={**state["settings"], "image": chain}
        ).raise_for_status()
        params = {
            "directory": str(project_dir),
            "scenes": [{"id": "s1", "prompt": "a"}, {"id": "s2", "prompt": "b"}],
        }
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "no ComfyUI server" in failed["error"]


JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 2000


class FakePollinations:
    """Pollinations: busy once, then a picture."""

    def __init__(self, busy: int = 1) -> None:
        self.busy = busy
        self.urls: list[httpx.URL] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "image.pollinations.ai"
        if request.url.path == "/models":
            return httpx.Response(200, json=["flux", "turbo"])
        self.urls.append(request.url)
        if self.busy:
            self.busy -= 1
            return httpx.Response(429, text="busy")
        return httpx.Response(200, content=JPEG, headers={"content-type": "image/jpeg"})


async def test_pollinations_provider() -> None:
    from storycut_engine.providers.image import PollinationsProvider

    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    server = FakePollinations()
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        provider = PollinationsProvider(http, sleep=sleep)
        health = await provider.health({})
        assert health.ok and health.models == ["flux"]
        image = await provider.generate("A ship, at sea", seed=5)
        assert image.data == JPEG and image.extension == "jpg" and image.model == "flux"
        assert waits and len(server.urls) == 2
        url = server.urls[-1]
        assert url.path == "/prompt/A ship, at sea"
        assert url.params["seed"] == "5" and url.params["width"] == "1344"
        assert url.params["private"] == "true" and url.params["model"] == "flux"
        with pytest.raises(ProviderError) as refused:
            await provider.generate("x", seed=1, options={"model": "turbo"})
        assert refused.value.kind == "bad_request"


def test_generate_job_online(tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    server = FakePollinations(busy=0)
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(server)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        state = client.get("/api/providers").json()
        chain = [{**e, "enabled": e["id"] == "pollinations"} for e in state["settings"]["image"]]
        assert [e["id"] for e in chain] == [
            "comfyui",
            "a1111",
            "pollinations",
            "cloudflare",
            "kie_image",
        ]
        client.put(
            "/api/providers/settings", json={**state["settings"], "image": chain}
        ).raise_for_status()
        assert client.post("/api/providers/pollinations/test").json()["ok"] is True
        params = {"directory": str(project_dir), "scenes": [{"id": "s1", "prompt": "A ship"}]}
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        item = done["result"]["items"][0]
        assert item["candidates"][0]["provider"] == "pollinations"
        assert item["chosen"]["path"].endswith(".jpg")
        assert (project_dir / item["chosen"]["path"]).read_bytes() == JPEG


def test_generate_job_falls_through_to_next_generator(tmp_path: Path) -> None:
    """ComfyUI is down: the scenes go to Pollinations, and the job says so."""
    pollinations = FakePollinations(busy=0)

    def route(request: httpx.Request) -> httpx.Response:
        if request.url.host == "image.pollinations.ai":
            return pollinations(request)
        raise httpx.ConnectError("refused", request=request)

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(route)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        state = client.get("/api/providers").json()
        chain = [
            {**e, "enabled": e["id"] in ("comfyui", "pollinations")}
            for e in state["settings"]["image"]
        ]
        client.put(
            "/api/providers/settings", json={**state["settings"], "image": chain}
        ).raise_for_status()
        params = {
            "directory": str(project_dir),
            "scenes": [{"id": "s1", "prompt": "a"}, {"id": "s2", "prompt": "b"}],
        }
        job = client.post("/api/jobs", json={"kind": "image.generate", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert all(item["chosen"] for item in done["result"]["items"])
        assert done["worker"].startswith("Pollinations")
        assert [(f["provider"], f["kind"]) for f in done["fallbacks"]] == [
            ("comfyui", "unavailable")
        ]
        assert "no ComfyUI server" in done["fallbacks"][0]["message"]


def test_style_bible_negative_rules() -> None:
    # ComfyUI: the project's rules join the shared negative prompt; FLUX takes none.
    graph = workflow(PRESETS["sdxl"], "a knight", 5, 1344, 768, negative=" wristwatch, plastic ,")
    assert graph["3"]["inputs"]["text"].endswith("cartoon, wristwatch, plastic")
    flux = workflow(PRESETS["flux-schnell"], "x", 5, 1344, 768, negative="wristwatch")
    assert "wristwatch" not in str(flux)
    # Other generators: "without ..." at the end of the prompt.
    assert images.full_prompt("a knight.", "oil painting", "watches, plastic.") == (
        "a knight, oil painting, without watches, plastic"
    )
    assert images.full_prompt("a knight", "oil painting") == "a knight, oil painting"
