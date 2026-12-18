from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.models import ModelManager
from storycut_engine.pipeline.align import align_words, normalize, register_align
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.stt import FasterWhisperProvider, RecognizedWord

from .conftest import TOKEN


def heard(*words: tuple[str, float, float]) -> list[RecognizedWord]:
    return [RecognizedWord(w, round(s * 1e6), round(e * 1e6)) for w, s, e in words]


def test_normalize() -> None:
    assert normalize("«Ёлка,»") == "елка"
    assert normalize("1453!") == "1453"


def test_exact_match_keeps_script_spelling() -> None:
    words, match = align_words(
        "Весной, город ждал.", heard(("весной", 0, 0.5), ("город", 0.6, 1.0), ("ждал", 1.1, 1.4))
    )
    assert match == 1.0
    assert [(w["text"], w["start_us"], w["end_us"]) for w in words] == [
        ("Весной,", 0, 500_000),
        ("город", 600_000, 1_000_000),
        ("ждал.", 1_100_000, 1_400_000),
    ]


def test_numbers_said_in_words_are_spread() -> None:
    # The script says "1453", the voice said it in four words.
    words, match = align_words(
        "In 1453 Constantinople fell",
        heard(
            ("In", 0, 0.2),
            ("fourteen", 0.2, 0.6),
            ("fifty", 0.6, 0.9),
            ("three", 0.9, 1.2),
            ("Constantinople", 1.3, 2.0),
            ("fell", 2.1, 2.4),
        ),
    )
    assert match == 0.75
    assert [w["text"] for w in words] == ["In", "1453", "Constantinople", "fell"]
    assert (words[1]["start_us"], words[1]["end_us"]) == (200_000, 1_200_000)


def test_missed_words_are_interpolated_and_times_increase() -> None:
    words, _ = align_words(
        "one two three four", heard(("one", 0, 0.3), ("four", 1.0, 1.3), ("extra", 1.4, 1.5))
    )
    assert [w["text"] for w in words] == ["one", "two", "three", "four"]
    assert words[1]["start_us"] == 300_000 and words[2]["end_us"] == 1_000_000
    starts = [w["start_us"] for w in words]
    assert starts == sorted(starts)
    assert all(w["end_us"] >= w["start_us"] for w in words)


def test_nothing_heard() -> None:
    assert align_words("text", []) == ([], 0.0)
    assert align_words("  ", heard(("a", 0, 1))) == ([], 1.0)


# -- provider --------------------------------------------------------------------------------
def provider(
    tmp_path: Path, fail_cuda: bool = False, device: str = "cuda"
) -> tuple[FasterWhisperProvider, list[str]]:
    loads: list[str] = []

    def loader(variant: Any, root: Path) -> Any:
        loads.append(variant.device)
        if fail_cuda and variant.device == "cuda":
            raise RuntimeError("Library cublas64_12.dll is not found or cannot be loaded")
        return variant.device

    def transcriber(model: Any, path: Path, language: str, prompt: str | None) -> Any:
        return heard((prompt or "x", 0, 0.5))

    p = FasterWhisperProvider(
        ModelManager(6000),
        tmp_path,
        loader=loader,
        transcriber=transcriber,
        probe=lambda: device,
        installed=True,
    )
    return p, loads


async def test_whisper_uses_gpu(tmp_path: Path) -> None:
    p, loads = provider(tmp_path)
    words = await p.transcribe(tmp_path / "a.wav", "ru", prompt="Да", progress=lambda f, m: None)
    assert [w.text for w in words] == ["Да"] and loads == ["cuda"]


async def test_whisper_falls_back_to_cpu_without_cuda_libraries(tmp_path: Path) -> None:
    p, loads = provider(tmp_path, fail_cuda=True)
    await p.transcribe(tmp_path / "a.wav", "en", prompt="x", progress=lambda f, m: None)
    assert loads == ["cuda", "cpu"] and p.device() == "cpu"
    assert p.cuda_error and "cublas" in p.cuda_error
    await p.transcribe(tmp_path / "a.wav", "en", prompt="x", progress=lambda f, m: None)
    assert loads == ["cuda", "cpu"]  # the CPU model stays loaded


