from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.providers.secrets import MemorySecretStore

TOKEN = "test-token-123456"


@pytest.fixture(autouse=True)
def _forget_limits() -> Iterator[None]:
    """Remembered provider limits are engine-wide: no test sees another's."""
    from storycut_engine.providers.limits import LIMITS

    LIMITS.clear()
    yield
    LIMITS.clear()


@pytest.fixture(autouse=True)
def _no_retry_pauses(monkeypatch: pytest.MonkeyPatch) -> None:
    """Busy services are asked again after a pause; tests do not wait for it."""
    from storycut_engine.providers.llm import base

    monkeypatch.setattr(base, "RETRY_DELAYS", [0.0, 0.0])


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    app = create_app(EngineContext.build(settings, secrets=MemorySecretStore()))
    with TestClient(app) as test_client:
        test_client.headers["Authorization"] = f"Bearer {TOKEN}"
        yield test_client
