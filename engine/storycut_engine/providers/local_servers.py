"""Starts local AI servers (ACE-Step, Chatterbox, Kokoro, ComfyUI) in the background with StoryCut.

When such a provider is enabled, the engine runs the server's start script from its folder
without a window: the folder set in the provider settings, or one found in the usual places
(StoryCut's folder and the one around it, drive roots, the user's home and Downloads).
On Windows the server is put in a job object that
kills it when the engine exits, even if the engine is killed; on a normal exit the engine also
stops it itself. A server that already answers at its address is left alone.
"""

from __future__ import annotations

import asyncio
import fnmatch
import logging
import os
import string
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

import httpx

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ServerSpec:
    id: str
    name: str
    default_url: str
    # Start scripts in order of preference (Kokoro: GPU first, CPU otherwise).
    scripts: tuple[str, ...]
    # Folder name patterns used to find an install when no folder is set.
    folders: tuple[str, ...]


SPECS: dict[str, ServerSpec] = {
    "ace_step": ServerSpec(
        "ace_step", "ACE-Step", "http://127.0.0.1:8001", ("start_api_server.bat",), ("ace*step*",)
    ),
    "chatterbox": ServerSpec(
        "chatterbox", "Chatterbox", "http://127.0.0.1:8004", ("start.bat",), ("chatterbox*",)
    ),
    "kokoro": ServerSpec(
        "kokoro",
        "Kokoro",
        "http://127.0.0.1:8880",
        ("start-gpu.ps1", "start-cpu.ps1"),
        ("kokoro*",),
    ),
    "comfyui": ServerSpec(
        "comfyui",
        "ComfyUI",
        "http://127.0.0.1:8188",
        ("run_nvidia_gpu.bat", "run_cpu.bat"),
        ("comfyui*",),
    ),
}

# The folder next to the app where the local servers live (D:/Programs/StoryCut AI).
SERVERS_FOLDER = "StoryCut AI"

# A server that exits on its own is started again only after this pause, so a broken install
# is not restarted in a loop (its log says why it stopped).
RESTART_PAUSE_S = 120.0


def server_env(base: dict[str, str] | None = None) -> dict[str, str]:
    """The environment for a server: StoryCut's own Python venv taken out of it.

    The engine runs in a venv; a server inheriting VIRTUAL_ENV and the venv's Scripts folder on
    PATH makes `uv run` (Kokoro-FastAPI, ACE-Step) use StoryCut's venv instead of its own, and
    the server fails with "No module named 'torch'".
    """
    env = dict(os.environ if base is None else base)
    venv = env.pop("VIRTUAL_ENV", None)
    for name in ("VIRTUAL_ENV_PROMPT", "PYTHONHOME", "PYTHONPATH", "__PYVENV_LAUNCHER__"):
        env.pop(name, None)
    # The desktop shell gives the engine uv settings for StoryCut's own venv
    # (UV_PROJECT_ENVIRONMENT, UV_PYTHON…): a server's `uv run` would use that venv too.
    for name in [k for k in env if k.upper().startswith(("UV_", "STORYCUT_"))]:
        env.pop(name)
    drop = set()
    for root in {venv, sys.prefix if sys.prefix != sys.base_prefix else None}:
        if root:
            for sub in ("Scripts", "bin"):
                drop.add(os.path.normcase(os.path.normpath(os.path.join(root, sub))))
    path_key = next((k for k in env if k.upper() == "PATH"), None)
    if path_key is not None and drop:
        parts = [
            p
            for p in env[path_key].split(os.pathsep)
            if p and os.path.normcase(os.path.normpath(p)) not in drop
        ]
        env[path_key] = os.pathsep.join(parts)
    env.setdefault("PYTHONUNBUFFERED", "1")
    # The log is a file, not a console: without UTF-8, Python writes it in the ANSI code page
    # (cp1251 here) and start scripts that print ✓ crash (Chatterbox-TTS-Server's start.py).
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return env


