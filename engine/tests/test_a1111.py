from __future__ import annotations

import base64
import json

import httpx
import pytest

from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.image.a1111 import A1111Provider

PNG = b"\x89PNG\r\n\x1a\nfake"


def make(handler: httpx.MockTransport) -> tuple[httpx.AsyncClient, A1111Provider]:
    http = httpx.AsyncClient(transport=handler)
    return http, A1111Provider(http)


async def test_generates_with_checkpoint_and_negative() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/sdapi/v1/txt2img"
        body = json.loads(request.content)
        assert body["seed"] == 7 and body["width"] == 1344 and body["height"] == 768
        assert body["negative_prompt"].startswith("modern cars")
        assert body["override_settings"] == {"sd_model_checkpoint": "juggernaut"}
        return httpx.Response(200, json={"images": [base64.b64encode(PNG).decode()]})

    http, provider = make(httpx.MockTransport(handler))
    async with http:
        image = await provider.generate(
            "a castle", seed=7, negative="modern cars", options={"model": "juggernaut"}
        )
    assert image.data == PNG and image.extension == "png" and image.model == "juggernaut"


async def test_health_lists_checkpoints_and_explains_missing_server() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.port == 7860:
            return httpx.Response(200, json=[{"title": "sd15.safetensors [abc]"}])
        raise httpx.ConnectError("refused")

    http, provider = make(httpx.MockTransport(handler))
    async with http:
        status = await provider.health()
        assert status.ok and status.models == ["sd15.safetensors [abc]"]
        with pytest.raises(ProviderError) as info:
            await provider.health({"base_url": "http://127.0.0.1:9999"})
    assert info.value.kind == "unavailable" and "--api" in info.value.message
