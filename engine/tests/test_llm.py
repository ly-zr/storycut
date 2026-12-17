from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import writing
from storycut_engine.prompts import render
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.llm import LlmChain, Message, NoProviderError, build_llm_providers
from storycut_engine.providers.llm.structured import extract_json, generate_structured
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.settings import ChainEntry, ProviderSettings

from .conftest import TOKEN

Route = Callable[[httpx.Request], httpx.Response]


def gemini_answer(text: str) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


def openai_answer(text: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})


def make_chain(
    handler: Route, settings: ProviderSettings | None = None, keys: dict[str, str] | None = None
) -> LlmChain:
    secrets = MemorySecretStore()
    for pid, key in (keys or {"gemini": "AIza-test", "groq": "gsk-test"}).items():
        secrets.set(f"{pid}.api_key", key)
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    current = settings or ProviderSettings()
    return LlmChain(build_llm_providers(http), lambda: current, secrets)


async def test_gemini_request_shape() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return gemini_answer('{"ok": true}')

    chain = make_chain(handler)
    text, provider = await chain.generate(
        [{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}], json_mode=True
    )
    assert (text, provider) == ('{"ok": true}', "gemini")
    request = seen[0]
    assert request.url.path.endswith("/models/gemini-flash-latest:generateContent")
    assert request.headers["x-goog-api-key"] == "AIza-test"
    body = json.loads(request.content)
    assert body["systemInstruction"]["parts"][0]["text"] == "sys"
    assert body["contents"] == [{"role": "user", "parts": [{"text": "hi"}]}]
    assert body["generationConfig"]["responseMimeType"] == "application/json"


async def test_chain_falls_back_on_quota_and_skips_missing_keys() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "generativelanguage.googleapis.com":
            return httpx.Response(429, json={"error": {"message": "quota"}})
        assert request.url.host == "api.groq.com"
        assert request.headers["authorization"] == "Bearer gsk-test"
        assert json.loads(request.content)["response_format"] == {"type": "json_object"}
        return openai_answer("hello")

    chain = make_chain(handler)
    assert await chain.generate([{"role": "user", "content": "x"}], json_mode=True) == (
        "hello",
        "groq",
    )


async def test_chain_reports_every_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="bad key")

    chain = make_chain(handler, keys={"gemini": "k"})
    with pytest.raises(NoProviderError) as info:
        await chain.generate([{"role": "user", "content": "x"}])
    kinds = {(e.provider, e.kind) for e in info.value.errors}
    assert ("gemini", "auth") in kinds
    assert ("groq", "no_key") in kinds
    assert "ollama" not in {e.provider for e in info.value.errors}  # disabled by default


async def test_chain_respects_order_and_ollama() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "localhost"
        body = json.loads(request.content)
        assert body["model"] == "qwen3:4b" and body["format"] == "json"
        return httpx.Response(200, json={"message": {"content": "{}"}})

    settings = ProviderSettings(
        llm=[ChainEntry(id="ollama", model="qwen3:4b", base_url="http://localhost:11434")]
    )
    chain = make_chain(handler, settings)
    assert await chain.generate([{"role": "user", "content": "x"}], json_mode=True) == (
        "{}",
        "ollama",
    )


def test_extract_json_tolerates_wrapping() -> None:
    assert extract_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert extract_json('<think>hmm {"no"}</think>Sure! {"a": [1]} done') == {"a": [1]}


