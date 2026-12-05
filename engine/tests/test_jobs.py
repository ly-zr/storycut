from __future__ import annotations

import asyncio
from pathlib import Path

from storycut_engine.events import EventBus
from storycut_engine.jobs import JobContext, JobPool, JobQueue, JobStatus, JobStore


async def wait_for(queue: JobQueue, job_id: str, status: JobStatus, timeout: float = 3) -> None:
    async def poll() -> None:
        while (job := queue.get(job_id)) is None or job.status != status:
            await asyncio.sleep(0.01)

    await asyncio.wait_for(poll(), timeout)


async def test_gpu_pool_runs_one_job_at_a_time(tmp_path: Path) -> None:
    queue = JobQueue(JobStore(tmp_path / "jobs.db"), EventBus(), cpu_workers=2)
    active = 0
    peak = 0

    async def handler(ctx: JobContext) -> dict[str, int]:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.02)
        active -= 1
        return {}

    queue.register("gpu", handler, JobPool.GPU)
    await queue.start()
    jobs = [await queue.submit("gpu") for _ in range(4)]
    for job in jobs:
        await wait_for(queue, job.id, JobStatus.DONE)
    await queue.stop()
    assert peak == 1


async def test_dependencies_and_failure(tmp_path: Path) -> None:
    queue = JobQueue(JobStore(tmp_path / "jobs.db"), EventBus())
    order: list[str] = []

    async def ok(ctx: JobContext) -> dict[str, str]:
        await asyncio.sleep(0.02)
        order.append(ctx.params["name"])
        return {}

    async def boom(ctx: JobContext) -> None:
        raise RuntimeError("bad")

    queue.register("ok", ok)
    queue.register("boom", boom)
    await queue.start()
    first = await queue.submit("ok", {"name": "first"})
    second = await queue.submit("ok", {"name": "second"}, depends_on=[first.id])
    failing = await queue.submit("boom")
    after_failure = await queue.submit("ok", {"name": "never"}, depends_on=[failing.id])
    await wait_for(queue, second.id, JobStatus.DONE)
    await wait_for(queue, after_failure.id, JobStatus.FAILED)
    await queue.stop()
    assert order == ["first", "second"]
    failed = queue.get(failing.id)
    assert failed is not None and failed.error == "RuntimeError: bad"


async def test_cancel_running_job(tmp_path: Path) -> None:
    queue = JobQueue(JobStore(tmp_path / "jobs.db"), EventBus())

    async def slow(ctx: JobContext) -> None:
        await asyncio.sleep(10)

    queue.register("slow", slow)
    await queue.start()
    job = await queue.submit("slow")
    await wait_for(queue, job.id, JobStatus.RUNNING)
    await queue.cancel(job.id)
    await wait_for(queue, job.id, JobStatus.CANCELLED)
    await queue.stop()


async def test_resume_from_checkpoint_after_restart(tmp_path: Path) -> None:
    db = tmp_path / "jobs.db"
    seen_checkpoints: list[object] = []

    async def stepwise(ctx: JobContext) -> dict[str, int]:
        seen_checkpoints.append(ctx.checkpoint)
        start = (ctx.checkpoint or {}).get("done", 0)
        for i in range(start, 5):
            await asyncio.sleep(0.05)
            ctx.save_checkpoint({"done": i + 1})
        return {"start": start}

    queue = JobQueue(JobStore(db), EventBus())
    queue.register("step", stepwise)
    await queue.start()
    job = await queue.submit("step")
    await asyncio.sleep(0.13)  # ~2 steps done
    await queue.stop()  # simulated shutdown in the middle of the job

    restarted = JobQueue(JobStore(db), EventBus())
    restarted.register("step", stepwise)
    await restarted.start()
    await wait_for(restarted, job.id, JobStatus.DONE)
    await restarted.stop()
    done = restarted.get(job.id)
    assert done is not None and done.result is not None
    assert done.result["start"] >= 1
    assert seen_checkpoints[0] is None
