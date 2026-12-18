// Auto-update of the desktop app (ADR 0077): a quiet check on launch against GitHub Releases;
// the user decides when to install. The web version updates itself and never checks.

import { create } from "zustand";
import { isTauri } from "./platform";
import { useProject } from "../state/projectStore";

type Phase = "idle" | "checking" | "none" | "available" | "downloading" | "installing" | "error";

interface UpdateState {
  phase: Phase;
  /** The newer version, when one is available. */
  version: string | null;
  notes: string | null;
  /** Downloaded share 0–1 while downloading (null: size unknown). */
  progress: number | null;
  error: string | null;
  /** "Later" hides the banner until the next launch. */
  dismissed: boolean;
}

export const useUpdater = create<UpdateState>(() => ({
  phase: "idle",
  version: null,
  notes: null,
  progress: null,
  error: null,
  dismissed: false,
}));

type Update = Awaited<ReturnType<typeof import("@tauri-apps/plugin-updater").check>>;
let pending: Update = null;

/** Asks GitHub for a newer release. `quiet`: a failure (offline) is not shown as an error. */
export async function checkForUpdate(quiet = false): Promise<void> {
  if (!isTauri()) return;
  const { phase } = useUpdater.getState();
  if (phase === "checking" || phase === "downloading" || phase === "installing") return;
  useUpdater.setState({ phase: "checking", error: null });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    pending = await check({ timeout: 20_000 });
    useUpdater.setState(
      pending
        ? { phase: "available", version: pending.version, notes: pending.body ?? null, dismissed: false }
        : { phase: "none", version: null, notes: null },
    );
  } catch (error) {
    console.warn("Update check failed:", error);
    useUpdater.setState({ phase: quiet ? "idle" : "error", error: String(error) });
  }
}

/** Saves the project, downloads and installs the update, then restarts the app. */
export async function installUpdate(): Promise<void> {
  if (!pending) return;
  try {
    const project = useProject.getState();
    if (project.project && project.saveState !== "saved") await project.save();
    let total = 0;
    let got = 0;
    useUpdater.setState({ phase: "downloading", progress: null, error: null });
    await pending.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      else if (event.event === "Progress") {
        got += event.data.chunkLength;
        useUpdater.setState({ progress: total ? Math.min(1, got / total) : null });
      } else useUpdater.setState({ phase: "installing" });
    });
    // On Windows the installer closes the app itself; elsewhere restart into the new version.
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (error) {
    useUpdater.setState({ phase: "error", error: String(error) });
  }
}
