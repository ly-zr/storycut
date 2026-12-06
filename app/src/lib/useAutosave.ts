import { useEffect } from "react";
import { useProject } from "../state/projectStore";

const AUTOSAVE_MS = 30_000;
/** While the project is being edited, a saved state becomes an automatic version this often. */
export const AUTO_SNAPSHOT_MS = 10 * 60_000;

/**
 * Saves the project every 30 s when there are changes, with an automatic version snapshot
 * every 10 minutes of editing, and on Ctrl+S with a snapshot of the user (ADR 0017).
 */
export function useAutosave(onSnapshot?: () => void): void {
  useEffect(() => {
    const timer = setInterval(() => {
      const { saveState, snapshotAt, save } = useProject.getState();
      if (saveState !== "dirty" && saveState !== "error") return;
      void save(Date.now() - snapshotAt >= AUTO_SNAPSHOT_MS ? { kind: "auto" } : null);
    }, AUTOSAVE_MS);

    const onKey = (event: KeyboardEvent) => {
      // The physical S key, so Ctrl+S works with any keyboard layout.
      if ((event.ctrlKey || event.metaKey) && (event.code === "KeyS" || (!event.code && event.key.toLowerCase() === "s"))) {
        event.preventDefault();
        if (!useProject.getState().project) return;
        void useProject
          .getState()
          .save({ kind: "manual" })
          .then(() => onSnapshot?.());
      }
    };
    const onUnload = () => {
      if (useProject.getState().saveState !== "saved") void useProject.getState().save();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [onSnapshot]);
}
