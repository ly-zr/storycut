"""kie.ai: one paid key for many image, video, voice and music models (ADR 0071).

The API is asynchronous: `POST /api/v1/jobs/createTask` returns a task id, then
`GET /api/v1/jobs/recordInfo` is polled until the task succeeds or fails. Credits are bought
in advance (1 credit ≈ $0.005); `GET /api/v1/chat/credit` returns the balance, which the jobs
read before and after their work to know what was really spent. Results are kept on kie.ai
for 14 days, so every file is downloaded at once.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from .base import ProviderError, classify_status

log = logging.getLogger(__name__)

API_URL = "https://api.kie.ai/api/v1"
UPLOAD_URL = "https://kieai.redpandaai.co/api/file-base64-upload"
KEY_URL = "https://kie.ai/api-key"
PRICING_URL = "https://kie.ai/pricing"
KEY_NAME = "kie"
USD_PER_CREDIT = 0.005
POLL_S = 4.0
RUNNING = {"waiting", "queuing", "generating", "pending", "processing", "running"}

Sleep = Callable[[float], Awaitable[None]]
Progress = Callable[[float, str], None]


def require_key(provider: str, key: str | None) -> str:
    if not key:
        raise ProviderError(provider, "no_key", "add the kie.ai key in Settings → AI providers")
    return key


def _code_kind(code: int) -> Any:
    if code == 402:
        return "quota"  # not enough credits
    if code == 422:
        return "bad_request"
    return classify_status(code)


class KieClient:
    def __init__(self, http: httpx.AsyncClient, provider: str, sleep: Sleep = asyncio.sleep):
        self.http = http
        self.provider = provider
        self._sleep = sleep

    async def _call(self, method: str, url: str, key: str, **kwargs: Any) -> Any:
        headers = {"Authorization": f"Bearer {key}"}
        try:
            response = await self.http.request(method, url, headers=headers, timeout=60, **kwargs)
        except httpx.HTTPError as exc:
            raise ProviderError(
                self.provider, "unavailable", f"no answer from kie.ai ({exc})"
            ) from exc
        if response.status_code != 200:
            raise ProviderError(
                self.provider, classify_status(response.status_code), f"HTTP {response.status_code}"
            )
        try:
            body = response.json()
        except ValueError as exc:
            raise ProviderError(self.provider, "bad_response", "not JSON") from exc
        code = int(body.get("code", 200)) if isinstance(body, dict) else 200
        if code != 200:
            message = str(body.get("msg") or body.get("message") or "")[:300]
            raise ProviderError(self.provider, _code_kind(code), f"kie.ai {code}: {message}")
        return body.get("data") if isinstance(body, dict) else None

    async def credits(self, key: str) -> float:
        """The balance in credits."""
        data = await self._call("GET", f"{API_URL}/chat/credit", key)
        try:
            return float(data)
        except (TypeError, ValueError) as exc:
            raise ProviderError(self.provider, "bad_response", f"balance: {data!r}") from exc

    async def upload(self, key: str, name: str, data: bytes, media_type: str) -> str:
        """Uploads a file the model reads (a start picture) and returns its address."""
        payload = {
            "base64Data": f"data:{media_type};base64,{base64.b64encode(data).decode()}",
            "uploadPath": "storycut",
            "fileName": name,
        }
        result = await self._call("POST", UPLOAD_URL, key, json=payload)
        url = (result or {}).get("downloadUrl") or (result or {}).get("fileUrl")
        if not url:
            raise ProviderError(self.provider, "bad_response", "upload: no file address")
        return str(url)

    async def run(
        self,
        key: str,
        model: str,
        inputs: dict[str, Any],
        *,
        timeout_s: float,
        progress: Progress | None = None,
    ) -> list[str]:
        """Creates a task, waits for it and returns the addresses of its result files."""
        created = await self._call(
            "POST", f"{API_URL}/jobs/createTask", key, json={"model": model, "input": inputs}
        )
        task_id = str((created or {}).get("taskId") or "")
        if not task_id:
            raise ProviderError(self.provider, "bad_response", "no task id")
        log.info("kie.ai task %s: %s", task_id, model)
        started = time.monotonic()
        while True:
            info = await self._call(
                "GET", f"{API_URL}/jobs/recordInfo", key, params={"taskId": task_id}
            )
            state = str((info or {}).get("state") or "").lower()
            if state == "success":
                return result_urls(self.provider, info)
            if state == "fail":
                reason = (info or {}).get("failMsg") or (info or {}).get("failCode") or "failed"
                raise ProviderError(self.provider, "bad_response", f"kie.ai: {str(reason)[:300]}")
            elapsed = time.monotonic() - started
            if elapsed > timeout_s:
                raise ProviderError(self.provider, "unavailable", f"task {task_id} timed out")
            if progress:
                progress(min(0.9, elapsed / timeout_s), f"kie.ai {model}: {state or 'waiting'}")
            await self._sleep(POLL_S)


def result_urls(provider: str, info: dict[str, Any]) -> list[str]:
    raw = info.get("resultJson") or "{}"
    try:
        result = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError as exc:
        raise ProviderError(provider, "bad_response", "resultJson is not JSON") from exc
    urls = result.get("resultUrls") if isinstance(result, dict) else None
    if not urls:
        raise ProviderError(provider, "bad_response", "the task has no result files")
    return [str(u) for u in urls]


def credits_to_usd(credits: float) -> float:
    return round(credits * USD_PER_CREDIT, 4)
