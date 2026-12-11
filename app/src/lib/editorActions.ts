// What the editor's buttons and hotkeys do: one function per action over the project, the
// playhead and the selection, so a button and its hotkey cannot behave differently.

import i18n from "../i18n";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { addMarker, copy, duplicate, editPoints, nearestEdit, paste, remove, split } from "./edit";
import { nextShuttle, type Action } from "./hotkeys";
import { clampZoom } from "./timelineView";

export const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** The selected clips that still exist (an undo may have taken some away). */
export function currentSelection(): Set<string> {
  const project = useProject.getState().project;
  const { selected } = useEditor.getState();
  if (!project || !selected.size) return new Set();
  const existing = new Set(project.timeline.tracks.flatMap((tr) => tr.clips.map((c) => c.id)));
  return new Set([...selected].filter((id) => existing.has(id)));
}

function seekBy(deltaUs: number) {
  const { time_us, seek, setPlaying } = usePlayhead.getState();
  setPlaying(false);
  useEditor.getState().setShuttle(0);
  const duration = useProject.getState().project?.timeline.duration_us ?? 0;
  seek(Math.min(Math.max(0, time_us + deltaUs), Math.max(duration, 0)));
}

export interface ActionContext {
  setZoom: (change: (pxPerSecond: number) => number) => void;
}

/** Runs an editor action; false when it does nothing (so the key may do its default). */
export function runAction(action: Action, ctx: ActionContext): boolean {
  const store = useProject.getState();
  const project = store.project;
  if (!project) return false;
  const editor = useEditor.getState();
  const playhead = usePlayhead.getState();
  const fps = project.settings.fps;
  const selection = currentSelection();
  const at = playhead.time_us;

  switch (action) {
    case "playPause":
      editor.setShuttle(0);
      playhead.setPlaying(!playhead.playing);
      return true;
    case "shuttleBack":
    case "shuttleForward": {
      const next = nextShuttle(editor.shuttle, playhead.playing, action === "shuttleForward" ? 1 : -1);
      editor.setShuttle(next.shuttle);
      playhead.setPlaying(next.play);
      return true;
    }
    case "shuttleStop":
      editor.setShuttle(0);
      playhead.setPlaying(false);
      return true;
    case "frameBack":
      seekBy(-1e6 / fps);
      return true;
    case "frameForward":
      seekBy(1e6 / fps);
      return true;
    case "secondBack":
      seekBy(-1e6);
      return true;
    case "secondForward":
      seekBy(1e6);
      return true;
    case "prevEdit":
    case "nextEdit": {
      const to = nearestEdit(editPoints(project.timeline), at, action === "nextEdit" ? 1 : -1);
      if (to === null) return true;
      playhead.setPlaying(false);
      editor.setShuttle(0);
      playhead.seek(to);
      return true;
    }
    case "split":
      store.edit("history.split", (tl) => split(tl, at, selection, newId)?.timeline ?? null);
      return true;
    case "delete":
    case "rippleDelete":
      if (!selection.size) return false;
      if (store.edit(`history.${action}`, (tl) => remove(tl, selection, action === "rippleDelete"))) editor.select([]);
      return true;
    case "copy":
      if (!selection.size) return false;
      editor.setClipboard(copy(project.timeline, selection));
      return true;
    case "cut":
      if (!selection.size) return false;
      editor.setClipboard(copy(project.timeline, selection));
      if (store.edit("history.cut", (tl) => remove(tl, selection, false))) editor.select([]);
      return true;
    case "paste": {
      if (!editor.clipboard.length) return false;
      let created: string[] = [];
      store.edit("history.paste", (tl) => {
        const out = paste(tl, editor.clipboard, at, newId);
        created = out?.created ?? [];
        return out?.timeline ?? null;
      });
      if (created.length) editor.select(created);
      return true;
    }
    case "duplicate": {
      if (!selection.size) return false;
      let created: string[] = [];
      store.edit("history.duplicate", (tl) => {
        const out = duplicate(tl, selection, newId);
        created = out?.created ?? [];
        return out?.timeline ?? null;
      });
      if (created.length) editor.select(created);
      return true;
    }
    case "selectAll":
      editor.select(project.timeline.tracks.filter((tr) => !tr.locked).flatMap((tr) => tr.clips.map((c) => c.id)));
      return true;
    case "deselect":
      if (!editor.selected.size) return false;
      editor.select([]);
      return true;
    case "undo":
      store.undo();
      return true;
    case "redo":
      store.redo();
      return true;
    case "zoomIn":
      ctx.setZoom((z) => clampZoom(z * 1.5));
      return true;
    case "zoomOut":
      ctx.setZoom((z) => clampZoom(z / 1.5));
      return true;
    case "marker": {
      const count = project.timeline.markers.filter((m) => m.kind === "note").length;
      store.edit("history.marker", (tl) => addMarker(tl, at, i18n.t("editor.markerLabel", { n: count + 1 }), newId("marker")));
      return true;
    }
  }
}
