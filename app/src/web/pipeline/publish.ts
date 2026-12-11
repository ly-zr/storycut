// YouTube package of the web engine (ADR 0065): publish.youtube writes titles, the description,
// tags and thumbnail texts from the chapters. Mirrors engine/storycut_engine/pipeline/publish.py:
// same params, prompt and result; engine/tests/fixtures/prompt_cases.json keeps the prompts identical.

import type { JobHandler } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { languageName, messages, toTopic, topicBlock } from "./writing";

const MAX_CHAPTERS = 60;
export const MAX_CHAPTER_TEXT = 1500;
const TITLE_COUNT = 5;
const TAG_COUNT = 15;
const THUMBNAIL_COUNT = 3;
const DESCRIPTION_CHARS = 1000;
const MAX_TITLE = 100;
const MAX_TAG = 60;
const MAX_THUMBNAIL_TEXT = 60;
const MAX_DESCRIPTION = 3000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");
/** YouTube refuses "<" and ">" in titles, descriptions and tags. */
const plain = (text: string): string => text.replace(/[<>]/g, "");

/** Paragraphs kept, spaces inside them cleaned, cut to the hard limit. */
export const cleanDescription = (v: unknown): string =>
  plain(str(v || "").replace(/\r\n/g, "\n"))
    .split(/\n\s*\n/)
    .map(clean)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, MAX_DESCRIPTION)
    .trim();

function unique(values: string[], limit: number): string[] {
  const out = new Map<string, string>();
  for (const value of values) if (value && !out.has(value.toLowerCase())) out.set(value.toLowerCase(), value);
  return [...out.values()].slice(0, limit);
}

function texts(value: unknown, maxChars: number): string[] {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  return list
    .filter((v) => !isObj(v) && !Array.isArray(v))
    .map((v) => plain(clean(v)))
    .filter((t) => t && t.length <= maxChars);
}

interface YoutubeParams {
  language: string;
  topic: unknown;
  title: string;
  genre: string;
  duration_us: number;
  chapters: { title: string; text: string }[];
}

function toParams(p: Obj): YoutubeParams {
  const language = str(p.language);
  languageName(language);
  const chapters = Array.isArray(p.chapters) ? p.chapters : [];
  if (chapters.length < 1 || chapters.length > MAX_CHAPTERS) throw new Error(`chapters: 1–${MAX_CHAPTERS} expected`);
  const duration = p.duration_us === undefined ? 0 : Number(p.duration_us);
  if (!Number.isInteger(duration) || duration < 0) throw new Error("duration_us: a whole number ≥ 0 expected");
  return {
    language,
    topic: p.topic ?? { title: "(untitled)" },
    title: str(p.title),
    genre: str(p.genre ?? "documentary"),
    duration_us: duration,
    chapters: chapters.map((c) => ({ title: str(isObj(c) ? c.title : ""), text: str(isObj(c) ? c.text : "") })),
  };
}

export function durationText(durationUs: number): string {
  const minutes = Math.max(1, Math.floor((durationUs + 30_000_000) / 60_000_000));
  return `about ${minutes} minute${minutes !== 1 ? "s" : ""}`;
}

export function youtubePrompt(params: Obj): string {
  const p = toParams(params);
  return render("youtube", {
    language_name: languageName(p.language),
    topic: topicBlock(toTopic(p.topic)),
    title: clean(p.title) || "(untitled)",
    genre: p.genre.replace(/_/g, " "),
    duration: p.duration_us ? durationText(p.duration_us) : "unknown length",
    chapters: p.chapters.map((c, i) => `${i + 1}. ${clean(c.title) || "(untitled)"}: ${clean(c.text).slice(0, MAX_CHAPTER_TEXT)}`).join("\n"),
    title_count: TITLE_COUNT,
    description_chars: DESCRIPTION_CHARS,
    tag_count: TAG_COUNT,
    thumbnail_count: THUMBNAIL_COUNT,
  });
}

export interface YoutubeAnswer {
  titles: string[];
  description: string;
  tags: string[];
  thumbnail_texts: string[];
}

export function youtubeAnswer(value: unknown): YoutubeAnswer {
  const v = isObj(value) ? value : {};
  const answer = {
    titles: unique(texts(v.titles, MAX_TITLE), TITLE_COUNT),
    description: cleanDescription(v.description),
    tags: unique(
      texts(v.tags, MAX_TAG).map((t) => clean(t.replace(/^#+/, "").trim().replace(/,/g, " "))),
      TAG_COUNT * 2,
    ),
    thumbnail_texts: unique(texts(v.thumbnail_texts, MAX_THUMBNAIL_TEXT), THUMBNAIL_COUNT),
  };
  if (answer.titles.length < 3) throw new Error("at least 3 different titles are expected");
  if (!answer.description) throw new Error("the description is empty");
  if (!answer.tags.length) throw new Error("no tags");
  return answer;
}

export function publishHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "publish.youtube": async (ctx) => {
      const params = toParams(ctx.params);
      ctx.progress(0.05, "writing");
      const [answer, provider] = await generateStructured(chain, messages(params.language, youtubePrompt(ctx.params)), youtubeAnswer, {
        temperature: 0.8,
        maxTokens: 4096,
        signal: ctx.signal,
      });
      return { ...answer, provider };
    },
  };
}
