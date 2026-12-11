// Automatic stress marks for Russian from the RUAccent dictionaries (ADR 0041): the web twin
// of engine/storycut_engine/pipeline/stress.py. Both answer pronunciation.stress the same way;
// engine/tests/fixtures/stress_parity.json keeps them identical.
//
// The dictionaries (MIT, a pinned revision) are fetched once into the "cache" collection. The
// big one (3.2 million word forms, 175 MB of JSON) is never parsed whole: it is decompressed as
// a stream and only the lines of the words asked for are kept.

import { CancelledError, type JobContext, type JobHandler } from "../jobQueue";
import type { KeyValueStore } from "../storage";

type Fetch = typeof fetch;

export const REVISION = "b78ae5ea1e62beaf138bed1865cd8c3b0b5ca855";
export const SOURCE = `ruaccent@${REVISION.slice(0, 7)}`;
export const BASE_URL = `https://huggingface.co/ruaccent/accentuator/resolve/${REVISION}/dictionary/`;
export const ACCENTS = "accents.json.gz";
const SMALL_FILES = ["accents_nn.json.gz", "omographs.json.gz", "yo_words.json.gz", "yo_homographs.json.gz"] as const;
export const FILES = [ACCENTS, ...SMALL_FILES] as const;
const ACUTE = "́";
const VOWELS = "аеёиоуыэюя";
const MAX_WORDS = 100_000;
const WORD_RE = /^[а-яё-]{1,64}$/;

export interface SmallDictionaries {
  accents_nn: Record<string, string>;
  omographs: Record<string, string[]>;
  yo_words: Record<string, string>;
  yo_homographs: Record<string, string>;
}

export interface StressAnswer {
  words: Record<string, string>;
  homographs: Record<string, string[]>;
  missing: string[];
  source: string;
}

const emptySmall = (): SmallDictionaries => ({ accents_nn: {}, omographs: {}, yo_words: {}, yo_homographs: {} });
const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/**
 * RUAccent marks stress with "+" before the vowel; the project uses U+0301 after it. No mark
 * where it says nothing: after "ё" (always stressed) and in a word of one vowel.
 */
export function plusToAcute(text: string): string {
  return text
    .replace(/\+(.)/gu, (_, ch: string) => ch + ACUTE)
    .split("-")
    .map((word) => {
      const w = word.split(`ё${ACUTE}`).join("ё");
      return [...w.toLowerCase()].filter((ch) => VOWELS.includes(ch)).length < 2 ? w.split(ACUTE).join("") : w;
    })
    .join("-");
}

/** Lowercase Russian words, each once, in the order given; anything else is dropped. */
export function cleanWords(words: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const word of words) {
    const w = word.trim().toLowerCase().split(ACUTE).join("");
    if (WORD_RE.test(w) && /[а-яё]/.test(w)) seen.add(w);
  }
  return [...seen];
}

const partsOf = (word: string): string[] => (word.includes("-") ? word.split("-").filter(Boolean) : []);

/** Keys of the big accents file the words may need: themselves, their ё forms, their parts. */
export function neededKeys(words: Iterable<string>, small: SmallDictionaries): Set<string> {
  const keys = new Set<string>();
  for (const word of words) {
    for (const w of [word, ...partsOf(word)]) {
      keys.add(w);
      for (const table of [small.yo_words, small.yo_homographs]) {
        const yo = own(table, w);
        if (yo !== undefined) keys.add(yo);
      }
    }
  }
  return keys;
}

const dedupe = (variants: Iterable<string>): string[] => [...new Set(variants)];

function one(word: string, small: SmallDictionaries, accents: Record<string, string>): string | string[] | null {
  const stressed = (base: string): string | null => {
    const found = own(accents, base) || own(small.accents_nn, base);
    return found ? plusToAcute(found) : null;
  };
  const yo = own(small.yo_homographs, word);
  if (yo !== undefined) {
    const variants = dedupe([stressed(word) ?? word, stressed(yo) ?? yo]);
    return variants.length > 1 ? variants : variants[0]!;
  }
  const omograph = own(small.omographs, word);
  if (omograph !== undefined) {
    const variants = dedupe(omograph.map(plusToAcute));
    if (variants.length > 1) return variants;
    if (variants.length) return variants[0]!;
  }
  const base = own(small.yo_words, word) ?? word;
  return stressed(base) ?? (base !== word ? base : null);
}

