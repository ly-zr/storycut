"""Keeps heavy models within the VRAM budget.

Models stay loaded while they fit into the budget; when a new model does not fit, the least
recently used idle models are unloaded first. A model in use is never unloaded.
"""

from __future__ import annotations

import asyncio
import contextlib
import gc
import logging
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelSpec:
    id: str
    vram_mb: int
    loader: Callable[[], Any]
    unloader: Callable[[Any], None] | None = None
    device: str = "cuda"


@dataclass
class _Loaded:
    spec: ModelSpec
    model: Any
    last_used: float = field(default_factory=time.monotonic)
    users: int = 0


class ModelBudgetError(RuntimeError):
    pass


class ModelManager:
    def __init__(self, vram_budget_mb: int) -> None:
        self.vram_budget_mb = vram_budget_mb
        self._specs: dict[str, ModelSpec] = {}
        self._loaded: dict[str, _Loaded] = {}
        self._lock = asyncio.Lock()

    def register(self, spec: ModelSpec) -> None:
        self._specs[spec.id] = spec

    def status(self) -> dict[str, Any]:
        return {
            "vram_budget_mb": self.vram_budget_mb,
            "vram_used_mb": self._used_mb(),
            "registered": sorted(self._specs),
            "loaded": [
                {"id": item.spec.id, "vram_mb": item.spec.vram_mb, "in_use": item.users > 0}
                for item in self._loaded.values()
            ],
        }

    def _used_mb(self) -> int:
        return sum(i.spec.vram_mb for i in self._loaded.values() if i.spec.device == "cuda")

    @contextlib.asynccontextmanager
    async def use(self, model_id: str) -> AsyncIterator[Any]:
        item = await self._acquire(model_id)
        try:
            yield item.model
        finally:
            item.users -= 1
            item.last_used = time.monotonic()

    async def _acquire(self, model_id: str) -> _Loaded:
        spec = self._specs.get(model_id)
        if spec is None:
            raise KeyError(f"unknown model: {model_id}")
        async with self._lock:
            item = self._loaded.get(model_id)
            if item is None:
                if spec.device == "cuda":
                    await self._make_room(spec.vram_mb)
                log.info("Loading model %s (%d MB)", spec.id, spec.vram_mb)
                model = await asyncio.to_thread(spec.loader)
                item = _Loaded(spec, model)
                self._loaded[model_id] = item
            item.users += 1
            return item

    async def _make_room(self, needed_mb: int) -> None:
        if needed_mb > self.vram_budget_mb:
            raise ModelBudgetError(
                f"model needs {needed_mb} MB but the VRAM budget is {self.vram_budget_mb} MB"
            )
        idle = sorted(
            (i for i in self._loaded.values() if i.users == 0 and i.spec.device == "cuda"),
            key=lambda i: i.last_used,
        )
        while self._used_mb() + needed_mb > self.vram_budget_mb:
            if not idle:
                raise ModelBudgetError("not enough VRAM: all loaded models are in use")
            await self._unload(idle.pop(0))

    async def _unload(self, item: _Loaded) -> None:
        log.info("Unloading model %s", item.spec.id)
        self._loaded.pop(item.spec.id, None)
        if item.spec.unloader is not None:
            await asyncio.to_thread(item.spec.unloader, item.model)
        item.model = None
        gc.collect()
        _empty_cuda_cache()

    async def unload_all(self) -> None:
        async with self._lock:
            for item in [i for i in self._loaded.values() if i.users == 0]:
                await self._unload(item)


def _empty_cuda_cache() -> None:
    try:
        import torch  # type: ignore[import-not-found]
    except ImportError:
        return
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