def _script_in(folder: Path, scripts: tuple[str, ...]) -> Path | None:
    for name in scripts:
        if (folder / name).is_file():
            return folder / name
    return None


def find_script(folder: str, scripts: tuple[str, ...]) -> Path | None:
    """The start script in the folder or one level below it (an unpacked archive's subfolder)."""
    root = Path(folder.strip().strip('"'))
    if not root.is_dir():
        return None
    direct = _script_in(root, scripts)
    if direct is not None:
        return direct
    try:
        children = sorted(c for c in root.iterdir() if c.is_dir())
    except OSError:
        return None
    for child in children:
        found = _script_in(child, scripts)
        if found is not None:
            return found
    return None


def search_places() -> list[Path]:
    """Where installs usually are: the "StoryCut AI" folder next to the app, StoryCut's own
    folder and the one around it, drive roots, the home folder, Downloads, Desktop and Documents.
    """
    home = Path.home()
    # engine/storycut_engine/providers/local_servers.py → the app folder (D:/Programs/StoryCut).
    app_dir = Path(__file__).resolve().parents[3]
    # Next to the app, not inside it: uninstalling or reinstalling the app may wipe its folder,
    # and the servers with their models are tens of gigabytes.
    places = [app_dir.parent / SERVERS_FOLDER, app_dir, app_dir.parent]
    if sys.platform == "win32":
        drives = [Path(f"{d}:/") for d in string.ascii_uppercase]
        places += [d for d in drives if d.exists()]
    places += [home, home / "Downloads", home / "Desktop", home / "Documents"]
    seen: set[Path] = set()
    return [p for p in places if not (p in seen or seen.add(p))]


def discover(spec: ServerSpec, places: list[Path] | None = None) -> Path | None:
    """The start script of an install found in the usual places."""
    for place in places if places is not None else search_places():
        try:
            children = sorted(c for c in place.iterdir() if c.is_dir())
        except OSError:
            continue
        for child in children:
            if any(fnmatch.fnmatch(child.name.lower(), pat) for pat in spec.folders):
                found = find_script(str(child), spec.scripts)
                if found is not None:
                    return found
    return None


