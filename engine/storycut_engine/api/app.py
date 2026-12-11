"""FastAPI application: REST for commands, WebSocket for events."""

from __future__ import annotations

import asyncio
import logging
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from .. import __version__
from . import (
    routes_jobs,
    routes_presets,
    routes_projects,
    routes_providers,
    routes_system,
    routes_tts,
)
from .context import EngineContext

log = logging.getLogger(__name__)


def require_token(request: Request) -> None:
    expected = request.app.state.ctx.settings.token
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(token, expected):
        raise HTTPException(status_code=401, detail="invalid or missing token")


def create_app(ctx: EngineContext) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await ctx.jobs.start()
        try:
            await ctx.sync_local_servers()
        except Exception:  # a broken setting must not stop the engine
            log.exception("Could not start the local servers")
        try:
            yield
        finally:
            ctx.stop_local_servers()
            await ctx.jobs.stop()
            await ctx.models.unload_all()
            await ctx.http.aclose()

    app = FastAPI(title="StoryCut Engine", version=__version__, lifespan=lifespan)
    app.state.ctx = ctx
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(ctx.settings.allowed_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    protected = [Depends(require_token)]
    app.include_router(routes_system.router, prefix="/api", dependencies=protected)
    app.include_router(routes_jobs.router, prefix="/api", dependencies=protected)
    app.include_router(routes_projects.router, prefix="/api", dependencies=protected)
    app.include_router(routes_presets.router, prefix="/api", dependencies=protected)
    app.include_router(routes_providers.router, prefix="/api", dependencies=protected)
    app.include_router(routes_tts.router, prefix="/api", dependencies=protected)

    @app.websocket("/api/ws")
    async def events(websocket: WebSocket) -> None:
        # Browsers cannot set headers on WebSocket requests, so the token comes in the query.
        token = websocket.query_params.get("token", "")
        if not secrets.compare_digest(token, ctx.settings.token):
            await websocket.close(code=4401)
            return
        await websocket.accept()
        with ctx.bus.subscribe() as queue:
            await websocket.send_json({"type": "hello", "data": {"version": __version__}})
            receiver = asyncio.create_task(_drain(websocket))
            try:
                while not receiver.done():
                    getter = asyncio.create_task(queue.get())
                    done, _ = await asyncio.wait(
                        {getter, receiver}, return_when=asyncio.FIRST_COMPLETED
                    )
                    if getter in done:
                        await websocket.send_json(getter.result())
                    else:
                        getter.cancel()
            except (WebSocketDisconnect, RuntimeError):
                pass
            finally:
                receiver.cancel()

    return app


async def _drain(websocket: WebSocket) -> None:
    """Read (and ignore) client messages until the socket closes."""
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        return
