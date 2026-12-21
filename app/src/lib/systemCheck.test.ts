import { describe, expect, it } from "vitest";
import type { ProvidersState, SystemInfo } from "../engine/types";
import { healthItem, providerPlan, systemItems, textSummary } from "./systemCheck";

const info = (over: Partial<SystemInfo> = {}): SystemInfo => ({
  engine_version: "0.3.3",
  os: "Windows 11",
  machine: "AMD64",
  python: "3.12",
  cpu: "cpu",
  cpu_cores: 8,
  cpu_threads: 16,
  ram_total_mb: 16000,
  ram_available_mb: 8000,
  gpus: [{ name: "RTX 4050 Laptop", vram_total_mb: 6141, driver: "610" } as SystemInfo["gpus"][number]],
  vram_budget_mb: 5200,
  ffmpeg: { found: true, version: "8.1", nvenc_encoders: ["h264_nvenc"] },
  models: { vram_budget_mb: 5200, vram_used_mb: 0, loaded: [] },
  data_dir: "C:/data",
  ...over,
});

describe("systemItems", () => {
  it("passes the reference laptop", () => {
    expect(systemItems(info()).every((i) => i.level === "ok")).toBe(true);
  });

  it("flags a missing FFmpeg as an error and a missing GPU as a warning", () => {
    const items = systemItems(info({ ffmpeg: { found: false }, gpus: [] }));
    expect(items.find((i) => i.id === "ffmpeg")?.level).toBe("error");
    expect(items.find((i) => i.id === "gpu")?.level).toBe("warn");
  });

  it("checks only the storage in the browser", () => {
    const items = systemItems(info({ browser: { user_agent: "x", webgpu: null, storage_usage_mb: 1, storage_quota_mb: 2, storage_persisted: false } }));
    expect(items).toHaveLength(1);
    expect(items[0]?.reason).toBe("storageNotPersisted");
  });
});

describe("healthItem", () => {
  it("reads the error kind from the message", () => {
    expect(healthItem("llm", "gemini", "Gemini", { ok: false, message: "auth: invalid key", models: [] }).reason).toBe("badKey");
    expect(healthItem("llm", "groq", "Groq", { ok: false, message: "quota: limit", models: [] }).level).toBe("warn");
    expect(healthItem("tts", "chatterbox", "Chatterbox", { ok: false, message: "starting: loading", models: [] }).reason).toBe("starting");
    expect(healthItem("llm", "x", "X", { ok: false, message: "boom", models: [] }).reason).toBe("failed");
    expect(healthItem("llm", "x", "X", { ok: true, message: "", models: [] }).level).toBe("ok");
  });
});

describe("providerPlan", () => {
  const state: ProvidersState = {
    keys_persistent: true,
    settings: {
      llm: [
        { id: "gemini", enabled: true, model: "", base_url: "" },
        { id: "ollama", enabled: false, model: "", base_url: "" },
      ],
      media: [{ id: "pexels", enabled: true, model: "", base_url: "" }],
    },
    providers: [
      { id: "gemini", category: "llm", mode: "free_api", name: "Gemini", license: "", needs_key: true, key_url: null, vram_mb: null, has_key: true },
      { id: "ollama", category: "llm", mode: "local", name: "Ollama", license: "", needs_key: false, key_url: null, vram_mb: null, has_key: false },
      { id: "pexels", category: "media", mode: "free_api", name: "Pexels", license: "", needs_key: true, key_url: null, vram_mb: null, has_key: false },
    ] as ProvidersState["providers"],
  };

  it("tests enabled providers and marks keyless ones without a request", () => {
    const plan = providerPlan(state);
    expect(plan.tests.map((t) => t.id)).toEqual(["gemini"]);
    expect(plan.items).toEqual([expect.objectContaining({ id: "pexels", level: "warn", reason: "noKey" })]);
  });
});

describe("textSummary", () => {
  it("reports when no text model works", () => {
    expect(textSummary([{ id: "gemini", group: "llm", name: "Gemini", level: "error", reason: "badKey" }])?.reason).toBe("noText");
    expect(textSummary([{ id: "gemini", group: "llm", name: "Gemini", level: "ok", reason: "ok" }])).toBeNull();
  });
});