async def test_whisper_not_installed(tmp_path: Path) -> None:
    p = FasterWhisperProvider(ModelManager(6000), tmp_path, installed=False)
    assert p.unavailable_reason()
    with pytest.raises(ProviderError):
        await p.transcribe(tmp_path / "a.wav", "en", prompt=None, progress=lambda f, m: None)


# -- job -------------------------------------------------------------------------------------
def wait_job(client: TestClient, job_id: str) -> dict[str, Any]:
    for _ in range(300):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_align_job(tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    ctx = EngineContext.build(settings, secrets=MemorySecretStore())
    ctx.stt, _ = provider(tmp_path / "models")
    register_align(ctx.jobs, ctx.stt)
    client = TestClient(create_app(ctx))
    client.headers["Authorization"] = f"Bearer {TOKEN}"
    with client:
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        (project_dir / "generated" / "voice").mkdir(parents=True)
        (project_dir / "generated" / "voice" / "a.wav").write_bytes(b"RIFF")

        params = {
            "directory": str(project_dir),
            "language": "ru",
            "items": [{"id": "s1", "path": "generated/voice/a.wav", "text": "Город"}],
            "paragraph_id": "p1",
        }
        job = client.post("/api/jobs", json={"kind": "voice.align", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert done["result"]["items"] == [
            {
                "id": "s1",
                "words": [{"text": "Город", "start_us": 0, "end_us": 500_000}],
                "match": 1.0,
            }
        ]

        # No script text: the recognized words come back as heard (subtitles, ADR 0126).
        plain = {**params, "items": [{"id": "t0", "path": "generated/voice/a.wav", "text": ""}]}
        job = client.post("/api/jobs", json={"kind": "voice.align", "params": plain}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert done["result"]["items"][0]["words"][0]["start_us"] == 0
        assert done["result"]["items"][0]["match"] == 1.0

        escape = {**params, "items": [{"id": "s1", "path": "../d/jobs.db", "text": "x"}]}
        job = client.post("/api/jobs", json={"kind": "voice.align", "params": escape}).json()
        assert "outside the project" in wait_job(client, job["id"])["error"]


# -- Groq and the chain ----------------------------------------------------------------------
def groq(tmp_path: Path, status: int = 200, key: str | None = "k") -> Any:
    import httpx

    from storycut_engine.providers.stt import GroqWhisperProvider

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if status != 200:
            return httpx.Response(status, text="limit")
        return httpx.Response(200, json={"words": [{"word": " Да", "start": 0.1, "end": 0.4}]})

    secrets = MemorySecretStore()
    if key:
        secrets.set("groq.api_key", key)
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return GroqWhisperProvider(http, secrets), seen


async def test_groq_whisper(tmp_path: Path) -> None:
    audio = tmp_path / "a.mp3"
    audio.write_bytes(b"ID3")
    p, seen = groq(tmp_path)
    words = await p.transcribe(audio, "ru", prompt="Да", progress=lambda f, m: None)
    assert words == [RecognizedWord("Да", 100_000, 400_000)]
    body = seen[0].content
    assert b"timestamp_granularities[]" in body and b"verbose_json" in body
    assert seen[0].headers["authorization"] == "Bearer k"

    no_key, _ = groq(tmp_path, key=None)
    assert no_key.unavailable_reason()


async def test_chain_falls_back_to_online(tmp_path: Path) -> None:
    from storycut_engine.providers.stt import SttChain

    audio = tmp_path / "a.mp3"
    audio.write_bytes(b"ID3")
    local = FasterWhisperProvider(ModelManager(6000), tmp_path, installed=False)
    online, _ = groq(tmp_path)
    chain = SttChain([local, online])
    assert chain.unavailable_reason() is None
    words = await chain.transcribe(audio, "ru", prompt=None, progress=lambda f, m: None)
    assert words[0].text == "Да"

    limited, _ = groq(tmp_path, status=429)
    with pytest.raises(ProviderError, match="quota"):
        await SttChain([local, limited]).transcribe(
            audio, "ru", prompt=None, progress=lambda f, m: None
        )
    no_key, _ = groq(tmp_path, key=None)
    assert "no speech recognizer" in (SttChain([local, no_key]).unavailable_reason() or "")
