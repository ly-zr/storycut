// Language versions of the web engine (ADR 0063): script.translate translates one chapter of
// the source version, cut into parts where scenes change, or texts of motion graphics.
// Mirrors engine/storycut_engine/pipeline/translate.py: same params, prompt and result;
// engine/tests/fixtures/prompt_cases.json keeps the prompts identical.

import type { JobHandler } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { languageName, messages } from "./writing";

const MAX_ITEMS = 200;
const MAX_PARTS = 40;
const MAX_PART_CHARS = 4000;
const MAX_TERMS = 300;
const MAX_TERM_CHARS = 80;
const MAX_NEW_TERMS = 100;

export type TranslateKind = "chapter" | "texts" | "gist";

const WHAT: Record<TranslateKind, string> = {
  chapter: "one chapter of the voice-over script",
  texts: "on-screen texts of motion graphics",
  gist: "working texts of a video project (story, script, scene notes, search queries)",
};
const STYLE: Record<TranslateKind, string> = {
  chapter:
    "The narrator reads this chapter aloud. Keep the meaning, the facts, the tone and " +
    "the length: do not add, drop or explain anything. It must sound natural, not translated.",
  texts:
    "These are short on-screen texts: dates, captions, labels, list items. Keep them as " +
    "short as the original; line breaks stay line breaks.",
  gist:
    "The author reads this only to understand the text in their own language. Translate " +
    "faithfully and plainly, keep names and numbers, add no comments.",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

/** A translated part: spaces cleaned, line breaks of on-screen texts kept. */
const part = (v: unknown): string =>
  str(v || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(clean)
    .filter(Boolean)
    .join("\n");

export interface Term {
  source: string;
  target: string;
}

export interface TranslateItem {
  id: string;
  parts: string[];
}

interface TranslateParams {
  source_language: string;
  language: string;
  kind: TranslateKind;
  context: string;
  title: string;
  glossary: Term[];
  items: TranslateItem[];
}

function toParams(p: Obj): TranslateParams {
  const source = str(p.source_language);
  const language = str(p.language);
  languageName(source);
  languageName(language);
  if (source === language) throw new Error("source and target languages are the same");
  const kind = p.kind === undefined ? "chapter" : p.kind;
  if (kind !== "chapter" && kind !== "texts" && kind !== "gist") throw new Error("kind: chapter, texts or gist");
  const glossary = Array.isArray(p.glossary) ? p.glossary : [];
  if (glossary.length > MAX_TERMS) throw new Error(`glossary: at most ${MAX_TERMS} terms`);
  const items = Array.isArray(p.items) ? p.items : [];
  if (items.length < 1 || items.length > MAX_ITEMS) throw new Error(`items: 1–${MAX_ITEMS} expected`);
  return {
    source_language: source,
    language,
    kind,
    context: str(p.context),
    title: str(p.title),
    glossary: glossary.map((t) => {
      const term = isObj(t) ? t : {};
      const s = str(term.source);
      const d = str(term.target);
      if (!s || !d || s.length > MAX_TERM_CHARS || d.length > MAX_TERM_CHARS) throw new Error("glossary: bad term");
      return { source: s, target: d };
    }),
    items: items.map((v) => {
      const item = isObj(v) ? v : {};
      const id = str(item.id);
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) throw new Error("item id: invalid");
      const parts = Array.isArray(item.parts) ? item.parts.map(str) : [];
      if (parts.length < 1 || parts.length > MAX_PARTS) throw new Error(`item parts: 1–${MAX_PARTS} expected`);
      if (parts.some((x) => x.length > MAX_PART_CHARS)) throw new Error(`a part is longer than ${MAX_PART_CHARS} characters`);
      if (!parts.some((x) => x.trim())) throw new Error("an item has no text");
      return { id, parts };
    }),
  };
}

export const glossaryText = (terms: Term[]): string =>
  terms.length ? terms.map((t) => `  - ${clean(t.source)} → ${clean(t.target)}`).join("\n") : "  (none yet)";

export function translatePrompt(params: Obj): string {
  const p = toParams(params);
  const title = p.kind === "chapter" ? clean(p.title) : "";
  const items = p.items.map((i) => ({ id: i.id, parts: i.parts.map(part) }));
  return render("translate", {
    what: WHAT[p.kind],
    source_name: languageName(p.source_language),
    language_name: languageName(p.language),
    context: clean(p.context) || "(untitled)",
    style: STYLE[p.kind],
    glossary: glossaryText(p.glossary),
    title: title ? `\nChapter title: "${title}"\n` : "",
    title_hint: title ? "the translated chapter title" : "",
    items: JSON.stringify(items, null, 1),
  });
}

/** New terms of the answer: both sides given and short, each source once. */
export function cleanTerms(raw: unknown[]): Term[] {
  const out = new Map<string, Term>();
  for (const item of raw) {
    if (!isObj(item)) continue;
    const source = clean(item.source);
    const target = clean(item.target);
    if (!source || !target || source.length > MAX_TERM_CHARS || target.length > MAX_TERM_CHARS) continue;
    if (!out.has(source.toLowerCase())) out.set(source.toLowerCase(), { source, target });
    if (out.size >= MAX_NEW_TERMS) break;
  }
  return [...out.values()];
}

interface Answer {
  title: string;
  items: Map<string, string[]>;
  terms: unknown[];
}

/** The answer must translate every item (and the title, when there is one). */
export function answerValidator(ids: string[], titled: boolean): (value: unknown) => Answer {
  return (value) => {
    if (!isObj(value)) throw new Error("an object with items expected");
    const items = new Map<string, string[]>();
    for (const raw of Array.isArray(value.items) ? value.items : []) {
      if (!isObj(raw)) continue;
      const list = typeof raw.parts === "string" ? [raw.parts] : Array.isArray(raw.parts) ? raw.parts : [];
      const parts = list.filter((v) => !isObj(v) && !Array.isArray(v)).map(part);
      const id = clean(raw.id);
      // Like a pydantic list: a later item with the same id replaces the earlier one.
      if (parts.some(Boolean) || !items.has(id)) items.set(id, parts);
    }
    const missing = [...new Set(ids)].filter((id) => !items.get(id)?.some(Boolean));
    if (missing.length) throw new Error(`items not translated: ${missing.slice(0, 10).join(", ")}`);
    const title = clean(value.title);
    if (titled && !title) throw new Error("the title is not translated");
    return { title, items, terms: Array.isArray(value.terms) ? value.terms : [] };
  };
}

export function translateHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "script.translate": async (ctx) => {
      const params = toParams(ctx.params);
      const chars = params.items.reduce((sum, i) => sum + i.parts.reduce((s, p) => s + p.length, 0), 0);
      ctx.progress(0.05, `translating ${params.items.length} item(s)`);
      const titled = params.kind === "chapter" && !!clean(params.title);
      const prompt = translatePrompt(ctx.params);
      const [answer, provider] = await generateStructured(
        chain,
        messages(params.language, prompt),
        answerValidator(
          params.items.map((i) => i.id),
          titled,
        ),
        { temperature: 0.3, maxTokens: Math.max(4096, chars + 1024), signal: ctx.signal },
      );
      return {
        kind: params.kind,
        title: titled ? answer.title : "",
        items: params.items.map((i) => ({ id: i.id, parts: answer.items.get(i.id)! })),
        terms: cleanTerms(answer.terms),
        provider,
      };
    },
  };
}
