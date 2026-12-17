// "Check everything" (ADR 0080): system, FFmpeg, GPU and every enabled AI provider in one list
// with a green / yellow / red mark and the reason. Settings run it on demand; the app runs it
// quietly once after launch and shows a banner only when something enabled is broken.

import { create } from "zustand";
import type { EngineApi } from "../engine/api";
import type { HealthStatus, ProvidersState, SystemInfo } from "../engine/types";

export type CheckLevel = "ok" | "warn" | "error";
export type CheckGroup = "system" | "llm" | "media" | "ranking" | "music" | "image" | "video" | "tts";

export interface CheckItem {
  id: string;
  group: CheckGroup;
  /** Shown as is (provider names), or an i18n key under check.items when `nameKey`. */
  name: string;
  nameKey?: boolean;
  level: CheckLevel;
  /** i18n key under check.reason. */
  reason: string;
  values?: Record<string, string | number>;
  /** The provider's own message, shown under the reason. */
  detail?: string;
}

/** Below this the reference models (SD 1.5, Chatterbox) do not fit (CLAUDE.md: 6 GB reference). */
const MIN_VRAM_MB = 5500;
const MIN_RAM_MB = 7500;
const PARALLEL_TESTS = 4;

export const PROVIDER_GROUPS: Exclude<CheckGroup, "system">[] = ["llm", "media", "ranking", "music", "image", "video", "tts"];

const gb = (mb: number) => (mb / 1024).toFixed(1);

/** Checks of the computer itself (desktop) or of the browser storage (web). */
export function systemItems(info: SystemInfo): CheckItem[] {
  const items: CheckItem[] = [];
  if (info.browser) {
    items.push(
      info.browser.storage_persisted === false
        ? { id: "storage", group: "system", name: "storage", nameKey: true, level: "warn", reason: "storageNotPersisted" }
        : { id: "storage", group: "system", name: "storage", nameKey: true, level: "ok", reason: "ok" },
    );
    return items;
  }
  items.push(
    info.ffmpeg.found
      ? { id: "ffmpeg", group: "system", name: "ffmpeg", nameKey: true, level: "ok", reason: "found", detail: info.ffmpeg.version ?? info.ffmpeg.path }
      : { id: "ffmpeg", group: "system", name: "ffmpeg", nameKey: true, level: "error", reason: "ffmpegMissing" },
  );
  const gpu = info.gpus[0];
  if (!gpu) {
    items.push({ id: "gpu", group: "system", name: "gpu", nameKey: true, level: "warn", reason: "noGpu" });
  } else {
    const low = gpu.vram_total_mb < MIN_VRAM_MB;
    items.push({
      id: "gpu",
      group: "system",
      name: "gpu",
      nameKey: true,
      level: low ? "warn" : "ok",
      reason: low ? "lowVram" : "gpu",
      values: { name: gpu.name, vram: gb(gpu.vram_total_mb), budget: gb(info.vram_budget_mb) },
    });
    const nvenc = info.ffmpeg.nvenc_encoders ?? [];
    if (info.ffmpeg.found) {
      items.push(
        nvenc.length
          ? { id: "nvenc", group: "system", name: "nvenc", nameKey: true, level: "ok", reason: "found", detail: nvenc.join(", ") }
          : { id: "nvenc", group: "system", name: "nvenc", nameKey: true, level: "warn", reason: "noNvenc" },
      );
      // Decoding video on the GPU (ADR 0121); only checked where NVENC is found.
      if (info.ffmpeg.gpu_decode !== undefined)
        items.push(
          info.ffmpeg.gpu_decode
            ? { id: "gpuDecode", group: "system", name: "gpuDecode", nameKey: true, level: "ok", reason: "ok" }
            : { id: "gpuDecode", group: "system", name: "gpuDecode", nameKey: true, level: "warn", reason: "noGpuDecode", values: { note: info.ffmpeg.gpu_decode_note ?? "" } },
        );
      // Composing frames on the GPU (ADR 0122).
      if (info.ffmpeg.gpu_compose !== undefined)
        items.push(
          info.ffmpeg.gpu_compose
            ? { id: "gpuCompose", group: "system", name: "gpuCompose", nameKey: true, level: "ok", reason: "ok" }
            : { id: "gpuCompose", group: "system", name: "gpuCompose", nameKey: true, level: "warn", reason: "noGpuCompose", values: { note: info.ffmpeg.gpu_compose_note ?? "" } },
        );
    }
  }
  if (info.ram_total_mb > 0) {
    const low = info.ram_total_mb < MIN_RAM_MB;
    items.push({
      id: "ram",
      group: "system",
      name: "ram",
      nameKey: true,
      level: low ? "warn" : "ok",
      reason: low ? "lowRam" : "ram",
      values: { total: gb(info.ram_total_mb), free: gb(info.ram_available_mb) },
    });
  }
  return items;
}

