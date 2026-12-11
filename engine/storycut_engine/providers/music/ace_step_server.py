"""Starts the ACE-Step API server in the background and stops it with StoryCut.

When the ACE-Step provider is enabled and its folder is set, the engine runs
`start_api_server.bat` from that folder without a window. On Windows the server is put in a job
object that kills it when the engine exits, even if the engine is killed; on a normal exit the
engine also stops it itself. A server that already answers at the address is left alone.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path
from typing import IO, Any

import httpx

log = logging.getLogger(__name__)

SCRIPT = "start_api_server.bat"


def find_script(folder: str) -> Path | None:
    """The start script in the folder or one level below it (an unpacked archive's subfolder)."""
    root = Path(folder.strip().strip('"'))
    if not root.is_dir():
        return None
    direct = root / SCRIPT
    if direct.is_file():
        return direct
    for child in sorted(root.iterdir()):
        if child.is_dir() and (child / SCRIPT).is_file():
            return child / SCRIPT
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


class AceStepServer:
    """Keeps the background ACE-Step server in line with the settings."""

    def __init__(self, http: httpx.AsyncClient, log_dir: Path) -> None:
        self.http = http
        self.log_dir = log_dir
        self._proc: subprocess.Popen[bytes] | None = None
        self._log: IO[bytes] | None = None
        self._job: Any = None
        self._script: Path | None = None

    @property
    def running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    async def _answers(self, base: str) -> bool:
        try:
            response = await self.http.get(f"{base.rstrip('/')}/health", timeout=1.5)
        except httpx.HTTPError:
            return False
        return response.status_code == 200

    async def sync(self, enabled: bool, folder: str, base: str) -> None:
        """Starts the server if it should run and is not running; stops it otherwise."""
        script = find_script(folder) if enabled and folder.strip() else None
        if script is None:
            if enabled and folder.strip():
                log.warning("ACE-Step: no %s in %s", SCRIPT, folder)
            self.stop()
            return
        if self.running and self._script == script:
            return
        self.stop()
        if await self._answers(base):
            log.info("ACE-Step: a server already answers at %s; not starting another", base)
            return
        self._start(script)

    def _start(self, script: Path) -> None:
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self._log = open(self.log_dir / "ace-step-server.log", "ab")  # noqa: SIM115
        flags = 0
        if sys.platform == "win32":
            flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
            command = ["cmd.exe", "/d", "/c", str(script)]
        else:
            command = ["sh", str(script)]
        env = dict(os.environ)
        env.setdefault("PYTHONUNBUFFERED", "1")
        log.info("ACE-Step: starting %s", script)
        self._proc = subprocess.Popen(
            command,
            cwd=script.parent,
            stdin=subprocess.DEVNULL,
            stdout=self._log,
            stderr=subprocess.STDOUT,
            creationflags=flags,
            env=env,
        )
        self._script = script
        if sys.platform == "win32":
            try:
                if self._job is None:
                    self._job = _KillOnCloseJob()
                self._job.add(self._proc.pid)
            except OSError as exc:
                log.warning("ACE-Step: no job object (%s); it stops only on a normal exit", exc)

    def stop(self) -> None:
        proc, self._proc, self._script = self._proc, None, None
        if proc is not None and proc.poll() is None:
            log.info("ACE-Step: stopping the server (pid %s)", proc.pid)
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
                log.warning("ACE-Step: the server did not stop in time")
        if self._log is not None:
            self._log.close()
            self._log = None