/** The answer of pronunciation.stress for words already cleaned by `cleanWords`. */
export function resolve(words: Iterable<string>, small: SmallDictionaries, accents: Record<string, string>): StressAnswer {
  const answer: StressAnswer = { words: {}, homographs: {}, missing: [], source: SOURCE };
  for (const word of words) {
    let found = one(word, small, accents);
    if (found === null && partsOf(word).length) {
      // A hyphenated word not in the dictionary: its parts, homographs left as written.
      const parts = word.split("-");
      const pieces = parts.map((p) => one(p, small, accents));
      if (pieces.some((p) => typeof p === "string")) {
        found = pieces.map((p, i) => (typeof p === "string" ? p : parts[i]!)).join("-");
      }
    }
    if (Array.isArray(found)) answer.homographs[word] = found;
    else if (typeof found === "string") answer.words[word] = found;
    else answer.missing.push(word);
  }
  return answer;
}

// -- reading the dictionaries -------------------------------------------------------------------

/** Entries of the big accents file (one `"key": "value",` per line) whose key is needed. */
export function scanLine(raw: string, needed: Set<string>, found: Record<string, string>): void {
  const line = raw.trim().replace(/,$/, "");
  if (!line.startsWith('"')) return;
  const cut = line.indexOf('": "');
  if (cut < 0) return;
  const key = line.slice(1, cut);
  if (!needed.has(key)) return;
  const value: unknown = JSON.parse(line.slice(cut + 3));
  if (typeof value === "string") found[key] = value;
}

const textOf = (blob: Blob): ReadableStream<string> =>
  blob.stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());

export async function scanAccents(blob: Blob, needed: Set<string>, signal?: AbortSignal): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const reader = textOf(blob).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (signal?.aborted) {
      await reader.cancel();
      throw new CancelledError();
    }
    if (done) break;
    const lines = (rest + value).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) scanLine(line, needed, found);
  }
  scanLine(rest, needed, found);
  return found;
}

async function readJson<T>(blob: Blob): Promise<T> {
  let text = "";
  const reader = textOf(blob).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
  }
  return JSON.parse(text) as T;
}

export async function loadSmall(files: Record<string, Blob>): Promise<SmallDictionaries> {
  return {
    accents_nn: await readJson(files["accents_nn.json.gz"]!),
    omographs: await readJson(files["omographs.json.gz"]!),
    yo_words: await readJson(files["yo_words.json.gz"]!),
    yo_homographs: await readJson(files["yo_homographs.json.gz"]!),
  };
}

const cacheKey = (name: string) => `stress:${REVISION.slice(0, 12)}/${name}`;

/** The dictionary files, fetched into the "cache" collection the first time. */
async function dictionaries(store: KeyValueStore, fetchFn: Fetch, ctx: JobContext): Promise<Record<string, Blob>> {
  const files: Record<string, Blob> = {};
  let index = 0;
  for (const name of FILES) {
    const cached = await store.get<Blob>("cache", cacheKey(name)).catch(() => undefined);
    if (cached) {
      files[name] = cached;
      continue;
    }
    ctx.progress(0.05 + (0.6 * index) / FILES.length, `RUAccent: ${name}`);
    const response = await fetchFn(BASE_URL + name, { signal: ctx.signal });
    if (!response.ok) throw new Error(`RUAccent dictionary ${name}: HTTP ${response.status}`);
    const blob = await response.blob();
    await store.put("cache", cacheKey(name), blob);
    files[name] = blob;
    index += 1;
  }
  return files;
}

export function stressHandlers(store: KeyValueStore, fetchFn: Fetch): Record<string, JobHandler> {
  const stress: JobHandler = async (ctx) => {
    if (ctx.params.language !== "ru") throw new Error("automatic stress is for Russian only");
    const raw = ctx.params.words;
    if (!Array.isArray(raw) || raw.length > MAX_WORDS) throw new Error("words: a list of at most 100000 words");
    const words = cleanWords(raw.filter((w): w is string => typeof w === "string"));
    if (!words.length) return { ...resolve([], emptySmall(), {}) };
    ctx.progress(0.02, "RUAccent");
    const files = await dictionaries(store, fetchFn, ctx);
    ctx.progress(0.7, `${words.length} word(s)`);
    const small = await loadSmall(files);
    const accents = await scanAccents(files[ACCENTS]!, neededKeys(words, small), ctx.signal);
    const answer = resolve(words, small, accents);
    ctx.progress(1, `${Object.keys(answer.words).length} word(s)`);
    return { ...answer };
  };
  return { "pronunciation.stress": stress };
}
