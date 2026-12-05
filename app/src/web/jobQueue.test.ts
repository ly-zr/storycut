import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../engine/types";
import { BrowserJobQueue, debugCountdown, sleep } from "./jobQueue";
import { MemoryStore } from "./storage";

describe("browser job queue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at most one gpu job at a time", async () => {
    const queue = new BrowserJobQueue(new MemoryStore(), () => {});
    let active = 0;
    let peak = 0;
    queue.register(
      "gpu.work",
      async (ctx) => {
        active++;
        peak = Math.max(peak, active);
        await sleep(100, ctx.signal);
        active--;
        return {};
      },
      "gpu",
    );
    await Promise.all([1, 2, 3].map(() => queue.submit("gpu.work")));
    await vi.runAllTimersAsync();
    expect(peak).toBe(1);
    expect(queue.list().every((j) => j.status === "done")).toBe(true);
  });

  it("cancels queued and running jobs", async () => {
    const queue = new BrowserJobQueue(new MemoryStore(), () => {}, { gpu: 1, cpu: 1 });
    queue.register("debug.countdown", debugCountdown);
    const first = await queue.submit("debug.countdown", { steps: 10, step_s: 1 });
    const second = await queue.submit("debug.countdown", { steps: 10, step_s: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    await queue.cancel(second.id);
    await queue.cancel(first.id);
    await vi.runAllTimersAsync();
    const byId = Object.fromEntries(queue.list().map((j) => [j.id, j]));
    expect(byId[first.id]?.status).toBe("cancelled");
    expect(byId[second.id]?.status).toBe("cancelled");
  });

  it("fails a job whose dependency failed", async () => {
    const queue = new BrowserJobQueue(new MemoryStore(), () => {});
    queue.register("boom", async () => {
      throw new Error("boom");
    });
    queue.register("after", async () => ({}));
    const boom = await queue.submit("boom");
    const after = await queue.submit("after", {}, null, [boom.id]);
    await vi.runAllTimersAsync();
    const byId = Object.fromEntries(queue.list().map((j) => [j.id, j]));
    expect(byId[boom.id]).toMatchObject({ status: "failed", error: "boom" });
    expect(byId[after.id]?.status).toBe("failed");
  });

  it("resumes an interrupted job from its checkpoint after a reload", async () => {
    const store = new MemoryStore();
    const first = new BrowserJobQueue(store, () => {});
    first.register("debug.countdown", debugCountdown);
    const job = await first.submit("debug.countdown", { steps: 5, step_s: 1 });
    await vi.advanceTimersByTimeAsync(2500); // two steps done, then the "tab closes"

    const seen: Job[] = [];
    const second = new BrowserJobQueue(store, (j) => seen.push(j));
    second.register("debug.countdown", debugCountdown);
    await second.init();
    await vi.runAllTimersAsync();
    const resumed = second.list().find((j) => j.id === job.id);
    expect(resumed?.status).toBe("done");
    expect(resumed?.result).toEqual({ steps: 5, resumed_from: 2 });
  });
});
