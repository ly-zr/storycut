import i18n from "../i18n";
import { isTauri } from "../lib/platform";
import type { EngineApi } from "./api";
import { EngineClient } from "./client";

export type EngineStatus =
  | { state: "starting"; detail?: string }
  | { state: "ready"; engine: EngineApi }
  | { state: "error"; detail: string };

type ShellStatus =
  | { state: "starting"; detail?: string }
  | { state: "ready"; port: number; token: string }
  | { state: "error"; detail: string };

/**
 * Which engine this build talks to:
 * - desktop app (Tauri): the Python engine started by the shell;
 * - browser with VITE_ENGINE_URL (development): a Python engine started by hand;
 * - otherwise, and always in the web build (VITE_TARGET=web): the in-page TypeScript engine.
 */
export function engineMode(): "shell" | "remote" | "browser" {
  if (isTauri()) return "shell";
  if (import.meta.env.VITE_TARGET === "web") return "browser";
  return import.meta.env.VITE_ENGINE_URL ? "remote" : "browser";
}

/** Reports whether the engine is ready yet; the caller polls while it is "starting". */
export async function getEngineStatus(): Promise<EngineStatus> {
  const mode = engineMode();
  if (mode === "browser") {
    const { AnotherTabError, startBrowserEngine } = await import("../web/start");
    try {
      return { state: "ready", engine: await startBrowserEngine() };
    } catch (error) {
      if (error instanceof AnotherTabError) return { state: "error", detail: i18n.t("web.anotherTab") };
      return { state: "error", detail: error instanceof Error ? error.message : String(error) };
    }
  }
  if (mode === "shell") {
    const { invoke } = await import("@tauri-apps/api/core");
    const status = await invoke<ShellStatus>("engine_status");
    if (status.state !== "ready") return status;
    return {
      state: "ready",
      engine: new EngineClient(`http://127.0.0.1:${status.port}`, status.token),
    };
  }
  const url = import.meta.env.VITE_ENGINE_URL as string;
  const token = import.meta.env.VITE_ENGINE_TOKEN as string | undefined;
  if (!token) {
    return { state: "error", detail: "VITE_ENGINE_TOKEN is not set (see app/.env.example)" };
  }
  return { state: "ready", engine: new EngineClient(url, token) };
}
