import { create } from "zustand";
import type { Language, Project, SnapshotRequest, Timeline, VideoFormat } from "../engine/types";
import { asShort } from "../lib/shorts";
import { requireClient } from "./engineStore";
import { applyPreset, type SeriesPreset } from "../lib/seriesPreset";
import { syncSubtitles } from "../lib/subtitles";

export type SaveState = "saved" | "dirty" | "saving" | "error";

/** One step of the undo history: the timeline before and after an edit (docs/timeline.md). */
export interface HistoryEntry {
  /** i18n key of the operation, shown in the Edit menu tooltips. */
  label: string;
  before: Timeline;
  after: Timeline;
}

/** Depth of the undo history. */
export const HISTORY_DEPTH = 500;

interface ProjectState {
  directory: string | null;
  project: Project | null;
  saveState: SaveState;
  saveError: string | null;
  /** Incremented on every change; lets a save know whether edits happened meanwhile. */
  revision: number;
  /** When the last version snapshot was made (or the project opened), Date.now() ms. */
  snapshotAt: number;

  /** With a series preset the new project starts from its settings (ADR 0059). */
  createProject: (directory: string, title: string, language: Language, preset?: SeriesPreset | null, format?: VideoFormat) => Promise<void>;
  openProject: (path: string) => Promise<void>;
  /** Web version: opens a project from the text of a project.storycut.json file. */
  importProject: (text: string) => Promise<void>;
  setLoaded: (directory: string, project: Project) => void;
  /** A change outside the timeline editor; a change of the timeline here clears the history. */
  update: (change: (project: Project) => Project) => void;

  past: HistoryEntry[];
  future: HistoryEntry[];
  /** The timeline when a drag began; edits during the drag are one history step. */
  gestureBase: Timeline | null;
  /** Applies an undoable timeline edit; false when the operation cannot be done. */
  edit: (label: string, change: (timeline: Timeline) => Timeline | null) => boolean;
  beginGesture: () => void;
  /** During a drag: the timeline is the drag's base with `change` applied (null keeps it). */
  gesture: (change: (base: Timeline) => Timeline | null) => void;
  endGesture: (label: string) => void;
  undo: () => void;
  redo: () => void;
  /** Saves pending changes; with `snapshot` the saved state also becomes a version (ADR 0017). */
  save: (snapshot?: SnapshotRequest | null) => Promise<void>;
  close: () => void;
}

