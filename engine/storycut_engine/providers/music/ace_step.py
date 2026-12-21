"""ACE-Step 1.5: local music generation through its own API server (ADR 0035).

ACE-Step (https://github.com/ACE-Step/ACE-Step-1.5, MIT) is installed separately, like Ollama:
its Windows package starts `acestep-api` (start_api_server.bat) at http://127.0.0.1:8001. The
engine sends a task (`POST /release_task`), polls it (`POST /query_result`) and downloads the
piece from the URL in the result (`GET /v1/audio?path=…`). On 6 GB of VRAM ACE-Step runs the
2B turbo model without its language model (quantized, with CPU offload).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from pydantic import BaseModel

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status

log = logging.getLogger(__name__)

DEFAULT_URL = "http://127.0.0.1:8001"
DEFAULT_MODEL = "acestep-v15-turbo"
# Lyrics of a piece without singing.
INSTRUMENTAL = "[Instrumental]"
TURBO_STEPS = 8
MIN_SECONDS = 10.0
MAX_SECONDS = 600.0
POLL_S = 2.0
TIMEOUT_S = 40 * 60
INSTALL_HINT = (
    "start the ACE-Step API server (start_api_server.bat in the ACE-Step 1.5 folder,"
    " or `uv run acestep-api`)"
)

# Called while waiting: (part done 0..1, message). Raises to stop waiting (a cancelled job).
Progress = Callable[[float, str], None]
Sleep = Callable[[float], Awaitable[None]]


class GeneratedPiece(BaseModel):
    """A piece made on the ACE-Step server, not downloaded yet."""

    download_url: str
    duration_s: float
    seed: int | None
    model: str
    caption: str


def _unwrap(response: httpx.Response, what: str) -> Any:
    """`data` of ACE-Step's answer wrapper {data, code, error}."""
    if response.status_code != 200:
        detail = response.text[:300]
        raise ProviderError("ace_step", classify_status(response.status_code), f"{what}: {detail}")
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderError("ace_step", "bad_response", f"{what}: not JSON") from exc
    if not isinstance(body, dict):
        raise ProviderError("ace_step", "bad_response", f"{what}: unexpected answer")
    if body.get("error"):
        raise ProviderError("ace_step", "bad_request", f"{what}: {str(body['error'])[:300]}")
    return body.get("data")


def first_seed(value: Any) -> int | None:
    """ACE-Step gives the seeds of a batch as "123,456"."""
    head = str(value or "").split(",")[0].strip()
    try:
        return int(head)
    except ValueError:
        return None


def parse_result(item: dict[str, Any]) -> list[dict[str, Any]]:
    """The pieces of a finished task: `result` is a JSON string of a list."""
    raw = item.get("result")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError as exc:
            raise ProviderError("ace_step", "bad_response", "result is not JSON") from exc
    if isinstance(raw, dict):
        raw = [raw]
    if not isinstance(raw, list):
        return []
    return [r for r in raw if isinstance(r, dict) and r.get("file")]


def parse_models(data: Any) -> tuple[list[str], str | None]:
    """Model names and the default one from `/v1/models`.

    Versions of the server answer either {"models": [...], "default_model": ...} or a bare
    list; a model is a name or an object with `name`/`id` (and maybe `is_default`).
    """
    items: Any = data
    default: str | None = None
    if isinstance(data, dict):
        items = data.get("models") or data.get("data") or []
        default = str(data["default_model"]) if data.get("default_model") else None
    if not isinstance(items, list):
        items = []
    models: list[str] = []
    for m in items:
        if isinstance(m, str) and m:
            models.append(m)
        elif isinstance(m, dict):
            name = m.get("name") or m.get("id") or m.get("model")
            if name:
                models.append(str(name))
                if default is None and m.get("is_default"):
                    default = str(name)
    return models, default or (models[0] if models else None)


