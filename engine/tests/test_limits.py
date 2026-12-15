from __future__ import annotations

from datetime import UTC, datetime

from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.limits import LimitMemory, reset_after, worker_label


def test_reset_after() -> None:
    noon = datetime(2026, 12, 15, 12, 0, tzinfo=UTC).timestamp()
    assert reset_after("Please retry in 17.5s", noon) == 17.5
    assert reset_after("Quota exceeded: requests per day", noon) == 12 * 3600
    assert reset_after("busy", noon) == 60


def test_limit_memory_skips_until_reset() -> None:
    now = [1000.0]
    memory = LimitMemory(clock=lambda: now[0])
    memory.note(ProviderError("groq", "unavailable", "down"))
    assert memory.blocked("groq") is None
    memory.note(ProviderError("groq", "quota", "rate limit, retry after 30s"))
    blocked = memory.blocked("groq")
    assert blocked is not None and blocked.kind == "quota"
    now[0] += 31
    assert memory.blocked("groq") is None


def test_worker_label() -> None:
    assert worker_label("Gemini", "gemini-2.5-flash") == "Gemini · gemini-2.5-flash"
    assert worker_label("Piper") == "Piper"


def test_preflight_reports_problems(client) -> None:  # type: ignore[no-untyped-def]
    state = client.get("/api/providers").json()
    llm = [{**e, "enabled": False} for e in state["settings"]["llm"]]
    client.put("/api/providers/settings", json={**state["settings"], "llm": llm})
    result = client.post("/api/providers/preflight", json={"kind": "llm"}).json()
    assert result["ok"] is False and "no provider is enabled" in result["problems"][0]
    voice = client.post("/api/providers/preflight", json={"kind": "tts", "provider": "edge"})
    assert voice.json()["ok"] is True
