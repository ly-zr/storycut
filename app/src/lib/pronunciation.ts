// Pronunciation dictionaries and stress marks (docs/audio.md, ADR 0040).
// A dictionary maps a written word or phrase to how it is read. Three levels apply, the
// narrower one winning: the user's dictionary for all projects, the project's, the paragraph's.
// Stress is the combining acute accent U+0301 after the stressed vowel ("за\u0301мок"); "+" before the
// vowel ("з+амок") is accepted when typing and stored as the accent.

import type { Language, Paragraph, Project } from "../engine/types";

export const ACUTE = "\u0301";
export type Dictionary = Record<string, string>;

const VOWELS = "аеёиоуыэюяaeiouyáéíóúäöü";
const isVowel = (ch: string) => VOWELS.includes(ch.toLowerCase());

/** "з+амок" → "за\u0301мок"; a doubled accent is kept once. */
export function normalizeStress(text: string): string {
  return text
    .replace(/(?<![\p{N}+])\+(\p{L})/gu, (m, ch: string) => (isVowel(ch) ? ch + ACUTE : m))
    .replace(new RegExp(`${ACUTE}+`, "g"), ACUTE);
}

/** The text without stress marks. */
export const stripStress = (text: string): string => text.split(ACUTE).join("");

/** Index (in letters of the plain word) of the stressed vowel, or -1. */
export function stressIndex(word: string): number {
  let letter = -1;
  for (const ch of normalizeStress(word)) {
    if (ch === ACUTE) return letter;
    letter += 1;
  }
  return -1;
}

/** The plain word with the stress on its letter `index` (a vowel), or without stress for -1. */
export function withStress(word: string, index: number): string {
  const plain = [...stripStress(normalizeStress(word))];
  return plain.map((ch, i) => (i === index && isVowel(ch) ? ch + ACUTE : ch)).join("");
}

/** Letters of a word with flags for vowels: the UI offers stress on vowels only. */
export const letters = (word: string): { ch: string; vowel: boolean }[] =>
  [...stripStress(normalizeStress(word))].map((ch) => ({ ch, vowel: isVowel(ch) }));

/** A word of one vowel needs no stress mark. */
export const canStress = (word: string): boolean => letters(word).filter((l) => l.vowel).length > 1;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const capitalized = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

// Placeholders are private-use characters: neither letters nor digits, so no key matches them.
const EDGE = "\uE000";
const mark = (n: number) => EDGE + [...String(n)].map((d) => String.fromCharCode(0xe010 + Number(d))).join("") + EDGE;
const unmark = (s: string) => Number([...s].map((c) => c.charCodeAt(0) - 0xe010).join(""));

/**
 * Replaces whole words and phrases by their pronunciation ("Людовик XIV" → "…Четырнадцатый"),
 * longest first. A key written in lowercase also matches a capitalized word ("замок" at the
 * start of a sentence), and the replacement keeps the capital.
 */
