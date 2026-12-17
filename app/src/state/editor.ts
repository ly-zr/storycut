// Editor state that is not part of the project: selected clips, the clipboard, shuttle speed,
// the clip being replaced.

import { create } from "zustand";
import type { ClipboardItem } from "../lib/edit";

interface EditorState {
  selected: ReadonlySet<string>;
  clipboard: ClipboardItem[];
  /** J/L shuttle: timeline seconds per second, negative backwards; 0 = off. */
  shuttle: number;
  /** Replaces the selection, or with `mode` adds to it or toggles the clips in it. */
  select: (ids: Iterable<string>, mode?: "set" | "add" | "toggle") => void;
  setClipboard: (items: ClipboardItem[]) => void;
  setShuttle: (speed: number) => void;
  /** The clip whose picture the "Replace" dialog is choosing (ADR 0015). */
  replacing: string | null;
  /** The dialog's tab to open first ("generate", "manual", "search"…); null = its own choice. */
  replaceTab: string | null;
  setReplacing: (clipId: string | null, tab?: string) => void;
  /** The voice clip whose "Re-voice the fragment" panel was opened from its menu (ADR 0100). */
  revoicing: string | null;
  setRevoicing: (clipId: string | null) => void;
  /** The "Subtitles" dialog (ADR 0016). */
  subtitlesOpen: boolean;
  setSubtitlesOpen: (open: boolean) => void;
  /** The "Project licenses" dialog (ADR 0068). */
  licensesOpen: boolean;
  setLicensesOpen: (open: boolean) => void;
  /** A click on the preview sets the focus point of the selected picture (roadmap 2026-12-16). */
  pickingFocus: boolean;
  setPickingFocus: (on: boolean) => void;
  /** The start and end windows of the selected picture's motion shown on the preview. */
  editingFrames: boolean;
  setEditingFrames: (on: boolean) => void;
  /** An area of the selected picture is outlined on the preview (ADR 0115). */
  editingArea: boolean;
  setEditingArea: (on: boolean) => void;
}

export const useEditor = create<EditorState>((set) => ({
  selected: new Set(),
  pickingFocus: false,
  setPickingFocus: (on) => set(on ? { pickingFocus: true, editingFrames: false, editingArea: false } : { pickingFocus: false }),
  editingFrames: false,
  setEditingFrames: (on) => set(on ? { editingFrames: true, pickingFocus: false, editingArea: false } : { editingFrames: false }),
  editingArea: false,
  setEditingArea: (on) => set(on ? { editingArea: true, pickingFocus: false, editingFrames: false } : { editingArea: false }),
  clipboard: [],
  shuttle: 0,
  select: (ids, mode = "set") =>
    set((state) => {
      if (mode === "set") return { selected: new Set(ids) };
      const next = new Set(state.selected);
      for (const id of ids) {
        if (mode === "toggle" && next.has(id)) next.delete(id);
        else next.add(id);
      }
      return { selected: next };
    }),
  setClipboard: (clipboard) => set({ clipboard }),
  setShuttle: (shuttle) => set({ shuttle }),
  replacing: null,
  replaceTab: null,
  setReplacing: (replacing, tab) => set({ replacing, replaceTab: tab ?? null }),
  revoicing: null,
  setRevoicing: (revoicing) => set({ revoicing }),
  subtitlesOpen: false,
  setSubtitlesOpen: (subtitlesOpen) => set({ subtitlesOpen }),
  licensesOpen: false,
  setLicensesOpen: (licensesOpen) => set({ licensesOpen }),
}));
