// In-browser job queue: the web counterpart of engine/storycut_engine/jobs.
// Jobs persist in the key-value store, so a reload resumes them from their last checkpoint.

import type { Job } from "../engine/types";
import type { KeyValueStore } from "./storage";
import { nowSeconds, uid } from "./project";
import { setReporter } from "./providers/limits";

export type JobPool = Job["pool"];

export interface JobContext {
  readonly jobId: string;
  readonly params: Record<string, unknown>;
  readonly checkpoint: Record<string, unknown> | null;
  /** Aborted when the job is cancelled. */
  readonly signal: AbortSignal;
  progress(value: number, message?: string): void;
  saveCheckpoint(checkpoint: Record<string, unknown>): Promise<void>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

interface StoredJob extends Job {
  checkpoint: Record<string, unknown> | null;
}

export class CancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "CancelledError";
  }
}

const COLLECTION = "jobs";
const TERMINAL = new Set<Job["status"]>(["done", "failed", "cancelled"]);
const MAX_KEPT = 500;

/** Waits `ms`, or rejects with CancelledError when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function publicJob(job: StoredJob): Job {
  const { checkpoint: _checkpoint, ...rest } = job;
  return structuredClone(rest);
}

export class BrowserJobQueue {
  private readonly handlers = new Map<string, { handler: JobHandler; pool: JobPool }>();
  private readonly jobs = new Map<string, StoredJob>();
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly store: KeyValueStore,
    private readonly emit: (job: Job) => void,
    /** The web version has no local GPU models; "gpu" jobs still run one at a time. */
    private readonly limits: Record<JobPool, number> = { gpu: 1, cpu: 3 },
  ) {}

  register(kind: string, handler: JobHandler, pool: JobPool = "cpu"): void {
    this.handlers.set(kind, { handler, pool });
  }

  /** Loads saved jobs; ones interrupted by a reload go back to the queue. */
  async init(): Promise<void> {
    const saved = await this.store.entries<StoredJob>(COLLECTION);
    for (const [, job] of saved) {
      if (job.status === "running") {
        job.status = "queued";
        job.message = "resumed after reload";
        await this.persist(job);
      }
      this.jobs.set(job.id, job);
    }
    await this.prune();
    this.schedule();
  }

  list(limit = 200): Job[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit)
      .map(publicJob);
  }

  async submit(
    kind: string,
    params: Record<string, unknown> = {},
    projectId: string | null = null,
    dependsOn: string[] = [],
  ): Promise<Job> {
    const entry = this.handlers.get(kind);
    if (!entry) throw new Error(`unknown job kind: ${kind}`);
    const now = nowSeconds();
    const job: StoredJob = {
      id: uid(),
      kind,
      pool: entry.pool,
      project_id: projectId,
      params,
      status: "queued",
      progress: 0,
      message: "",
      depends_on: dependsOn,
      result: null,
      error: null,
      checkpoint: null,
      created_at: now,
      updated_at: now,
    };
    this.jobs.set(job.id, job);
    await this.persist(job);
    this.emit(publicJob(job));
    this.schedule();
    return publicJob(job);
  }

  async cancel(id: string): Promise<Job> {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`no such job: ${id}`);
    if (job.status === "queued") {
      await this.finish(job, "cancelled");
    } else if (job.status === "running") {
      this.running.get(id)?.abort();
    }
    return publicJob(job);
  }

  private async persist(job: StoredJob): Promise<void> {
    job.updated_at = nowSeconds();
    await this.store.put(COLLECTION, job.id, job);
  }

  private async finish(
    job: StoredJob,
    status: "done" | "failed" | "cancelled",
    extra: Partial<StoredJob> = {},
  ): Promise<void> {
    Object.assign(job, { status, ...extra });
    await this.persist(job);
    this.emit(publicJob(job));
    this.schedule();
  }

  private async prune(): Promise<void> {
    const finished = [...this.jobs.values()]
      .filter((j) => TERMINAL.has(j.status))
      .sort((a, b) => b.updated_at - a.updated_at);
    for (const job of finished.slice(MAX_KEPT)) {
      this.jobs.delete(job.id);
      await this.store.delete(COLLECTION, job.id);
    }
  }

  private schedule(): void {
    const queued = [...this.jobs.values()]
      .filter((j) => j.status === "queued")
      .sort((a, b) => a.created_at - b.created_at);
    for (const job of queued) {
      const deps = job.depends_on.map((id) => this.jobs.get(id));
      const broken = deps.find((d) => !d || d.status === "failed" || d.status === "cancelled");
      if (broken !== undefined || deps.includes(undefined)) {
        void this.finish(job, "failed", { error: "a job it depends on did not finish" });
        continue;
      }
      if (!deps.every((d) => d?.status === "done")) continue;
      const busy = [...this.running.keys()].filter((id) => this.jobs.get(id)?.pool === job.pool);
      if (busy.length >= this.limits[job.pool]) continue;
      void this.run(job);
    }
  }

  private async run(job: StoredJob): Promise<void> {
    const entry = this.handlers.get(job.kind);
    const controller = new AbortController();
    this.running.set(job.id, controller);
    setReporter(controller.signal, (worker, fallbacks) => {
      const known = new Set((job.fallbacks ?? []).map((f) => `${f.provider}/${f.kind}`));
      const added = fallbacks.filter((f) => !known.has(`${f.provider}/${f.kind}`));
      if (worker === job.worker && !added.length) return;
      job.worker = worker;
      job.fallbacks = [...(job.fallbacks ?? []), ...added].slice(-10);
      job.updated_at = nowSeconds();
      this.emit(publicJob(job));
    });
    job.status = "running";
    job.error = null;
    try {
      await this.persist(job);
      this.emit(publicJob(job));
      if (!entry) throw new Error(`unknown job kind: ${job.kind}`);
      const result = await entry.handler({
        params: job.params,
        jobId: job.id,
        checkpoint: job.checkpoint,
        signal: controller.signal,
        progress: (value, message) => {
          job.progress = Math.min(1, Math.max(0, value));
          if (message !== undefined) job.message = message;
          job.updated_at = nowSeconds();
          this.emit(publicJob(job));
        },
        saveCheckpoint: async (checkpoint) => {
          job.checkpoint = checkpoint;
          await this.persist(job);
        },
      });
      this.running.delete(job.id);
      await this.finish(job, "done", { progress: 1, result });
    } catch (error) {
      this.running.delete(job.id);
      if (controller.signal.aborted || error instanceof CancelledError) {
        await this.finish(job, "cancelled");
      } else {
        const message = error instanceof Error ? error.message : String(error);
        await this.finish(job, "failed", { error: message });
      }
    }
  }
}

/** Test job, same as the Python `debug.countdown`: resumable via checkpoint. */
export const debugCountdown: JobHandler = async (ctx) => {
  const steps = Number(ctx.params.steps ?? 10);
  const stepS = Number(ctx.params.step_s ?? 0.5);
  const start = Number(ctx.checkpoint?.done ?? 0);
  for (let i = start; i < steps; i++) {
    await sleep(stepS * 1000, ctx.signal);
    await ctx.saveCheckpoint({ done: i + 1 });
    ctx.progress((i + 1) / steps, `step ${i + 1}/${steps}`);
  }
  return { steps, resumed_from: start };
};