/** Turns a provider test answer into a mark: the message starts with the error kind. */
export function healthItem(group: CheckGroup, id: string, name: string, status: HealthStatus): CheckItem {
  if (status.ok) return { id, group, name, level: "ok", reason: "ok", detail: status.message || undefined };
  const message = status.message ?? "";
  const kind = /^(\w+):/.exec(message)?.[1] ?? "";
  const reason =
    kind === "auth" ? "badKey"
    : kind === "no_key" ? "noKey"
    : kind === "quota" ? "quota"
    : kind === "unavailable" ? "unavailable"
    : kind === "starting" ? "starting"
    : "failed";
  return { id, group, name, level: reason === "starting" || reason === "quota" ? "warn" : "error", reason, detail: message };
}

/** The enabled providers to test, and the ones answered without a request (no key). */
export function providerPlan(state: ProvidersState): { tests: { group: CheckGroup; id: string; name: string }[]; items: CheckItem[] } {
  const tests: { group: CheckGroup; id: string; name: string }[] = [];
  const items: CheckItem[] = [];
  for (const group of PROVIDER_GROUPS) {
    for (const entry of state.settings[group] ?? []) {
      if (!entry.enabled) continue;
      const info = state.providers.find((p) => p.id === entry.id);
      if (!info) continue;
      // A source without a key is skipped by the chain: a hint, not a failure.
      if (info.needs_key && !info.has_key) items.push({ id: info.id, group, name: info.name, level: "warn", reason: "noKey" });
      else tests.push({ group, id: info.id, name: info.name });
    }
  }
  return { tests, items };
}

/** No working text model: the wizard can still go on in the manual mode (ADR 0070). */
export function textSummary(items: CheckItem[]): CheckItem | null {
  const text = items.filter((i) => i.group === "llm");
  if (text.some((i) => i.level === "ok")) return null;
  return { id: "text", group: "llm", name: "text", nameKey: true, level: "error", reason: "noText" };
}

async function pool<T>(tasks: (() => Promise<T>)[], size: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, worker));
  return results;
}

interface CheckState {
  running: boolean;
  items: CheckItem[];
  at: number | null;
  error: string | null;
  /** The launch banner was closed. */
  dismissed: boolean;
}

export const useSystemCheck = create<CheckState>(() => ({ running: false, items: [], at: null, error: null, dismissed: false }));

const order: Record<CheckLevel, number> = { error: 0, warn: 1, ok: 2 };

/** Runs every check; results stream into the store as providers answer. */
export async function runSystemCheck(client: EngineApi): Promise<CheckItem[]> {
  if (useSystemCheck.getState().running) return useSystemCheck.getState().items;
  useSystemCheck.setState({ running: true, error: null, items: [] });
  try {
    const [info, state] = await Promise.all([client.system(), client.providers()]);
    const plan = providerPlan(state);
    let items = [...systemItems(info), ...plan.items];
    useSystemCheck.setState({ items });
    await pool(
      plan.tests.map((test) => async () => {
        let status: HealthStatus;
        try {
          status = await client.testProvider(test.id);
        } catch (e) {
          status = { ok: false, message: e instanceof Error ? e.message : String(e), models: [] };
        }
        items = [...items, healthItem(test.group, test.id, test.name, status)];
        useSystemCheck.setState({ items });
      }),
      PARALLEL_TESTS,
    );
    const summary = textSummary(items);
    if (summary) items = [summary, ...items];
    const groupIndex = (g: CheckGroup) => (g === "system" ? -1 : PROVIDER_GROUPS.indexOf(g));
    items = [...items].sort((a, b) => groupIndex(a.group) - groupIndex(b.group) || order[a.level] - order[b.level]);
    useSystemCheck.setState({ items, at: Date.now() });
    return items;
  } catch (e) {
    useSystemCheck.setState({ error: e instanceof Error ? e.message : String(e) });
    return [];
  } finally {
    useSystemCheck.setState({ running: false });
  }
}

export const problems = (items: CheckItem[]) => items.filter((i) => i.level === "error");
