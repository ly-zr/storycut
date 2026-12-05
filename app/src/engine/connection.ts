import { isTauri } from "../lib/platform";

export type EngineStatus =
  | { state: "starting"; detail?: string }
  | { state: "ready"; port: number; token: string }
  | { state: "error"; detail: string };

/** Asks the app shell how to reach the engine. In a plain browser, uses VITE_ENGINE_* vars. */
export async function getEngineStatus(): Promise<EngineStatus> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<EngineStatus>("engine_status");
  }
  const url = import.meta.env.VITE_ENGINE_URL as string | undefined;
  const token = import.meta.env.VITE_ENGINE_TOKEN as string | undefined;
  if (!url || !token) {
    return {
      state: "error",
      detail: "VITE_ENGINE_URL / VITE_ENGINE_TOKEN are not set (see app/.env.example)",
    };
  }
  return { state: "ready", port: Number(new URL(url).port), token };
}

export function engineBaseUrl(port: number): string {
  const override = import.meta.env.VITE_ENGINE_URL as string | undefined;
  return override && !isTauri() ? override : `http://127.0.0.1:${port}`;
}
