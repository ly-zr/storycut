import { create } from "zustand";
import type { Language, Project } from "../engine/types";
import { requireClient } from "./engineStore";

export type SaveState = "saved" | "dirty" | "saving" | "error";

interface ProjectState {
  directory: string | null;
  project: Project | null;
  saveState: SaveState;
  saveError: string | null;
  /** Incremented on every change; lets a save know whether edits happened meanwhile. */
  revision: number;

  createProject: (directory: string, title: string, language: Language) => Promise<void>;
  openProject: (path: string) => Promise<void>;
  /** Web version: opens a project from the text of a project.storycut.json file. */
  importProject: (text: string) => Promise<void>;
  setLoaded: (directory: string, project: Project) => void;
  update: (change: (project: Project) => Project) => void;
  save: (snapshot?: boolean) => Promise<void>;
  close: () => void;
}

export const useProject = create<ProjectState>((set, get) => ({
  directory: null,
  project: null,
  saveState: "saved",
  saveError: null,
  revision: 0,

  createProject: async (directory, title, language) => {
    const result = await requireClient().createProject(directory, title, language);
    get().setLoaded(result.directory, result.project);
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
    set({ directory, project, saveState: "saved", saveError: null, revision: 0 }),

  update: (change) => {
    const { project } = get();
    if (!project) return;
    set((state) => ({
      project: change(project),
      saveState: "dirty",
      revision: state.revision + 1,
    }));
  },

  save: async (snapshot = false) => {
    const { directory, project, revision, saveState } = get();
    if (!directory || !project) return;
    if (saveState === "saving") return;
    if (saveState === "saved" && !snapshot) return;
    set({ saveState: "saving" });
    try {
      const { updated_at } = await requireClient().saveProject(directory, project, snapshot);
      set((state) => ({
        // Edits made while saving keep the project dirty.
        saveState: state.revision === revision ? "saved" : "dirty",
        saveError: null,
        project: state.project ? { ...state.project, updated_at } : state.project,
      }));
    } catch (error) {
      set({ saveState: "error", saveError: error instanceof Error ? error.message : String(error) });
    }
  },

  close: () => set({ directory: null, project: null, saveState: "saved", revision: 0 }),
}));
