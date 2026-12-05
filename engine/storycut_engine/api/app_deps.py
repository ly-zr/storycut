"""Dependency helpers shared by routers."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from .context import EngineContext


def get_ctx(request: Request) -> EngineContext:
    return request.app.state.ctx


Ctx = Annotated[EngineContext, Depends(get_ctx)]
