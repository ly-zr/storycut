// Moments of a long video for Shorts in the web engine (ADR 0088): shorts.pick reads the scenes
// and asks the LLM for runs of whole scenes that make a Short on their own. Mirrors
// engine/storycut_engine/pipeline/shorts.py: same params, prompt and result;
// engine/tests/fixtures/prompt_cases.json keeps the prompts identical.

import type { JobHandler } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { languageName, messages, toTopic, topicBlock } from "./writing";

const MAX_PICKS = 10;
const MAX_SCENES = 900;
const MAX_SCENE_TEXT = 400;
const MAX_TITLE = 100;
const MAX_DESCRIPTION = 500;
const MAX_HASHTAGS = 8;
const MAX_HASHTAG = 40;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

/** m:ss of a time on the timeline. */
export function clock(us: number): string {
  const seconds = Math.floor(Math.max(0, us) / 1_000_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Seconds with one decimal, rounded half up (as in the Python engine). */
export function tenths(us: number): string {
  const t = Math.floor((Math.max(0, us) + 50_000) / 100_000);
  return `${Math.floor(t / 10)}.${t % 10}`;
}

interface Span {
  start_us: number;
  end_us: number;
}

interface PickParams {
  language: string;
  title: string;
  topic: unknown;
  genre: string;
  count: number;
  max_s: number;
  scenes: (Span & { text: string })[];
  taken: Span[];
}

const whole = (v: unknown, name: string, lo: number, hi: number): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name}: a whole number ${lo}–${hi} expected`);
  return n;
};

function span(v: unknown): Span {
  const o = isObj(v) ? v : {};
  return { start_us: whole(o.start_us, "start_us", 0, Number.MAX_SAFE_INTEGER), end_us: whole(o.end_us, "end_us", 0, Number.MAX_SAFE_INTEGER) };
}

function toParams(p: Obj): PickParams {
  const language = str(p.language);
  languageName(language);
  const scenes = Array.isArray(p.scenes) ? p.scenes : [];
  if (scenes.length < 1 || scenes.length > MAX_SCENES) throw new Error(`scenes: 1–${MAX_SCENES} expected`);
  const taken = Array.isArray(p.taken) ? p.taken : [];
  if (taken.length > 200) throw new Error("taken: at most 200 expected");
  return {
    language,
    title: str(p.title),
    topic: p.topic ?? { title: "(untitled)" },
    genre: str(p.genre ?? "documentary"),
    count: p.count === undefined ? 3 : whole(p.count, "count", 1, MAX_PICKS),
    max_s: p.max_s === undefined ? 60 : whole(p.max_s, "max_s", 15, 90),
    scenes: scenes.map((s) => ({ ...span(s), text: str(isObj(s) ? s.text : "") })),
    taken: taken.map(span),
  };
}

export function pickPrompt(params: Obj): string {
  const p = toParams(params);
  const scenes = p.scenes.map((s, i) => `${i + 1}. [${clock(s.start_us)}, ${tenths(s.end_us - s.start_us)} s] ${clean(s.text).slice(0, MAX_SCENE_TEXT)}`).join("\n");
  const taken = p.taken.length ? `\n- these parts are Shorts already, choose other ones: ${p.taken.map((t) => `${clock(t.start_us)}–${clock(t.end_us)}`).join(", ")}.` : "";
  return render("shorts_pick", {
    language_name: languageName(p.language),
    topic: topicBlock(toTopic(p.topic)),
    title: clean(p.title) || "(untitled)",
    genre: p.genre.replace(/_/g, " "),
    scenes,
    count: p.count,
    min_s: Math.floor(p.max_s / 2),
    max_s: p.max_s,
    taken,
  });
}

export interface Pick {
  first: number;
  last: number;
  title: string;
  description: string;
  hashtags: string[];
}

function hashtags(value: unknown): string[] {
  const list = typeof value === "string" ? value.split(/\s+/) : Array.isArray(value) ? value : [];
  const out = new Map<string, string>();
  for (const item of list) {
    if (isObj(item) || Array.isArray(item)) continue;
    const tag = clean(item).replace(/^#+/, "").split(/\s+/).join("");
    if (tag && tag.length <= MAX_HASHTAG && !out.has(tag.toLowerCase())) out.set(tag.toLowerCase(), tag);
  }
  return [...out.values()].slice(0, MAX_HASHTAGS);
}

/** Picks with scene numbers inside the video, counted from 0; at least one is expected. */
export function checkedPicks(value: unknown, sceneCount: number, count: number): Pick[] {
  const list = isObj(value) && Array.isArray(value.shorts) ? value.shorts : [];
  const out: Pick[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const a = Number(raw.first);
    const b = Number(raw.last);
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
    const [first, last] = a <= b ? [a, b] : [b, a];
    if (first < 1 || last > sceneCount) continue;
    out.push({
      first: first - 1,
      last: last - 1,
      title: clean(raw.title).slice(0, MAX_TITLE),
      description: clean(raw.description).slice(0, MAX_DESCRIPTION),
      hashtags: hashtags(raw.hashtags),
    });
  }
  if (!out.length) throw new Error("no moment with scene numbers of the video");
  return out.slice(0, count);
}

export function shortsHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "shorts.pick": async (ctx) => {
      const params = toParams(ctx.params);
      ctx.progress(0.05, "reading");
      const [shorts, provider] = await generateStructured(
        chain,
        messages(params.language, pickPrompt(ctx.params)),
        (value) => checkedPicks(value, params.scenes.length, params.count),
        { temperature: 0.7, maxTokens: 4096, signal: ctx.signal },
      );
      return { shorts, provider };
    },
  };
}
