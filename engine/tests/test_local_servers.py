"""Background local servers: finding the start script and following the settings."""

from __future__ import annotations

from pathlib import Path

import httpx

from storycut_engine.providers.local_servers import (
    SERVERS_FOLDER,
    SPECS,
    LocalServer,
    discover,
    find_script,
    search_places,
)

ACE = SPECS["ace_step"].scripts
KOKORO = SPECS["kokoro"].scripts


def test_find_script_in_folder_and_subfolder(tmp_path: Path) -> None:
    assert find_script(str(tmp_path), ACE) is None
    assert find_script(str(tmp_path / "missing"), ACE) is None
    inner = tmp_path / "ACE-Step-1.5"
    inner.mkdir()
    (inner / "start_api_server.bat").write_text("@echo off")
    assert find_script(str(tmp_path), ACE) == inner / "start_api_server.bat"
    assert find_script(f'"{inner}"', ACE) == inner / "start_api_server.bat"


def test_kokoro_prefers_gpu_script(tmp_path: Path) -> None:
    (tmp_path / "start-cpu.ps1").write_text("")
    assert find_script(str(tmp_path), KOKORO) == tmp_path / "start-cpu.ps1"
    (tmp_path / "start-gpu.ps1").write_text("")
    assert find_script(str(tmp_path), KOKORO) == tmp_path / "start-gpu.ps1"


def test_discover_by_folder_name(tmp_path: Path) -> None:
    (tmp_path / "Other").mkdir()
    (tmp_path / "Other" / "start.bat").write_text("")
    assert discover(SPECS["chatterbox"], [tmp_path]) is None
    found = tmp_path / "Chatterbox-TTS-Server"
    found.mkdir()
    (found / "start.bat").write_text("")
    assert discover(SPECS["chatterbox"], [tmp_path, tmp_path / "missing"]) == found / "start.bat"


def _server(tmp_path: Path, answers: bool) -> tuple[LocalServer, list[Path]]:
    def handler(_: httpx.Request) -> httpx.Response:
        if answers:
            return httpx.Response(404)
        raise httpx.ConnectError("refused")

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    server = LocalServer(SPECS["ace_step"], http, tmp_path)
    server._searched = True  # no disk search in tests
    started: list[Path] = []
    server._start = started.append  # type: ignore[method-assign]
    return server, started


async def test_sync_starts_only_when_enabled_and_not_running(tmp_path: Path) -> None:
    (tmp_path / "start_api_server.bat").write_text("@echo off")
    server, started = _server(tmp_path, answers=False)
    await server.sync(False, str(tmp_path), "")
    await server.sync(True, "", "")
    assert started == []
    await server.sync(True, str(tmp_path), "")
    assert started == [tmp_path / "start_api_server.bat"]

    busy, busy_started = _server(tmp_path, answers=True)
    await busy.sync(True, str(tmp_path), "http://127.0.0.1:8001")
    assert busy_started == []


def test_server_env_drops_storycut_venv() -> None:
    import os

    from storycut_engine.providers.local_servers import server_env

    venv = os.path.join("C:", os.sep, "sc", "venv")
    other = os.path.join("C:", os.sep, "tools")
    env = server_env(
        {
            "VIRTUAL_ENV": venv,
            "PYTHONPATH": "x",
            "UV_PROJECT_ENVIRONMENT": venv,
            "UV_PYTHON": "py",
            "STORYCUT_TOKEN": "t",
            "PATH": os.pathsep.join([os.path.join(venv, "Scripts"), other]),
        }
    )
    assert "VIRTUAL_ENV" not in env and "PYTHONPATH" not in env
    assert not [k for k in env if k.startswith(("UV_", "STORYCUT_"))]
    assert env["PATH"] == other
    assert env["PYTHONUTF8"] == "1"


def test_search_starts_with_the_servers_folder_next_to_the_app() -> None:
    places = search_places()
    assert places[0].name == SERVERS_FOLDER
    assert places[0].parent == places[1].parent