async def test_structured_retries_with_error() -> None:
    answers = iter(['{"topics": []}', '{"topics": [{"title": "T", "visual_richness": "9"}]}'])
    prompts: list[list[dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        prompts.append(json.loads(request.content)["contents"])
        return gemini_answer(next(answers))

    chain = make_chain(handler)
    answer, _ = await generate_structured(
        chain, [{"role": "user", "content": "go"}], writing.TopicsAnswer
    )
    assert answer.topics[0].title == "T"
    assert answer.topics[0].visual_richness == 5
    assert "not valid" in prompts[1][-1]["parts"][0]["text"]


def test_render_requires_all_values() -> None:
    with pytest.raises(KeyError):
        render("topics", query="x")


def test_chapter_prompt_numbers() -> None:
    concept = {
        "title": "Fall",
        "chapters": [{"title": f"C{i}", "beats": ["b"]} for i in range(4)],
    }
    params = {
        "topic": {"title": "Constantinople"},
        "narration": {"duration_min": 20, "pace": "medium"},
        "concept": concept,
        "chapter_index": 0,
    }
    prompt, words = writing.chapter_prompt(params)
    assert words == 20 * 145 // 4
    assert "chapter 1 of 4" in prompt and "hook" in prompt
    assert writing.chapter_range(writing.Narration(duration_min=60)) == (19, 20)
    assert writing.chapter_range(writing.Narration(duration_min=20)) == (7, 9)
    assert writing.chapter_range(writing.Narration(duration_min=10)) == (3, 5)
    assert writing.chapter_range(writing.Narration(duration_min=10, chapters=6)) == (6, 6)
    assert writing.chapter_range(writing.Narration(format="short")) == (1, 1)
    assert writing.chapter_values(writing.Narration(duration_min=20))["chapter_minutes"] == 2


def test_chapter_prompt_context() -> None:
    concept = {
        "title": "Fall",
        "hook": "The chain across the Horn",
        "payoff": "An empire ends",
        "chapters": [{"title": f"C{i}", "beats": [f"beat {i}"]} for i in range(4)],
    }
    params = {
        "topic": {"title": "Constantinople"},
        "narration": {"duration_min": 20},
        "concept": concept,
        "chapter_index": 2,
        "earlier": ["The walls stood for a thousand years."],
    }
    prompt, words = writing.chapter_prompt(params)
    assert "Already told in earlier chapters" in prompt
    assert "1. C0: The walls stood" in prompt and "2. C1: beat 1" in prompt
    assert 'The next chapter, "C3", opens with: beat 3' in prompt
    assert "Hook of the video" not in prompt
    assert f"{words * writing.OVERSHOOT_PERCENT // 100} words or a little more" in prompt
    final, _ = writing.chapter_prompt({**params, "chapter_index": 3})
    assert "Payoff of the video: An empire ends" in final and "The next chapter" not in final
    first, _ = writing.chapter_prompt({**params, "chapter_index": 0})
    assert "Hook of the video (cold open): The chain" in first and "Already told" not in first


def test_strict_concepts_reject_too_few_chapters() -> None:
    few = {"concepts": [{"title": "A", "chapters": [{"title": "x"}] * 3}]}
    with pytest.raises(ValueError, match="at least 7"):
        writing.strict_concepts(7, 9).model_validate(few)
    many = {"concepts": [{"title": "A", "chapters": [{"title": "x"}] * 8}]}
    assert writing.strict_concepts(7, 9).model_validate(many).concepts[0].title == "A"


def test_measured_rate_sets_the_script_length() -> None:
    narration = writing.Narration(duration_min=10, pace="fast", words_per_minute=120)
    assert writing.target_words(narration) == 1200
    assert "speech rate: ~120 words per minute" in writing.narration_block(narration)


def test_extend_prompt_never_writes_after_the_finale() -> None:
    concept = {"title": "Fall", "chapters": [{"title": f"C{i}", "beats": []} for i in range(3)]}
    base = {"topic": {"title": "Constantinople"}, "concept": concept, "words": 500}
    prompt, words = writing.extend_prompt({**base, "mode": "chapter", "after_chapter_index": 1})
    assert words == 500 and 'between chapter 2 "C1" and chapter 3 "C2"' in prompt
    with pytest.raises(ValueError):
        writing.extend_prompt({**base, "mode": "chapter", "after_chapter_index": 2})
    prompt, _ = writing.extend_prompt(
        {**base, "mode": "paragraphs", "chapter_index": 1, "count": 2}
    )
    assert "Write 2 new paragraph(s)" in prompt


@pytest.fixture
def mocked_client(tmp_path: Path) -> TestClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "llama-3.3-70b-versatile"}]})
        prompt = json.loads(request.content)["messages"][-1]["content"]
        if "video topics" in prompt:
            return openai_answer(json.dumps({"topics": [{"title": "Siege", "hook": "h"}]}))
        return openai_answer(json.dumps({"paragraphs": ["One two three.", " ", "Four."]}))

    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(handler)
    )
    client = TestClient(create_app(ctx))
    client.headers["Authorization"] = f"Bearer {TOKEN}"
    return client


