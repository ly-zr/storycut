from __future__ import annotations

import time
import wave
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.ffmpeg import find_tool
from storycut_engine.pipeline.voice_import import (
    ImportParagraph,
    paragraphs_from_words,
    plan_parts,
    register_voice_import,
)
from storycut_engine.providers.base import ProviderInfo
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.stt import RecognizedWord

from .conftest import TOKEN
from .test_align import heard


def wait_job(client: TestClient, job_id: str) -> dict[str, Any]:
    # FFmpeg runs twice (duration, cut): slow to start on some Windows machines.
    for _ in range(600):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_parts_follow_the_script_and_cut_in_the_silence() -> None:
    words = heard(
        ("The", 0.2, 0.4),
        ("fleet", 0.4, 0.8),
        ("sailed.", 0.8, 1.2),
        ("At", 2.0, 2.2),
        ("dawn", 2.2, 2.6),
        ("it", 2.6, 2.7),
        ("rained.", 2.7, 3.0),
    )
    paragraphs = [
        ImportParagraph(id="p1", text="The fleet sailed."),
        ImportParagraph(id="p2", text="At dawn it rained."),
    ]
    parts = plan_parts(words, paragraphs, 3_500_000)
    assert [(p["id"], p["start_us"], p["end_us"]) for p in parts] == [
        ("p1", 0, 1_600_000),
        ("p2", 1_600_000, 3_500_000),
    ]
    assert parts[1]["words"][0] == {"text": "At", "start_us": 400_000, "end_us": 600_000}
    assert parts[0]["match"] == 1.0


def test_paragraphs_from_recognized_text() -> None:
    def sentence(start: float, count: int) -> list[RecognizedWord]:
        out = [
            RecognizedWord(
                f"w{i}", round((start + i * 0.3) * 1e6), round((start + i * 0.3 + 0.25) * 1e6)
            )
            for i in range(count)
        ]
        last = out[-1]
        out[-1] = RecognizedWord(last.text + ".", last.start_us, last.end_us)
        return out

    words: list[RecognizedWord] = []
    at = 0.0
    for _ in range(12):
        words += sentence(at, 10)
        at += 3.0 + 1.0  # a pause of 1 s after each sentence
    groups = paragraphs_from_words(words)
    assert sum(len(g) for g in groups) == 120
    assert all(40 <= len(g) <= 90 for g in groups)
    parts = plan_parts(words, [], 0)
    assert parts[0]["id"] is None and parts[0]["text"].startswith("w0 w1")
    assert parts[-1]["end_us"] == words[-1].end_us
    with pytest.raises(ValueError):
        plan_parts([], [], 0)


class FakeStt:
    info = ProviderInfo(
        id="fake", category="stt", mode="local", name="Fake", license="MIT", needs_key=False
    )

    def unavailable_reason(self) -> str | None:
        return None

    async def transcribe(
        self, path: Path, language: str, *, prompt: str | None, progress: Any
    ) -> list[RecognizedWord]:
        return heard(
            ("One", 0.1, 0.4), ("two.", 0.4, 0.8), ("Three", 1.4, 1.7), ("four.", 1.7, 1.9)
        )


def write_wav(path: Path, seconds: float) -> None:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\0\0" * int(16000 * seconds))


@pytest.mark.skipif(find_tool("ffmpeg", None) is None, reason="FFmpeg is not installed")
def test_voice_import_job(tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    ctx = EngineContext.build(settings, secrets=MemorySecretStore())
    register_voice_import(ctx.jobs, FakeStt(), None)
    client = TestClient(create_app(ctx))
    client.headers["Authorization"] = f"Bearer {TOKEN}"
    with client:
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        (project_dir / "media").mkdir(exist_ok=True)
        write_wav(project_dir / "media" / "voice.wav", 2.0)
        params = {
            "directory": str(project_dir),
            "path": "media/voice.wav",
            "language": "en",
            "paragraphs": [{"id": "a", "text": "One two."}, {"id": "b", "text": "Three four."}],
        }
        job = client.post("/api/jobs", json={"kind": "voice.import", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        parts = done["result"]["parts"]
        assert [p["id"] for p in parts] == ["a", "b"]
        # Cut near the middle of the pause (packet boundaries move it a little).
        assert abs(parts[0]["end_us"] - 1_100_000) < 100_000
        assert parts[1]["start_us"] == parts[0]["end_us"]
        assert abs(parts[1]["end_us"] - 2_000_000) < 5_000
        assert parts[1]["words"][0]["text"] == "Three"
        for part in parts:
            with wave.open(str(project_dir / part["path"])) as cut:
                seconds = cut.getnframes() / cut.getframerate()
            assert abs(seconds * 1e6 - part["duration_us"]) < 1_000
        escape = {**params, "path": "../d/jobs.db"}
        job = client.post("/api/jobs", json={"kind": "voice.import", "params": escape}).json()
        assert "outside the project" in wait_job(client, job["id"])["error"]