class AceStepProvider:
    info = ProviderInfo(
        id="ace_step",
        category="music",
        mode="local",
        name="ACE-Step 1.5",
        license="ACE-Step",
        needs_key=False,
        key_url="https://github.com/ACE-Step/ACE-Step-1.5",
        vram_mb=4096,
        default_model=DEFAULT_MODEL,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.http = http
        self._sleep = sleep

    @staticmethod
    def _base(options: dict[str, str] | None) -> str:
        return ((options or {}).get("base_url") or DEFAULT_URL).rstrip("/")

    def _unreachable(self, base: str, exc: Exception) -> ProviderError:
        return ProviderError(
            "ace_step", "unavailable", f"no ACE-Step server at {base} ({exc}); {INSTALL_HINT}"
        )

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        base = self._base(options)
        try:
            _unwrap(await self.http.get(f"{base}/health", timeout=10), "health")
            data = _unwrap(await self.http.get(f"{base}/v1/models", timeout=10), "models")
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        models, default = parse_models(data)
        return HealthStatus(ok=True, message=default or DEFAULT_MODEL, models=models)

    async def generate(
        self,
        caption: str,
        duration_s: float,
        *,
        seed: int | None = None,
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
    ) -> GeneratedPiece:
        """Makes one instrumental piece and waits for it."""
        base = self._base(options)
        model = (options or {}).get("model") or ""
        duration = max(MIN_SECONDS, min(MAX_SECONDS, float(duration_s)))
        body: dict[str, Any] = {
            "prompt": caption,
            "lyrics": INSTRUMENTAL,
            "audio_duration": round(duration, 1),
            "audio_format": "mp3",
            "batch_size": 1,
            "inference_steps": TURBO_STEPS,
            "thinking": False,
            "use_random_seed": seed is None,
            "seed": -1 if seed is None else seed,
        }
        if model:
            body["model"] = model
        try:
            data = _unwrap(
                await self.http.post(f"{base}/release_task", json=body, timeout=60), "release_task"
            )
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        task_id = str((data or {}).get("task_id") or "")
        if not task_id:
            raise ProviderError("ace_step", "bad_response", "no task id")
        log.info("ACE-Step task %s: %.0f s, %s", task_id, duration, caption[:80])
        started = time.monotonic()
        while True:
            waited = time.monotonic() - started
            if waited > TIMEOUT_S:
                raise ProviderError("ace_step", "unavailable", f"task {task_id} took too long")
            if progress:
                # The server does not report progress; a turbo piece takes about a minute.
                progress(min(0.9, waited / (waited + 60.0)), f"ACE-Step {int(waited)} s")
            await self._sleep(POLL_S)
            try:
                items = _unwrap(
                    await self.http.post(
                        f"{base}/query_result", json={"task_id_list": [task_id]}, timeout=30
                    ),
                    "query_result",
                )
            except httpx.HTTPError as exc:
                raise self._unreachable(base, exc) from exc
            item = next(
                (i for i in items or [] if isinstance(i, dict) and i.get("task_id") == task_id),
                None,
            )
            status = item.get("status") if item else 0
            if status == 2:
                detail = str((item or {}).get("result") or "")[:300]
                raise ProviderError("ace_step", "bad_response", f"generation failed {detail}")
            if status != 1 or item is None:
                continue
            pieces = parse_result(item)
            if not pieces:
                raise ProviderError("ace_step", "bad_response", "no audio in the result")
            piece = pieces[0]
            file = str(piece["file"])
            metas = piece.get("metas") if isinstance(piece.get("metas"), dict) else {}
            length = metas.get("duration") if isinstance(metas, dict) else None
            return GeneratedPiece(
                download_url=file if file.startswith("http") else f"{base}{file}",
                duration_s=float(length) if isinstance(length, int | float) else duration,
                seed=first_seed(piece.get("seed_value")) if seed is None else seed,
                model=str(piece.get("dit_model") or model or DEFAULT_MODEL),
                caption=caption,
            )
