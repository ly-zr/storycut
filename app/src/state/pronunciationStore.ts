// The user's pronunciation dictionary for all projects (ADR 0040): kept in this app's storage,
// not in a project, and applied under each project's own dictionary.

import { create } from "zustand";
import type { Language } from "../engine/types";
import { loadGlobalDictionaries, saveGlobalDictionaries, withEntry, type Dictionary } from "../lib/pronunciation";

interface PronunciationState {
  dictionaries: Partial<Record<Language, Dictionary>>;
  setEntry: (language: Language, from: string, to: string | null) => void;
}

export const usePronunciation = create<PronunciationState>((set, get) => ({
  dictionaries: loadGlobalDictionaries(),
  setEntry: (language, from, to) => {
    const dictionaries = { ...get().dictionaries, [language]: withEntry(get().dictionaries[language] ?? {}, from, to) };
    saveGlobalDictionaries(dictionaries);
    set({ dictionaries });
  },
}));