def wait_job(client: TestClient, job_id: str) -> dict[str, Any]:
    import time

    for _ in range(200):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_provider_routes_and_jobs(mocked_client: TestClient) -> None:
    with mocked_client as client:
        state = client.get("/api/providers").json()
        assert [e["id"] for e in state["settings"]["llm"]] == [
            "gemini",
            "groq",
            "mistral",
            "cerebras",
            "nvidia",
            "workers_ai",
            "openrouter",
            "ollama",
            "anthropic",
        ]
        assert not any(p["has_key"] for p in state["providers"])
        # Keys are write-only: the state says whether one is set, never its value.
        state = client.put("/api/providers/groq/key", json={"key": " gsk-secret "}).json()
        assert "gsk-secret" not in json.dumps(state)
        assert {p["id"]: p["has_key"] for p in state["providers"]}["groq"]
        assert client.post("/api/providers/groq/test").json()["ok"]

        order = [{"id": "groq"}, {"id": "gemini", "enabled": False}, {"id": "nope"}]
        state = client.put("/api/providers/settings", json={"llm": order}).json()
        assert [e["id"] for e in state["settings"]["llm"]] == [
            "groq",
            "gemini",
            "mistral",
            "cerebras",
            "nvidia",
            "workers_ai",
            "openrouter",
            "ollama",
            "anthropic",
        ]

        job = client.post(
            "/api/jobs",
            json={"kind": "script.topics", "params": {"query": "medieval", "language": "ru"}},
        ).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert done["result"]["topics"][0]["title"] == "Siege"
        assert done["result"]["provider"] == "groq"

        params = {
            "language": "ru",
            "topic": {"title": "Siege"},
            "narration": {"duration_min": 10},
            "concept": {"title": "X", "chapters": [{"title": "A", "beats": []}]},
            "chapter_index": 0,
        }
        job = client.post("/api/jobs", json={"kind": "script.chapter", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["result"]["paragraphs"] == ["One two three.", "Four."]
        assert done["result"]["words"] == 4


# -- retired default models -----------------------------------------------------------------


def _groq_with(models_seen: list[str]) -> Any:
    from storycut_engine.providers.llm.openai_compat import groq

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            ids = ["whisper-large-v3", "qwen/qwen3-32b", "llama-3.1-8b-instant"]
            return httpx.Response(200, json={"data": [{"id": i} for i in ids]})
        model = json.loads(request.content)["model"]
        models_seen.append(model)
        if model == "qwen/qwen3-32b":
            return openai_answer("ok")
        error = {"message": f"The model {model} has been decommissioned"}
        return httpx.Response(400, json={"error": {**error, "code": "model_decommissioned"}})

    return groq(httpx.AsyncClient(transport=httpx.MockTransport(handler)))


def test_pick_model() -> None:
    import re

    from storycut_engine.providers.llm.base import pick_model

    models = ["whisper-large-v3", "llama-3.1-8b-instant", "qwen/qwen3-32b"]
    assert pick_model(models, ["gone", "qwen/qwen3-32b"]) == "qwen/qwen3-32b"
    assert pick_model(["whisper", "gemma-3", "gemini-9-flash"], [], re.compile("flash")) == (
        "gemini-9-flash"
    )
    assert pick_model(["whisper-large-v3"], []) is None


async def test_health_reports_a_replacement_model() -> None:
    provider = _groq_with([])
    status = await provider.health(key="k", options={})
    assert status.ok and status.message == "qwen/qwen3-32b"
    chosen = await provider.health(key="k", options={"model": "llama-3.3-70b-versatile"})
    assert not chosen.ok


async def test_request_retries_with_an_available_model() -> None:
    from storycut_engine.providers.base import ProviderError

    seen: list[str] = []
    provider = _groq_with(seen)
    messages: list[Any] = [{"role": "user", "content": "x"}]
    assert await provider.generate(messages, key="k", options={}) == "ok"
    assert await provider.generate(messages, key="k", options={}) == "ok"
    assert seen == ["openai/gpt-oss-120b", "qwen/qwen3-32b", "qwen/qwen3-32b"]
    with pytest.raises(ProviderError, match="decommissioned"):
        await provider.generate(messages, key="k", options={"model": "gone"})


async def test_request_follows_the_suggested_model() -> None:
    from storycut_engine.providers.llm.gemini import GeminiProvider

    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            names = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-3.5-flash-lite"]
            models = [
                {"name": f"models/{n}", "supportedGenerationMethods": ["generateContent"]}
                for n in names
            ]
            return httpx.Response(200, json={"models": models})
        paths.append(request.url.path)
        if "gemini-3.5-flash-lite" in request.url.path:
            return gemini_answer("ok")
        message = "no longer available to new users. Please use models/gemini-3.5-flash-lite"
        return httpx.Response(404, json={"error": {"code": 404, "message": message}})

    provider = GeminiProvider(httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    messages: list[Any] = [{"role": "user", "content": "x"}]
    assert await provider.generate(messages, key="k", options={}) == "ok"
    assert [p.split("/models/")[1].split(":")[0] for p in paths] == [
        "gemini-flash-latest",
        "gemini-3.5-flash-lite",
    ]


async def test_groq_retries_without_strict_json() -> None:
    from storycut_engine.providers.llm.openai_compat import groq

    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        if "response_format" in body:
            error = {"message": "Failed to validate JSON", "code": "json_validate_failed"}
            return httpx.Response(400, json={"error": error})
        return openai_answer('{"ok": true}')

    provider = groq(httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    messages: list[Any] = [{"role": "user", "content": "x"}]
    assert await provider.generate(messages, key="k", options={}, json_mode=True) == '{"ok": true}'
    assert ["response_format" in b for b in bodies] == [True, False]
    assert bodies[0]["reasoning_effort"] == "low"


async def test_workers_ai_direct_and_through_the_worker() -> None:
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((str(request.url), request.headers["Authorization"]))
        if request.url.path.endswith("/models/search"):
            return httpx.Response(200, json={"result": [{"name": "@cf/openai/gpt-oss-120b"}]})
        return openai_answer("hello")

    settings = ProviderSettings(
        llm=[ChainEntry(id="workers_ai")],
        image=[ChainEntry(id="cloudflare", base_url="https://w.example.dev/")],
    )
    # The Cloudflare picture key is shared; the FLUX Worker serves the text too.
    chain = make_chain(handler, settings, keys={"cloudflare": "worker-secret"})
    text, provider = await chain.generate([{"role": "user", "content": "x"}])
    assert (text, provider) == ("hello", "workers_ai")
    assert seen[-1] == ("https://w.example.dev/v1/chat/completions", "Bearer worker-secret")

    direct = ProviderSettings(llm=[ChainEntry(id="workers_ai")])
    chain = make_chain(handler, direct, keys={"cloudflare": "acc123:tok"})
    await chain.generate([{"role": "user", "content": "x"}])
    assert seen[-1] == (
        "https://api.cloudflare.com/client/v4/accounts/acc123/ai/v1/chat/completions",
        "Bearer tok",
    )
    status = await chain.providers["workers_ai"].health(key="acc123:tok", options={})
    assert status.ok
    assert "/accounts/acc123/ai/models/search" in seen[-1][0]


async def test_workers_ai_needs_an_account_id_without_a_worker() -> None:
    chain = make_chain(lambda r: openai_answer("x"), keys={"cloudflare": "just-a-token"})
    provider = chain.providers["workers_ai"]
    with pytest.raises(ProviderError) as info:
        await provider.generate([{"role": "user", "content": "x"}], key="just-a-token", options={})
    assert info.value.kind == "no_key"


async def test_nvidia_request() -> None:
    from storycut_engine.providers.llm.openai_compat import nvidia

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return openai_answer("ok")

    provider = nvidia(httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    messages: list[Any] = [{"role": "user", "content": "x"}]
    assert await provider.generate(messages, key="nvapi-k", options={}, json_mode=True) == "ok"
    body = json.loads(seen[0].content)
    assert str(seen[0].url) == "https://integrate.api.nvidia.com/v1/chat/completions"
    assert body["model"] == "openai/gpt-oss-120b"
    assert "response_format" not in body


async def test_anthropic_request_and_answer() -> None:
    from storycut_engine.providers.llm.anthropic import AnthropicProvider

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.anthropic.com"
        assert request.headers["x-api-key"] == "sk-ant-test"
        assert request.headers["anthropic-version"]
        body = json.loads(request.content)
        assert body["model"] == "claude-opus-5-5"
        assert "temperature" not in body
        assert body["system"].startswith("sys") and "JSON" in body["system"]
        assert body["messages"] == [{"role": "user", "content": "hi"}]
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "{}"}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        provider = AnthropicProvider(http)
        messages: list[Message] = [
            {"role": "system", "content": "sys"},
            {"role": "user", "content": "hi"},
        ]
        assert (
            await provider.generate(messages, key="sk-ant-test", options={}, json_mode=True) == "{}"
        )


async def test_anthropic_refusal_is_a_provider_error() -> None:
    from storycut_engine.providers.llm.anthropic import extract_text

    with pytest.raises(ProviderError) as info:
        extract_text(
            {"stop_reason": "refusal", "stop_details": {"category": "cyber"}, "content": []}
        )
    assert info.value.kind == "bad_response"


def test_custom_text_service(mocked_client: TestClient) -> None:
    with mocked_client as client:
        state = client.get("/api/providers").json()
        settings = state["settings"]
        settings["custom_llm"] = [
            {
                "id": "custom_lm_studio",
                "name": "LM Studio",
                "base_url": "http://127.0.0.1:1234/v1",
                "model": "llama-3.3-70b-versatile",
                "needs_key": False,
            }
        ]
        settings["llm"] = [{"id": "custom_lm_studio", "enabled": True}] + [
            {**e, "enabled": False} for e in settings["llm"]
        ]
        state = client.put("/api/providers/settings", json=settings).json()
        assert state["settings"]["llm"][0]["id"] == "custom_lm_studio"
        info = {p["id"]: p for p in state["providers"]}["custom_lm_studio"]
        assert info["name"] == "LM Studio" and not info["needs_key"]
        assert client.post("/api/providers/custom_lm_studio/test").json()["ok"]

        job = client.post(
            "/api/jobs",
            json={"kind": "script.topics", "params": {"query": "medieval", "language": "ru"}},
        ).json()
        done = wait_job(client, job["id"])
        assert done["result"]["provider"] == "custom_lm_studio", done

        # Removing the service drops it from the chain.
        settings["custom_llm"] = []
        state = client.put("/api/providers/settings", json=settings).json()
        assert "custom_lm_studio" not in {e["id"] for e in state["settings"]["llm"]}
        bad = {**settings, "custom_llm": [{"id": "x", "name": "n", "base_url": "ftp://a"}]}
        assert client.put("/api/providers/settings", json=bad).status_code == 422


async def test_busy_service_is_asked_again() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if len(calls) < 3:
            return httpx.Response(503, json={"error": {"message": "The model is overloaded."}})
        return gemini_answer("ok")

    text, provider = await make_chain(handler).generate([{"role": "user", "content": "x"}])
    assert (text, provider) == ("ok", "gemini")
    assert len(calls) == 3


async def test_overloaded_default_model_is_swapped_for_this_request() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "models": [
                        {"name": f"models/{m}", "supportedGenerationMethods": ["generateContent"]}
                        for m in ("gemini-flash-latest", "gemini-2.5-flash")
                    ]
                },
            )
        model = request.url.path.rsplit("/", 1)[-1].split(":")[0]
        seen.append(model)
        if model == "gemini-flash-latest":
            return httpx.Response(503, json={"error": {"status": "UNAVAILABLE"}})
        return gemini_answer("ok")

    chain = make_chain(handler)
    assert (await chain.generate([{"role": "user", "content": "x"}]))[0] == "ok"
    assert seen == ["gemini-flash-latest"] * 3 + ["gemini-2.5-flash"]
    # Not remembered: the next request tries the default model first again.
    await chain.generate([{"role": "user", "content": "x"}])
    assert seen[4] == "gemini-flash-latest"


async def test_402_is_a_billing_error_with_its_text_in_the_job() -> None:
    from storycut_engine.providers.limits import reset_reporter, set_reporter

    def handler(request: httpx.Request) -> httpx.Response:
        if "mistral" in str(request.url):
            return httpx.Response(402, json={"message": "You need a subscription"})
        return openai_answer("ok")

    settings = ProviderSettings(
        llm=[ChainEntry(id="mistral", enabled=True), ChainEntry(id="groq", enabled=True)]
    )
    reported: list[Any] = []
    token = set_reporter(lambda label, fallbacks: reported.append(fallbacks))
    try:
        chain = make_chain(handler, settings, {"mistral": "m", "groq": "g"})
        assert (await chain.generate([{"role": "user", "content": "x"}]))[1] == "groq"
    finally:
        reset_reporter(token)
    assert reported[0][0]["provider"] == "mistral"
    assert reported[0][0]["kind"] == "billing"
    assert "You need a subscription" in reported[0][0]["message"]


async def test_settings_check_sends_a_real_request() -> None:
    from storycut_engine.providers.base import HealthStatus
    from storycut_engine.providers.llm.base import probe

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "mistral-medium-latest"}]})
        return httpx.Response(402, json={"message": "You need a subscription"})

    provider = build_llm_providers(httpx.AsyncClient(transport=httpx.MockTransport(handler)))[
        "mistral"
    ]
    status = await provider.health(key="m", options={})
    assert status.ok
    checked = await probe(provider, "m", {}, status)
    assert not checked.ok and checked.message.startswith("billing:")
    assert "You need a subscription" in checked.message
    # A failed list check is returned as it is, without a generation.
    assert await probe(provider, "m", {}, HealthStatus(ok=False, message="x")) == HealthStatus(
        ok=False, message="x"
    )
