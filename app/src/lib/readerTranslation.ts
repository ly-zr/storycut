import { create } from "zustand";
import type { Language, Project } from "../engine/types";
import { submitProjectJob, waitForJob } from "./jobs";
import { useProject } from "../state/projectStore";

/**
 * "Show translation" (ADR 0091): texts written in the video's language (story, script,
 * storyboard, search queries) translated into the interface language for the author to read.
 * One script.translate job of kind "gist" translates every text of a section not translated
 * yet; the answers stay in project.reader_translations, so they are not asked for again.
 */

/** A short stable hash of a text (FNV-1a, 32 bit, base 36) plus its length. */
export function textKey(text: string): string {
  let h = 0x811c9dc5;
  const s = text.trim();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}${s.length.toString(36)}`;
}

export const readerTranslation = (project: Project, text: string, language: string): string | undefined =>
  project.reader_translations?.[textKey(text)]?.[language];

/** The project with translations of texts added. */
export function withReaderTranslations(project: Project, language: string, pairs: [string, string][]): Project {
  const table = { ...(project.reader_translations ?? {}) };
  for (const [source, target] of pairs) {
    if (!source.trim() || !target.trim()) continue;
    const key = textKey(source);
    table[key] = { ...(table[key] ?? {}), [language]: target };
  }
  return { ...project, reader_translations: table };
}

/** Interface languages the reader can ask for; texts already in that language need no button. */
export const readerLanguage = (uiLanguage: string): Language => (uiLanguage.startsWith("ru") ? "ru" : "en");

/** Items of one job: at most this many texts and characters. */
const BATCH_ITEMS = 60;
const BATCH_CHARS = 12_000;

export function batches(texts: string[]): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    const size = Math.min(text.length, 3900);
    if (current.length && (current.length >= BATCH_ITEMS || chars + size > BATCH_CHARS)) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(text.slice(0, 3900));
    chars += size;
  }
  if (current.length) out.push(current);
  return out;
}

interface ReaderState {
  /** Sections whose translation is shown. */
  shown: Record<string, boolean>;
  /** Sections being translated now. */
  busy: Record<string, boolean>;
  errors: Record<string, string>;
}

export const useReader = create<ReaderState>(() => ({ shown: {}, busy: {}, errors: {} }));

/**
 * Shows (translating what is missing) or hides the translation of a section's texts.
 * `sourceLanguage` is the texts' language: the video's, or English for search queries.
 */
export async function toggleReader(section: string, texts: string[], sourceLanguage: Language, target: Language): Promise<void> {
  const state = useReader.getState();
  if (state.shown[section]) {
    useReader.setState({ shown: { ...state.shown, [section]: false } });
    return;
  }
  useReader.setState({ shown: { ...state.shown, [section]: true } });
  await translateMissing(section, texts, sourceLanguage, target);
}

/** Translates the texts of a section that have no translation yet (also after the text changed). */
export async function translateMissing(section: string, texts: string[], sourceLanguage: Language, target: Language): Promise<void> {
  const project = useProject.getState().project;
  if (!project || sourceLanguage === target || useReader.getState().busy[section]) return;
  const missing = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].filter((t) => !readerTranslation(project, t, target));
  if (!missing.length) return;
  const set = (patch: Partial<Pick<ReaderState, "busy" | "errors">>) => {
    const s = useReader.getState();
    useReader.setState({ busy: { ...s.busy, ...patch.busy }, errors: { ...s.errors, ...patch.errors } });
  };
  set({ busy: { [section]: true }, errors: { [section]: "" } });
  try {
    for (const batch of batches(missing)) {
      const job = await submitProjectJob("script.translate", {
        source_language: sourceLanguage,
        language: target,
        kind: "gist",
        context: project.title,
        items: batch.map((text, i) => ({ id: `g${i}`, parts: [text] })),
      });
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const items = ((done.result ?? {}) as { items?: { id: string; parts: string[] }[] }).items ?? [];
      const pairs: [string, string][] = [];
      for (const item of items) {
        const index = Number(item.id.slice(1));
        const source = batch[index];
        if (source !== undefined) pairs.push([source, item.parts.join(" ").trim()]);
      }
      useProject.getState().update((p) => withReaderTranslations(p, target, pairs));
    }
  } catch (e) {
    set({ errors: { [section]: e instanceof Error ? e.message : String(e) } });
  } finally {
    set({ busy: { [section]: false } });
  }
}
