from __future__ import annotations

import pytest

from storycut_engine.models import ModelManager, ModelSpec
from storycut_engine.models.manager import ModelBudgetError


async def test_lru_unload_when_budget_exceeded() -> None:
    unloaded: list[str] = []
    manager = ModelManager(vram_budget_mb=5000)
    for name, size in (("tts", 2000), ("image", 4000), ("whisper", 1500)):
        manager.register(
            ModelSpec(name, size, loader=lambda n=name: n, unloader=lambda m: unloaded.append(m))
        )

    async with manager.use("tts") as model:
        assert model == "tts"
    async with manager.use("whisper"):
        pass
    # 2000 + 1500 loaded; image needs 4000 -> both idle models go, oldest first
    async with manager.use("image"):
        assert unloaded == ["tts", "whisper"]
    assert [m["id"] for m in manager.status()["loaded"]] == ["image"]


async def test_model_in_use_is_never_unloaded() -> None:
    manager = ModelManager(vram_budget_mb=3000)
    manager.register(ModelSpec("a", 2000, loader=lambda: "a"))
    manager.register(ModelSpec("b", 2000, loader=lambda: "b"))
    async with manager.use("a"):
        with pytest.raises(ModelBudgetError):
            async with manager.use("b"):
                pass


async def test_model_larger_than_budget() -> None:
    manager = ModelManager(vram_budget_mb=1000)
    manager.register(ModelSpec("huge", 9000, loader=lambda: None))
    with pytest.raises(ModelBudgetError):
        async with manager.use("huge"):
            pass
