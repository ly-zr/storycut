from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import music
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.music import AceStepProvider
from storycut_engine.providers.music.ace_step import first_seed, parse_result
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.settings import ProviderSettings

from .conftest import TOKEN
from .test_media import wait_job

MP3 = b"ID3" + b"\x00" * 2000


def wrap(data: Any) -> dict[str, Any]:
    return {"data": data, "code": 200, "error": None, "timestamp": 0, "extra": None}


class FakeAceStep:
    """The ACE-Step API server: one task, done on the second query."""

    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.task: dict[str, Any] | None = None
        self.queries = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "127.0.0.1" and request.url.port == 8001
        path = request.url.path
        if path == "/health":
            return httpx.Response(200, json=wrap({"status": "ok"}))
        if path == "/v1/models":
            models = [{"name": "acestep-v15-turbo", "is_default": True}]
            return httpx.Response(
                200, json=wrap({"models": models, "default_model": "acestep-v15-turbo"})
            )
        if path == "/release_task":
            self.task = json.loads(request.content)
            return httpx.Response(200, json=wrap({"task_id": "t1", "status": "queued"}))
        if path == "/query_result":
            assert json.loads(request.content) == {"task_id_list": ["t1"]}
            self.queries += 1
            if self.queries < 2:
                return httpx.Response(200, json=wrap([{"task_id": "t1", "status": 0}]))
            if self.fail:
                return httpx.Response(200, json=wrap([{"task_id": "t1", "status": 2}]))
            result = [
                {
                    "file": "/v1/audio?path=%2Ftmp%2Fapi_audio%2Fabc.mp3",
                    "status": 1,
                    "metas": {"duration": 126.0, "bpm": 90},
                    "seed_value": "4242",
                    "dit_model": "acestep-v15-turbo",
                }
            ]
            return httpx.Response(
                200, json=wrap([{"task_id": "t1", "status": 1, "result": json.dumps(result)}])
            )
        if path == "/v1/audio":
            assert request.url.params["path"] == "/tmp/api_audio/abc.mp3"
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})
        raise AssertionError(f"unexpected request: {request.url}")


async def _no_sleep(_: float) -> None:
    return None


def test_result_parsing() -> None:
    assert first_seed("12,34") == 12
    assert first_seed("") is None
    assert parse_result({"result": json.dumps([{"file": "/a"}, {"wave": ""}])}) == [{"file": "/a"}]
    assert parse_result({"result": {"file": "/b"}}) == [{"file": "/b"}]
    assert parse_result({"result": None}) == []


def test_caption_and_length() -> None:
    caption = music.caption_for("epic", "period")
    assert caption.startswith("early music ensemble")
    assert "war drums" in caption and caption.endswith("instrumental, no vocals")
    assert music.caption_for("nope", "nope") == music.caption_for("calm", "orchestral")
    assert music.generated_length_us(0) == music.GENERATED_FALLBACK_US
    assert music.generated_length_us(10_000_000) == music.MIN_GENERATED_US
    assert music.generated_length_us(100_000_000) == 106_000_000
    assert music.generated_length_us(3_600_000_000) == music.MAX_GENERATED_US


async def test_provider_generates_and_reports() -> None:
    server = FakeAceStep()
    http = httpx.AsyncClient(transport=httpx.MockTransport(server))
    provider = AceStepProvider(http, sleep=_no_sleep)
    seen: list[float] = []
    piece = await provider.generate("calm strings", 5, progress=lambda p, _m: seen.append(p))
    assert server.task is not None
    assert server.task["lyrics"] == "[Instrumental]"
    assert server.task["audio_duration"] == 10.0  # ACE-Step makes 10 s at least
    assert server.task["use_random_seed"] is True and server.task["thinking"] is False
    assert "model" not in server.task
    assert piece.download_url == "http://127.0.0.1:8001/v1/audio?path=%2Ftmp%2Fapi_audio%2Fabc.mp3"
    assert piece.seed == 4242 and piece.duration_s == 126.0
    assert seen and all(0 <= p <= 0.9 for p in seen)

    health = await provider.health()
    assert health.ok and health.message == "acestep-v15-turbo"

    again = await AceStepProvider(http, sleep=_no_sleep).generate(
        "calm", 60, seed=7, options={"model": "acestep-v15-turbo-shift3", "base_url": ""}
    )
    assert server.task["seed"] == 7 and server.task["use_random_seed"] is False
    assert server.task["model"] == "acestep-v15-turbo-shift3"
    assert again.seed == 7


async def test_provider_errors() -> None:
    http = httpx.AsyncClient(transport=httpx.MockTransport(FakeAceStep(fail=True)))
    with pytest.raises(ProviderError) as failed:
        await AceStepProvider(http, sleep=_no_sleep).generate("x", 30)
    assert failed.value.kind == "bad_response"

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    down = httpx.AsyncClient(transport=httpx.MockTransport(refuse))
    with pytest.raises(ProviderError) as missing:
        await AceStepProvider(down, sleep=_no_sleep).health()
    assert missing.value.kind == "unavailable" and "start_api_server.bat" in missing.value.message


def test_music_chain_in_settings() -> None:
    settings = ProviderSettings().normalized(["gemini"], ["wikimedia"], ["ace_step"])
    assert [(e.id, e.enabled) for e in settings.music] == [("ace_step", False)]
    old = ProviderSettings.model_validate({"llm": [], "media": []})
    assert [e.id for e in old.normalized([], [], ["ace_step"]).music] == ["ace_step"]


def test_generate_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(music, "measure_loudness", lambda path, _dir: -18.5)

    async def instant(_: float) -> None:
        return None

    monkeypatch.setattr("storycut_engine.providers.music.ace_step.asyncio.sleep", instant)
    server = FakeAceStep()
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
            "chapter_id": "c1",
            "mood": "dark",
            "style": "orchestral",
            "duration_us": 120_000_000,
        }
        # Disabled by default: the job says where to turn it on.
        job = client.post("/api/jobs", json={"kind": "music.generate", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "Music generation" in failed["error"]

        state = client.get("/api/providers").json()
        assert any(p["id"] == "ace_step" and p["category"] == "music" for p in state["providers"])
        music_chain = [{**e, "enabled": True} for e in state["settings"]["music"]]
        client.put(
            "/api/providers/settings", json={**state["settings"], "music": music_chain}
        ).raise_for_status()
        assert client.post("/api/providers/ace_step/test").json()["ok"] is True

        job = client.post("/api/jobs", json={"kind": "music.generate", "params": params}).json()
        assert job["pool"] == "gpu"
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert server.task is not None and server.task["audio_duration"] == 126.0
        assert "deep cellos" in server.task["prompt"]
        candidate, file = done["result"]["candidate"], done["result"]["file"]
        assert candidate["provider"] == "ace_step" and candidate["license"] == "Generated"
        assert candidate["seed"] == 4242 and candidate["prompt"] == server.task["prompt"]
        assert candidate["duration_us"] == 126_000_000
        assert file["candidate_id"] == candidate["id"] and file["loudness_lufs"] == -18.5
        assert (project_dir / file["path"]).read_bytes() == MP3


def test_parse_models_accepts_list_and_dict() -> None:
    from storycut_engine.providers.music.ace_step import parse_models

    assert parse_models([{"name": "a"}, {"name": "b", "is_default": True}]) == (["a", "b"], "b")
    assert parse_models(["x"]) == (["x"], "x")
    assert parse_models({"models": [{"name": "m"}], "default_model": "m"}) == (["m"], "m")
    assert parse_models(None) == ([], None)
