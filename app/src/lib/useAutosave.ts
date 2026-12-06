import { useEffect } from "react";
import { useProject } from "../state/projectStore";

const AUTOSAVE_MS = 30_000;

/** Saves the project every 30 s when there are changes, and on Ctrl+S (with a snapshot). */
export function useAutosave(onSnapshot?: () => void): void {
  useEffect(() => {
    const timer = setInterval(() => {
      const { saveState } = useProject.getState();
      if (saveState === "dirty" || saveState === "error") void useProject.getState().save();
    }, AUTOSAVE_MS);

    const onKey = (event: KeyboardEvent) => {
      // The physical S key, so Ctrl+S works with any keyboard layout.
      if ((event.ctrlKey || event.metaKey) && (event.code === "KeyS" || (!event.code && event.key.toLowerCase() === "s"))) {
        event.preventDefault();
        if (!useProject.getState().project) return;
        void useProject
          .getState()
          .save(true)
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
