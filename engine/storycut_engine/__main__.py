"""Entry point: python -m storycut_engine [--port N] [--watch-stdin]

Prints one line to stdout once the server accepts connections:
    STORYCUT_ENGINE_READY {"port": 12345, "version": "..."}
The app shell reads that line to learn the port. Everything else goes to stderr and the log.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
import socket
import sys
import threading

import uvicorn

from . import __version__
from .api import EngineContext, create_app
from .config import Settings
from .logging_setup import setup_logging

log = logging.getLogger("storycut_engine")


def _watch_stdin(server: uvicorn.Server) -> None:
    """Exit when the parent process goes away (its end of our stdin pipe closes)."""

    def run() -> None:
        try:
            while sys.stdin.buffer.read(1024):
                pass
        except (OSError, ValueError):
            pass
        log.info("Parent process is gone; shutting down")
        server.should_exit = True

    threading.Thread(target=run, name="stdin-watch", daemon=True).start()


async def _serve(settings: Settings, watch_stdin: bool) -> None:
    ctx = EngineContext.build(settings)
    app = create_app(ctx)

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((settings.host, settings.port))
    port = sock.getsockname()[1]

    config = uvicorn.Config(app, log_config=None, access_log=False, ws_ping_interval=20)
    server = uvicorn.Server(config)
    if watch_stdin:
        _watch_stdin(server)

    serve_task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        if serve_task.done():
            await serve_task  # re-raise the startup error
            return
        await asyncio.sleep(0.05)

    log.info(
        "Engine %s listening on %s:%d (data: %s)",
        __version__,
        settings.host,
        port,
        settings.data_dir,
    )
    if settings.token_generated:
        log.warning("No STORYCUT_TOKEN given; development token: %s", settings.token)
    print("STORYCUT_ENGINE_READY " + json.dumps({"port": port, "version": __version__}), flush=True)
    await serve_task


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="storycut_engine")
    parser.add_argument("--port", type=int, default=None, help="0 = pick a free port")
    parser.add_argument(
        "--watch-stdin", action="store_true", help="exit when stdin closes (used by the app shell)"
    )
    args = parser.parse_args(argv)

    settings = Settings.from_env(port=args.port)
    settings.ensure_dirs()
    # The dev token is printed on purpose; a token from the shell is masked everywhere.
    setup_logging(settings.log_dir, [] if settings.token_generated else [settings.token])
    log.info("Starting StoryCut engine %s (pid %d)", __version__, os.getpid())
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(_serve(settings, args.watch_stdin))
    return 0


if __name__ == "__main__":
    sys.exit(main())
