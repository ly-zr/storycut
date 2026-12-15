import { describe, expect, it } from "vitest";
import { LimitMemory, reportWorker, resetAfter, setReporter, workerLabel } from "./limits";

describe("provider limits", () => {
  it("knows when a limit resets", () => {
    const noon = Date.UTC(2026, 11, 15, 12) / 1000;
    expect(resetAfter("Please retry in 17.5s", noon)).toBe(17.5);
    expect(resetAfter("requests per day exceeded", noon)).toBe(12 * 3600);
    expect(resetAfter("busy", noon)).toBe(60);
  });

  it("skips a provider until its limit resets", () => {
    let now = 1000;
    const memory = new LimitMemory(() => now);
    memory.note({ provider: "groq", kind: "unavailable", detail: "down" });
    expect(memory.blocked("groq")).toBeNull();
    memory.note({ provider: "groq", kind: "quota", detail: "retry after 30s" });
    expect(memory.blocked("groq")).toContain("limit");
    now += 31;
    expect(memory.blocked("groq")).toBeNull();
  });

  it("reports the worker to the job of a signal", () => {
    const controller = new AbortController();
    const seen: unknown[] = [];
    setReporter(controller.signal, (worker, fallbacks) => seen.push([worker, fallbacks]));
    reportWorker(controller.signal, workerLabel("Groq", "llama"), [{ provider: "gemini", kind: "quota", detail: "x" }]);
    reportWorker(undefined, "nobody");
    expect(seen).toEqual([["Groq · llama", [{ provider: "gemini", kind: "quota", message: "x" }]]]);
  });
});