export const useProject = create<ProjectState>((set, get) => ({
  directory: null,
  project: null,
  saveState: "saved",
  saveError: null,
  revision: 0,
  snapshotAt: 0,
  past: [],
  future: [],
  gestureBase: null,

  createProject: async (directory, title, language, preset = null, format = "long") => {
    const client = requireClient();
    const result = await client.createProject(directory, title, language);
    let project = result.project;
    if (preset) {
      const copied = (await client.copySeriesPresetFiles?.(result.directory, preset.id))?.files ?? [];
      project = applyPreset(project, preset, copied);
    }
    // A Short (ADR 0087): a 9:16 frame and its narration, chosen once.
    if (format === "short") project = asShort(project);
    if (preset || format === "short") {
      const { updated_at } = await client.saveProject(result.directory, project);
      project = { ...project, updated_at };
    }
    get().setLoaded(result.directory, project);
  },

  openProject: async (path) => {
    const result = await requireClient().openProject(path);
    get().setLoaded(result.directory, result.project);
  },

  importProject: async (text) => {
    const client = requireClient();
    if (!client.importProject) throw new Error("this engine cannot import project files");
    const result = await client.importProject(text);
    get().setLoaded(result.directory, result.project);
  },

  setLoaded: (directory, project) =>
    set({
      directory,
      project,
      saveState: "saved",
      saveError: null,
      revision: 0,
      snapshotAt: Date.now(),
      past: [],
      future: [],
      gestureBase: null,
    }),

  update: (change) => {
    const { project } = get();
    if (!project) return;
    const changed = change(project);
    // Subtitles follow their voice (ADR 0123): new word timings or a re-voiced fragment.
    const synced = syncSubtitles(changed, changed.timeline);
    const next = synced === changed.timeline ? changed : { ...changed, timeline: synced };
    // Steps recorded against another timeline could not be undone exactly; subtitles that
    // only followed the voice are one more undoable step.
    const keep = changed.timeline === project.timeline;
    const followed = keep && synced !== changed.timeline;
    set((state) => ({
      project: next,
      saveState: "dirty",
      revision: state.revision + 1,
      ...(followed
        ? { past: [...state.past.slice(-(HISTORY_DEPTH - 1)), { label: "history.subtitlesFollow", before: project.timeline, after: synced }], future: [] }
        : keep
          ? {}
          : { past: [], future: [], gestureBase: null }),
    }));
  },

  edit: (label, change) => {
    const { project, gestureBase } = get();
    if (!project || gestureBase) return false;
    const changed = change(project.timeline);
    if (!changed || changed === project.timeline) return false;
    const after = syncSubtitles(project, changed);
    set((state) => ({
      project: { ...project, timeline: after },
      saveState: "dirty",
      revision: state.revision + 1,
      past: [...state.past.slice(-(HISTORY_DEPTH - 1)), { label, before: project.timeline, after }],
      future: [],
    }));
    return true;
  },

  beginGesture: () => {
    const { project } = get();
    if (project) set({ gestureBase: project.timeline });
  },

  gesture: (change) => {
    const { project, gestureBase } = get();
    if (!project || !gestureBase) return;
    const changed = change(gestureBase);
    if (!changed || changed === project.timeline) return;
    const next = syncSubtitles(project, changed);
    set((state) => ({ project: { ...project, timeline: next }, saveState: "dirty", revision: state.revision + 1 }));
  },

  endGesture: (label) => {
    const { project, gestureBase } = get();
    if (!project || !gestureBase) return;
    const after = project.timeline;
    set((state) =>
      after === gestureBase
        ? { gestureBase: null }
        : {
            gestureBase: null,
            past: [...state.past.slice(-(HISTORY_DEPTH - 1)), { label, before: gestureBase, after }],
            future: [],
          },
    );
  },

  undo: () => {
    const { project, past, gestureBase } = get();
    const entry = past[past.length - 1];
    if (!project || !entry || gestureBase) return;
    set((state) => ({
      project: { ...project, timeline: entry.before },
      saveState: "dirty",
      revision: state.revision + 1,
      past: state.past.slice(0, -1),
      future: [...state.future, entry],
    }));
  },

  redo: () => {
    const { project, future, gestureBase } = get();
    const entry = future[future.length - 1];
    if (!project || !entry || gestureBase) return;
    set((state) => ({
      project: { ...project, timeline: entry.after },
      saveState: "dirty",
      revision: state.revision + 1,
      past: [...state.past, entry],
      future: state.future.slice(0, -1),
    }));
  },

  save: async (snapshot = null) => {
    // One save at a time; a snapshot asked for meanwhile waits for it instead of being lost.
    while (inflight) await inflight;
    const { directory, project, revision, saveState } = get();
    if (!directory || !project) return;
    if (saveState === "saved" && !snapshot) return;
    set({ saveState: "saving" });
    const run = (async () => {
      try {
        const { updated_at } = await requireClient().saveProject(directory, project, snapshot);
        set((state) => ({
          // Edits made while saving keep the project dirty.
          saveState: state.revision === revision ? "saved" : "dirty",
          saveError: null,
          project: state.project ? { ...state.project, updated_at } : state.project,
          ...(snapshot ? { snapshotAt: Date.now() } : {}),
        }));
      } catch (error) {
        set({ saveState: "error", saveError: error instanceof Error ? error.message : String(error) });
      }
    })();
    inflight = run;
    try {
      await run;
    } finally {
      inflight = null;
    }
  },

  close: () => set({ directory: null, project: null, saveState: "saved", revision: 0, past: [], future: [], gestureBase: null }),
}));

let inflight: Promise<void> | null = null;

/**
 * A version snapshot before a mass AI operation (ADR 0017), so its result can be rolled back
 * from the history. `reason` names the operation: versions.reason.<reason> in i18n.
 */
export const snapshotBefore = (reason: string): Promise<void> =>
  useProject.getState().save({ kind: "ai", reason });
