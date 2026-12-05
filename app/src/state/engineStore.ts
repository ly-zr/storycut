import { create } from "zustand";
import type { EngineApi, EngineEvents } from "../engine/api";
import { getEngineStatus } from "../engine/connection";
import type { Job } from "../engine/types";

type Phase = "starting" | "ready" | "error";

interface EngineState {
  phase: Phase;
  detail: string | null;
  client: EngineApi | null;
  /** null until the event stream has had its first chance to connect. */
  connected: boolean | null;
  version: string | null;
  jobs: Record<string, Job>;
  connect: () => Promise<void>;
  upsertJob: (job: Job) => void;
}

let stream: EngineEvents | null = null;
let connecting: Promise<void> | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const useEngine = create<EngineState>((set) => ({
  phase: "starting",
  detail: null,
  client: null,
  connected: null,
  version: null,
  jobs: {},

  connect: () => {
    // React StrictMode and the retry button may call this concurrently.
    connecting ??= doConnect().finally(() => {
      connecting = null;
    });
    return connecting;
  },

  upsertJob: (job) => set((state) => ({ jobs: { ...state.jobs, [job.id]: job } })),
}));

async function doConnect(): Promise<void> {
  const set = useEngine.setState;
  set({ phase: "starting", detail: null, connected: null });

  // The shell may still be installing or starting the engine: poll until it is ready.
  let status;
  for (;;) {
    try {
      status = await getEngineStatus();
    } catch (error) {
      set({ phase: "error", detail: String(error) });
      return;
    }
    if (status.state !== "starting") break;
    set({ detail: status.detail ?? null });
    await sleep(500);
  }
  if (status.state === "error") {
    set({ phase: "error", detail: status.detail });
    return;
  }

  const client = status.engine;
  try {
    const health = await client.health();
    const jobs = await client.jobs(100);
    set({
      client,
      version: health.version,
      phase: "ready",
      jobs: Object.fromEntries(jobs.map((j) => [j.id, j])),
    });
  } catch (error) {
    set({ phase: "error", detail: String(error) });
    return;
  }

  stream?.stop();
  stream = client.events();
  stream.onStatus((connected) => set({ connected }));
  stream.on((event) => {
    if (event.type === "job.updated") useEngine.getState().upsertJob(event.data);
  });
  stream.start();
}

export function requireClient(): EngineApi {
  const client = useEngine.getState().client;
  if (!client) throw new Error("engine is not connected");
  return client;
}