export function applyPronunciation(text: string, dictionary: Dictionary | undefined, stress?: Dictionary): string {
  const entries = Object.entries(dictionary ?? {})
    .map(([from, to]) => [from.trim(), normalizeStress(to.trim())] as const)
    .filter(([from, to]) => from && to)
    .sort((a, b) => b[0].length - a[0].length);
  // Placeholders keep a replacement from being matched again by a shorter key.
  const done: string[] = [];
  let result = text;
  for (const [from, to] of entries) {
    const lower = from === from.toLocaleLowerCase();
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(from)}(?![\\p{L}\\p{N}\\p{M}])`, lower ? "giu" : "gu");
    result = result.replace(pattern, (found) => {
      const capital = lower && found.charAt(0) !== found.charAt(0).toLocaleLowerCase();
      done.push(capital ? capitalized(to) : to);
      return mark(done.length - 1);
    });
  }
  // Automatic stress goes only to words no dictionary replaced (they are placeholders now).
  if (stress) result = applyAutoStress(result, stress);
  return result.replace(/([-]+)/g, (_, i: string) => done[unmark(i)] ?? "");
}

/**
 * A written word with a dictionary form put on it, its case kept: "Черный" + "чёрный" →
 * "Чёрный", "Замок" + "за́мок" → "За́мок". Null when the form is of another word.
 */
export function stressedWord(word: string, form: string): string | null {
  const chars = [...word];
  const plain = [...stripStress(form)];
  if (chars.length !== plain.length) return null;
  const out: string[] = [];
  for (const [i, ch] of chars.entries()) {
    const want = plain[i]!;
    const lower = ch.toLocaleLowerCase();
    if (lower === want) out.push(ch);
    else if (lower === "е" && want === "ё") out.push(ch === lower ? "ё" : "Ё");
    else return null;
  }
  // Every mark of the form: a compound word has one on each part.
  let letter = -1;
  for (const ch of normalizeStress(form)) {
    if (ch === ACUTE) out[letter] += ACUTE;
    else letter += 1;
  }
  return out.join("");
}

/** Puts the stressed forms of `stress` (lowercase word → form) on the words of a text. */
export function applyAutoStress(text: string, stress: Dictionary): string {
  return text.replace(/[\p{L}\p{M}'’-]+/gu, (word) => {
    if (word.includes(ACUTE)) return word;
    const form = Object.prototype.hasOwnProperty.call(stress, word.toLocaleLowerCase()) ? stress[word.toLocaleLowerCase()] : undefined;
    return (form && stressedWord(word, form)) || word;
  });
}

/** Dictionaries in the order they apply: all projects, the project, the paragraph. */
export function mergedDictionary(...levels: (Dictionary | undefined)[]): Dictionary {
  const merged: Dictionary = {};
  for (const level of levels) {
    for (const [from, to] of Object.entries(level ?? {})) {
      // A narrower level may redefine a key written in another case.
      for (const key of Object.keys(merged)) if (key.toLocaleLowerCase() === from.toLocaleLowerCase()) delete merged[key];
      merged[from] = to;
    }
  }
  return merged;
}

export const projectDictionary = (project: Project): Dictionary => project.pronunciation[project.language] ?? {};

export function withProjectEntry(project: Project, from: string, to: string | null): Project {
  const dictionary = withEntry(projectDictionary(project), from, to);
  return { ...project, pronunciation: { ...project.pronunciation, [project.language]: dictionary } };
}

export function withParagraphEntry(paragraph: Paragraph, from: string, to: string | null): Paragraph {
  const dictionary = withEntry(paragraph.pronunciation ?? {}, from, to);
  const next: Paragraph = { ...paragraph, pronunciation: dictionary };
  if (!Object.keys(dictionary).length) delete next.pronunciation;
  return next;
}

/** A dictionary with `from` set to `to` (or removed for null / an empty value). */
export function withEntry(dictionary: Dictionary, from: string, to: string | null): Dictionary {
  const key = from.trim();
  const next = { ...dictionary };
  for (const k of Object.keys(next)) if (k.toLocaleLowerCase() === key.toLocaleLowerCase()) delete next[k];
  const value = to === null ? "" : normalizeStress(to.trim());
  if (key && value && value.toLocaleLowerCase() !== key.toLocaleLowerCase()) next[key] = value;
  return next;
}

/** The entry of a dictionary for a word, whatever its case. */
export function entryOf(dictionary: Dictionary | undefined, word: string): string | undefined {
  const key = word.toLocaleLowerCase();
  for (const [from, to] of Object.entries(dictionary ?? {})) if (from.toLocaleLowerCase() === key) return to;
  return undefined;
}

/** Words and the text between them, for showing a paragraph with clickable words. */
export function tokens(text: string): { text: string; word: boolean }[] {
  const out: { text: string; word: boolean }[] = [];
  for (const part of text.split(/([\p{L}\p{M}\p{N}'’-]+)/u)) {
    if (!part) continue;
    out.push({ text: part, word: /\p{L}/u.test(part) });
  }
  return out;
}

// -- the user's dictionary for all projects ---------------------------------------------------

const GLOBAL_KEY = "storycut.pronunciation.v1";

export function loadGlobalDictionaries(): Partial<Record<Language, Dictionary>> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(GLOBAL_KEY) ?? "{}");
    if (typeof raw !== "object" || raw === null) return {};
    const out: Partial<Record<Language, Dictionary>> = {};
    for (const [lang, dict] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof dict !== "object" || dict === null) continue;
      out[lang as Language] = Object.fromEntries(
        Object.entries(dict as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"),
      );
    }
    return out;
  } catch {
    return {};
  }
}

export function saveGlobalDictionaries(dictionaries: Partial<Record<Language, Dictionary>>): void {
  try {
    localStorage.setItem(GLOBAL_KEY, JSON.stringify(dictionaries));
  } catch {
    // Storage may be unavailable (private mode); the dictionary then lives until the app closes.
  }
}
