import type { BrowserInfo } from "../engine/types";
import { BrowserEngine, type BrowserEnvironment } from "./browserEngine";
import { IndexedDbStore } from "./storage";

const LOCK_NAME = "storycut-browser-engine";

export class AnotherTabError extends Error {
  constructor() {
    super("StoryCut is already open in another tab of this browser. Close it and retry.");
    this.name = "AnotherTabError";
  }
}

function download(fileName: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const mb = (bytes: number | undefined) => (bytes === undefined ? null : Math.round(bytes / 2 ** 20));

async function browserInfo(): Promise<BrowserInfo> {
  let webgpu: string | null = null;
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (gpu) {
    try {
      const adapter = (await gpu.requestAdapter()) as {
        info?: { vendor?: string; architecture?: string; description?: string };
      } | null;
      if (adapter) {
        const info = adapter.info ?? {};
        webgpu = [info.vendor, info.architecture, info.description].filter(Boolean).join(" · ") || "yes";
      }
    } catch {
      webgpu = null;
    }
  }
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  const persisted = await navigator.storage?.persisted?.().catch(() => null);
  return {
    user_agent: navigator.userAgent,
    webgpu,
    storage_usage_mb: mb(estimate?.usage),
    storage_quota_mb: mb(estimate?.quota),
    storage_persisted: persisted ?? null,
  };
}

let started: Promise<BrowserEngine> | null = null;

/**
 * Starts the browser engine once per page. Only one tab may run it at a time (Web Locks),
 * otherwise two tabs would run the same jobs and overwrite each other's projects.
 */
export function startBrowserEngine(): Promise<BrowserEngine> {
  started ??= (async () => {
    if (navigator.locks) {
      const acquired = await new Promise<boolean>((resolve) => {
        void navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
          resolve(lock !== null);
          // Hold the lock for the life of the page.
          return lock ? new Promise<void>(() => {}) : undefined;
        });
      });
      if (!acquired) throw new AnotherTabError();
    }
    // Ask the browser not to evict projects under storage pressure (it may refuse).
    void navigator.storage?.persist?.().catch(() => false);
    const store = await IndexedDbStore.open();
    const env: BrowserEnvironment = { download, browserInfo, fetch: (...args) => fetch(...args) };
    return BrowserEngine.create(store, env);
  })().catch((error: unknown) => {
    started = null;
    throw error;
  });
  return started;
}
