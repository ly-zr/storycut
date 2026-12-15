"""Job queue with a GPU pool (one job at a time) and a CPU/network pool.

Handlers are async callables receiving a JobContext. Long blocking work must run in a thread
(asyncio.to_thread) and should call ctx.check_cancelled() between steps. Handlers can store a
checkpoint so that a job interrupted by a crash or restart continues where it stopped.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from ..events import EventBus
from ..providers.limits import reset_reporter, set_reporter
from .models import Job, JobPool, JobStatus
from .store import JobStore

log = logging.getLogger(__name__)


class JobCancelledError(Exception):
    pass


class UnknownJobKindError(ValueError):
    pass


Handler = Callable[["JobContext"], Awaitable[dict[str, Any] | None]]


@dataclass
class _Registration:
    handler: Handler
    pool: JobPool


class JobContext:
    def __init__(self, queue: JobQueue, job: Job) -> None:
        self._queue = queue
        self._job = job
        self._last_emit = 0.0

    @property
    def job_id(self) -> str:
        return self._job.id

    @property
    def params(self) -> dict[str, Any]:
        return self._job.params

    @property
    def checkpoint(self) -> dict[str, Any] | None:
        return self._job.checkpoint

    @property
    def cancelled(self) -> bool:
        return self._job.id in self._queue._cancel_requested

    def check_cancelled(self) -> None:
        if self.cancelled:
            raise JobCancelledError

    def progress(self, value: float, message: str | None = None) -> None:
        self.check_cancelled()
        self._job.progress = max(0.0, min(1.0, value))
        if message is not None:
            self._job.message = message
        now = time.monotonic()
        if now - self._last_emit >= 0.2 or value >= 1.0:
            self._last_emit = now
            self._queue._persist(self._job)

    def report_worker(self, label: str, fallbacks: list[dict[str, str]]) -> None:
        known = {(f["provider"], f["kind"]) for f in self._job.fallbacks}
        new = [f for f in fallbacks if (f["provider"], f["kind"]) not in known]
        if label == self._job.worker and not new:
            return
        self._job.worker = label
        self._job.fallbacks = [*self._job.fallbacks, *new][-10:]
        self._queue._persist(self._job)

    def others(self, kind: str) -> list[dict[str, Any]]:
        """Parameters of the other unfinished jobs of a kind (for an ETA of the whole batch)."""
        return [
            job.params
            for job in self._queue._jobs.values()
            if job.kind == kind
            and job.id != self._job.id
            and job.status in (JobStatus.QUEUED, JobStatus.RUNNING)
        ]

    def save_checkpoint(self, data: dict[str, Any]) -> None:
        self._job.checkpoint = data
        self._queue._persist(self._job)


class JobQueue:
    def __init__(self, store: JobStore, bus: EventBus, cpu_workers: int = 4) -> None:
        self._store = store
        self._bus = bus
        self._cpu_workers = cpu_workers
        self._handlers: dict[str, _Registration] = {}
        self._jobs: dict[str, Job] = {}  # unfinished jobs, in memory
        self._cond = asyncio.Condition()
        self._workers: list[asyncio.Task[None]] = []
        self._running: dict[str, asyncio.Task[Any]] = {}
        self._cancel_requested: set[str] = set()

    # -- registration -----------------------------------------------------------------------
    def register(self, kind: str, handler: Handler, pool: JobPool = JobPool.CPU) -> None:
        self._handlers[kind] = _Registration(handler, pool)

    @property
    def kinds(self) -> list[str]:
        return sorted(self._handlers)

    # -- lifecycle --------------------------------------------------------------------------
    async def start(self) -> None:
        for job in self._store.pending():
            self._jobs[job.id] = job
        self._workers.append(asyncio.create_task(self._worker(JobPool.GPU), name="gpu-worker"))
        for i in range(self._cpu_workers):
            self._workers.append(asyncio.create_task(self._worker(JobPool.CPU), name=f"cpu-{i}"))
        log.info("Job queue started with %d pending job(s)", len(self._jobs))

    async def stop(self) -> None:
        for task in self._workers:
            task.cancel()
        for task in list(self._running.values()):
            task.cancel()
        await asyncio.gather(*self._workers, *self._running.values(), return_exceptions=True)
        self._workers.clear()

    # -- public API -------------------------------------------------------------------------
    async def submit(
        self,
        kind: str,
        params: dict[str, Any] | None = None,
        project_id: str | None = None,
        depends_on: list[str] | None = None,
    ) -> Job:
        registration = self._handlers.get(kind)
        if registration is None:
            raise UnknownJobKindError(kind)
        job = Job(
            kind=kind,
            pool=registration.pool,
            params=params or {},
            project_id=project_id,
            depends_on=depends_on or [],
        )
        self._jobs[job.id] = job
        self._persist(job)
        async with self._cond:
            self._cond.notify_all()
        return job

    async def cancel(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        if job is None:
            return self._store.get(job_id)
        if job.status == JobStatus.QUEUED:
            self._finish(job, JobStatus.CANCELLED, message="cancelled")
            async with self._cond:
                self._cond.notify_all()
        elif job.status == JobStatus.RUNNING:
            self._cancel_requested.add(job_id)
            task = self._running.get(job_id)
            if task is not None:
                task.cancel()
        return job

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id) or self._store.get(job_id)

    def list(self, limit: int = 200) -> list[Job]:
        return self._store.list(limit=limit)

    # -- internals --------------------------------------------------------------------------
    def _persist(self, job: Job) -> None:
        self._store.upsert(job)
        self._bus.publish("job.updated", job.model_dump(mode="json"))

    def _finish(self, job: Job, status: JobStatus, **fields: Any) -> None:
        job.status = status
        for key, value in fields.items():
            setattr(job, key, value)
        self._jobs.pop(job.id, None)
        self._cancel_requested.discard(job.id)
        self._persist(job)

    def _dependency_state(self, job: Job) -> str:
        """'ready', 'wait' or 'broken'."""
        for dep_id in job.depends_on:
            if dep_id in self._jobs:
                return "wait"
            dep = self._store.get(dep_id)
            if dep is None or dep.status != JobStatus.DONE:
                return "broken"
        return "ready"

    def _take_next(self, pool: JobPool) -> Job | None:
        for job in sorted(self._jobs.values(), key=lambda j: j.created_at):
            if job.pool != pool or job.status != JobStatus.QUEUED:
                continue
            state = self._dependency_state(job)
            if state == "broken":
                self._finish(job, JobStatus.FAILED, error="a dependency did not finish")
                continue
            if state == "ready":
                job.status = JobStatus.RUNNING
                job.message = job.message or "started"
                self._persist(job)
                return job
        return None

    async def _worker(self, pool: JobPool) -> None:
        while True:
            async with self._cond:
                job = self._take_next(pool)
                while job is None:
                    await self._cond.wait()
                    job = self._take_next(pool)
            await self._run(job)
            async with self._cond:
                self._cond.notify_all()

    async def _run(self, job: Job) -> None:
        registration = self._handlers.get(job.kind)
        if registration is None:
            self._finish(job, JobStatus.FAILED, error=f"unknown job kind: {job.kind}")
            return
        ctx = JobContext(self, job)
        # The task copies the context: chains inside it report to this job.
        token = set_reporter(ctx.report_worker)
        try:
            task = asyncio.create_task(registration.handler(ctx))
        finally:
            reset_reporter(token)
        self._running[job.id] = task
        try:
            result = await task
        except (asyncio.CancelledError, JobCancelledError):
            if job.id in self._cancel_requested:
                self._finish(job, JobStatus.CANCELLED, message="cancelled")
            else:
                raise  # engine shutdown: keep the job queued for the next start
        except Exception as exc:
            log.exception("Job %s (%s) failed", job.id, job.kind)
            self._finish(job, JobStatus.FAILED, error=f"{type(exc).__name__}: {exc}")
        else:
            self._finish(job, JobStatus.DONE, progress=1.0, result=result or {}, message="done")
        finally:
            self._running.pop(job.id, None)
