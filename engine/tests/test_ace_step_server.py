"""Background ACE-Step server: finding the start script and following the settings."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from storycut_engine.providers.music import ace_step_server
from storycut_engine.providers.music.ace_step_server import AceStepServer, find_script


def test_find_script_in_folder_and_subfolder(tmp_path: Path) -> None:
    assert find_script(str(tmp_path)) is None
    assert find_script(str(tmp_path / "missing")) is None
    inner = tmp_path / "ACE-Step-1.5"
    inner.mkdir()
    (inner / "start_api_server.bat").write_text("@echo off")
    assert find_script(str(tmp_path)) == inner / "start_api_server.bat"
    assert find_script(f'"{inner}"') == inner / "start_api_server.bat"


def _server(tmp_path: Path, answers: bool) -> tuple[AceStepServer, list[Path]]:
    def handler(_: httpx.Request) -> httpx.Response:
        if answers:
            return httpx.Response(200, json={"data": {}})
        raise httpx.ConnectError("refused")

    server = AceStepServer(httpx.AsyncClient(transport=httpx.MockTransport(handler)), tmp_path)
    started: list[Path] = []
    server._start = started.append  # type: ignore[method-assign]
    return server, started


@pytest.mark.asyncio
async def test_sync_starts_only_when_enabled_and_not_running(tmp_path: Path) -> None:
    (tmp_path / "start_api_server.bat").write_text("@echo off")
    server, started = _server(tmp_path, answers=False)
    await server.sync(False, str(tmp_path), "http://127.0.0.1:8001")
    await server.sync(True, "", "http://127.0.0.1:8001")
    assert started == []
    await server.sync(True, str(tmp_path), "http://127.0.0.1:8001")
    assert started == [tmp_path / "start_api_server.bat"]

    busy, busy_started = _server(tmp_path, answers=True)
    await busy.sync(True, str(tmp_path), "http://127.0.0.1:8001")
    assert busy_started == []
    assert ace_step_server.SCRIPT == "start_api_server.bat"
