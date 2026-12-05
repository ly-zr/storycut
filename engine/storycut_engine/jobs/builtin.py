"""Built-in job handlers. Real pipeline handlers are registered by their own modules."""

from __future__ import annotations

import asyncio
from typing import Any

from .models import JobPool
from .queue import JobContext, JobQueue


async def debug_countdown(ctx: JobContext) -> dict[str, Any]:
    """A test job: counts `steps` steps of `step_s` seconds, resumable via checkpoint."""
    steps = int(ctx.params.get("steps", 10))
    step_s = float(ctx.params.get("step_s", 0.5))
    start = int((ctx.checkpoint or {}).get("done", 0))
    for i in range(start, steps):
        await asyncio.sleep(step_s)
        ctx.save_checkpoint({"done": i + 1})
        ctx.progress((i + 1) / steps, f"step {i + 1}/{steps}")
    return {"steps": steps, "resumed_from": start}


def register_builtin(queue: JobQueue) -> None:
    queue.register("debug.countdown", debug_countdown, JobPool.CPU)
    queue.register("debug.gpu_countdown", debug_countdown, JobPool.GPU)