class _KillOnCloseJob:
    """A Windows job object whose processes die when its last handle (ours) closes."""

    def __init__(self) -> None:
        import ctypes
        from ctypes import wintypes

        class Basic(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_int64),
                ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", wintypes.DWORD),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", wintypes.DWORD),
                ("SchedulingClass", wintypes.DWORD),
            ]

        class Io(ctypes.Structure):
            _fields_ = [(n, ctypes.c_uint64) for n in ("r", "w", "o", "rb", "wb", "ob")]

        class Extended(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", Basic),
                ("IoInfo", Io),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.OpenProcess.restype = wintypes.HANDLE
        self._k = kernel32
        self.handle = kernel32.CreateJobObjectW(None, None)
        if not self.handle:
            raise OSError(ctypes.get_last_error(), "CreateJobObject failed")
        info = Extended()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok = kernel32.SetInformationJobObject(
            wintypes.HANDLE(self.handle), 9, ctypes.byref(info), ctypes.sizeof(info)
        )
        if not ok:
            raise OSError(ctypes.get_last_error(), "SetInformationJobObject failed")

    def add(self, pid: int) -> None:
        from ctypes import wintypes

        process = self._k.OpenProcess(0x0100 | 0x0001, False, pid)  # SET_QUOTA | TERMINATE
        if not process:
            return
        try:
            self._k.AssignProcessToJobObject(wintypes.HANDLE(self.handle), wintypes.HANDLE(process))
        finally:
            self._k.CloseHandle(wintypes.HANDLE(process))


class LocalServer:
    """Keeps one background server in line with its provider settings."""

    def __init__(self, spec: ServerSpec, http: httpx.AsyncClient, log_dir: Path) -> None:
        self.spec = spec
        self.http = http
        self.log_dir = log_dir
        self._proc: subprocess.Popen[bytes] | None = None
        self._log: IO[bytes] | None = None
        self._job: Any = None
        self._script: Path | None = None
        self._discovered: Path | None = None
        self._searched = False
        self._lock = asyncio.Lock()
        self._started_at = 0.0
        self._exit_logged = False

    @property
    def exited(self) -> bool:
        """The server StoryCut started has stopped on its own."""
        return self._proc is not None and self._proc.poll() is not None

    @property
    def log_path(self) -> Path:
        return self.log_dir / f"{self.spec.id}-server.log"

    @property
    def running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    @property
    def script(self) -> Path | None:
        return self._script

    async def _answers(self, base: str) -> bool:
        try:
            await self.http.get(f"{base.rstrip('/')}/", timeout=1.5)
        except httpx.HTTPError:
            return False
        return True

    def resolve(self, folder: str) -> Path | None:
        """The script to run: from the set folder, or from an install found on the disks."""
        if folder.strip():
            return find_script(folder, self.spec.scripts)
        if not self._searched:
            self._discovered = discover(self.spec)
            self._searched = True
        return self._discovered

    async def sync(self, enabled: bool, folder: str, base: str) -> None:
        """Starts the server if it should run and is not running; stops it otherwise."""
        # Settings saves come in quick bursts: without the lock each one starts its own copy
        # and the copies fight over the port.
        async with self._lock:
            await self._sync(enabled, folder, base)

    async def _sync(self, enabled: bool, folder: str, base: str) -> None:
        script = self.resolve(folder) if enabled else None
        if script is None:
            if enabled:
                log.info("%s: no install found (folder %r)", self.spec.name, folder)
            self.stop()
            return
        if self._proc is not None and self._script == script:
            if self._proc.poll() is None:
                return
            if time.monotonic() - self._started_at < RESTART_PAUSE_S:
                if not self._exit_logged:
                    log.warning(
                        "%s: the server exited (code %s); see %s",
                        self.spec.name,
                        self._proc.returncode,
                        self.log_path,
                    )
                    self._exit_logged = True
                return
        self.stop()
        if await self._answers(base or self.spec.default_url):
            log.info("%s: a server already answers at %s", self.spec.name, base)
            return
        self._start(script)

    def _command(self, script: Path) -> list[str]:
        if script.suffix.lower() == ".ps1":
            return [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(script),
            ]
        if sys.platform == "win32":
            return ["cmd.exe", "/d", "/c", str(script)]
        return ["sh", str(script)]

    def _start(self, script: Path) -> None:
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self._log = open(self.log_path, "ab")  # noqa: SIM115
        flags = 0
        if sys.platform == "win32":
            flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
        env = server_env()
        log.info("%s: starting %s", self.spec.name, script)
        self._proc = subprocess.Popen(
            self._command(script),
            cwd=script.parent,
            stdin=subprocess.DEVNULL,
            stdout=self._log,
            stderr=subprocess.STDOUT,
            creationflags=flags,
            env=env,
        )
        self._script = script
        self._started_at = time.monotonic()
        self._exit_logged = False
        if sys.platform == "win32":
            try:
                if self._job is None:
                    self._job = _KillOnCloseJob()
                self._job.add(self._proc.pid)
            except OSError as exc:
                log.warning("%s: no job object (%s)", self.spec.name, exc)

    def stop(self) -> None:
        proc, self._proc, self._script = self._proc, None, None
        if proc is not None and proc.poll() is None:
            log.info("%s: stopping the server (pid %s)", self.spec.name, proc.pid)
            if sys.platform == "win32":
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    capture_output=True,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                    check=False,
                )
            else:
                proc.kill()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                log.warning("%s: the server did not stop in time", self.spec.name)
        if self._log is not None:
            self._log.close()
            self._log = None


def build_local_servers(http: httpx.AsyncClient, log_dir: Path) -> dict[str, LocalServer]:
    return {pid: LocalServer(spec, http, log_dir) for pid, spec in SPECS.items()}
