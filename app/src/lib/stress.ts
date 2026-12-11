// Automatic stress for Russian (ADR 0041): which words of the script the engine still has to
// look up (pronunciation.stress), keeping its answer in the project, and the homographs the user
// may want to settle. Applying the marks to the voiced text is in pronunciation.ts.

import type { AutoStress, Paragraph, Project } from "../engine/types";
import { entryOf, type Dictionary } from "./pronunciation";
import { scriptOf } from "./wizard";

/** Only Russian has automatic stress: other languages are read well without marks. */
export const STRESS_LANGUAGE = "ru";

const WORD = /[\p{L}\p{M}'’-]+/gu;
const RUSSIAN = /^[а-яё-]{1,64}$/;

/** Lowercase Russian words of a text, without stress marks. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.replace(/\[\[[^\]]*\]\]/g, " ").matchAll(WORD)) {
    const w = m[0].toLocaleLowerCase().replace(/́/g, "").replace(/^-+|-+$/g, "");
    if (RUSSIAN.test(w) && /[а-яё]/.test(w)) out.push(w);
  }
  return out;
}

const paragraphsOf = (project: Project): Paragraph[] => scriptOf(project).chapters.flatMap((c) => c.paragraphs);

/** Every word of the script, once. */
export const scriptWords = (project: Project): Set<string> => new Set(paragraphsOf(project).flatMap((p) => wordsOf(p.text)));

export const stressOf = (project: Project): AutoStress | undefined =>
  project.language === STRESS_LANGUAGE ? project.stress?.[STRESS_LANGUAGE] : undefined;

const hasAudio = (project: Project) => paragraphsOf(project).some((p) => p.audio?.segments.some((s) => s.asset_id));

/**
 * Whether the voice reads with automatic stress. Until the user decides, it is on for a project
 * not voiced yet, and off for one already voiced: its audio would all become stale at once.
 */
export function autoStressOn(project: Project): boolean {
  if (project.language !== STRESS_LANGUAGE) return false;
  return stressOf(project)?.auto ?? !hasAudio(project);
}

/** The stressed forms the voice reads with, when automatic stress is on. */
export const autoStressWords = (project: Project): Dictionary | undefined =>
  autoStressOn(project) ? stressOf(project)?.words : undefined;

/** Words of the script not looked up yet. */
export function uncheckedWords(project: Project): string[] {
  const known = stressOf(project);
  const missing = new Set(known?.missing ?? []);
  return [...scriptWords(project)].filter((w) => !known?.words[w] && !known?.homographs[w] && !missing.has(w));
}

const empty = (auto: boolean): AutoStress => ({ auto, words: {}, homographs: {}, missing: [] });

function withStress(project: Project, stress: AutoStress): Project {
  return { ...project, stress: { ...project.stress, [STRESS_LANGUAGE]: stress } };
}

/** Turns automatic stress on or off for the project. */
export const withAutoStress = (project: Project, auto: boolean): Project =>
  withStress(project, { ...(stressOf(project) ?? empty(auto)), auto });

/**
 * The project with a pronunciation.stress answer merged in. Only words still in the script are
 * kept, so the record stays as small as the script's vocabulary.
 */
export function withStressAnswer(project: Project, answer: Partial<AutoStress>): Project {
  const before = stressOf(project) ?? empty(autoStressOn(project));
  const words = scriptWords(project);
  const keep = <T>(table: Record<string, T>) => Object.fromEntries(Object.entries(table).filter(([w]) => words.has(w)));
  return withStress(project, {
    auto: before.auto,
    words: keep({ ...before.words, ...answer.words }),
    homographs: keep({ ...before.homographs, ...answer.homographs }),
    missing: [...new Set([...before.missing, ...(answer.missing ?? [])])].filter((w) => words.has(w)),
    ...(answer.source ?? before.source ? { source: answer.source ?? before.source } : {}),
  });
}

/** The stress variants of a word when it is a homograph. */
export const homographOf = (project: Project, word: string): string[] | undefined =>
  stressOf(project)?.homographs[word.toLocaleLowerCase()];

export interface OpenHomograph {
  word: string;
  variants: string[];
  /** Paragraphs where it is read as the voice decides. */
  paragraphs: number;
}

/**
 * Homographs of the script no dictionary settles, most frequent first. A paragraph's own entry
 * settles the word in that paragraph only.
 */
export function openHomographs(project: Project, dictionary: Dictionary | undefined): OpenHomograph[] {
  const homographs = stressOf(project)?.homographs ?? {};
  const counts = new Map<string, number>();
  for (const paragraph of paragraphsOf(project)) {
    for (const word of new Set(wordsOf(paragraph.text))) {
      if (!homographs[word] || entryOf(dictionary, word) || entryOf(paragraph.pronunciation, word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([word, paragraphs]) => ({ word, variants: homographs[word]!, paragraphs }));
}
