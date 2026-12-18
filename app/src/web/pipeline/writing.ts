// Steps 1–4 of the web engine: topics, story concepts, script by chapters, rewriting.
// Mirrors engine/storycut_engine/pipeline/writing.py: same job kinds, params, prompts and
// results. Keep the two in step.

import type { Concept, ConceptChapter, Narration, Topic } from "../../engine/types";
import type { JobContext, JobHandler } from "../jobQueue";
import { chapterTarget, MAX_CHAPTERS, MIN_CHAPTERS } from "../../lib/chapters";
import { genreOf, scriptLines } from "../../lib/genres";
import { render } from "../prompts";
import { generateStructured, manualPromptText, parseManual, ProviderError, type GenerateOptions, type LlmChain, type Message, type Validator } from "../providers/llm";

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  ru: "Russian",
  es: "Spanish",
  de: "German",
};
export const WORDS_PER_MINUTE = { slow: 120, medium: 145, fast: 165 } as const;
/** The script asks for a little more text than planned: models write 20-40% short. */
export const OVERSHOOT_PERCENT = 110;
const WORDS_PER_PARAGRAPH = 70;
const EARLIER_CHARS = 600;

export const DEFAULT_NARRATION: Narration = {
  genre: "documentary",
  style: "dramatic",
  mood: "epic",
  pace: "medium",
  audience: "general",
  duration_min: 20,
};

const REWRITE_TASKS: Record<string, string> = {
  rewrite: "Rewrite the fragment in other words, keeping its meaning and length.",
  shorten: "Make the fragment about a third shorter without losing key facts.",
  strengthen: "Make the fragment more gripping: stronger verbs, concrete details, tension.",
  simplify: "Make the fragment simpler and clearer for a broad audience.",
  dramatize: "Make the fragment more dramatic and emotional, without inventing facts.",
};
export const REWRITE_MODES = Object.keys(REWRITE_TASKS);

// -- validation (the pydantic models of writing.py) -----------------------------------------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

function list(value: unknown, field: string, min = 1): unknown[] {
  if (!Array.isArray(value) || value.length < min) throw new Error(`${field}: expected a list of at least ${min}`);
  return value;
}

export function toTopic(value: unknown): Topic {
  if (!isObj(value) || !str(value.title).trim()) throw new Error("topic: title is required");
  const richness = Number(value.visual_richness);
  return {
    title: str(value.title),
    summary: str(value.summary),
    hook: str(value.hook),
    visual_richness: Number.isFinite(richness) ? Math.min(5, Math.max(1, Math.round(richness))) : 3,
  };
}

export function toNarration(value: unknown): Narration {
  const v = isObj(value) ? value : {};
  const pace = v.pace === "slow" || v.pace === "fast" || v.pace === "medium" ? v.pace : "medium";
  const duration = Number(v.duration_min ?? DEFAULT_NARRATION.duration_min);
  if (!Number.isInteger(duration) || duration < 1 || duration > 120) throw new Error("duration_min: 1–120");
  const seconds = Number(v.duration_s ?? 45);
  const rate = v.words_per_minute == null ? null : Number(v.words_per_minute);
  if (rate !== null && (!Number.isInteger(rate) || rate < 60 || rate > 260)) throw new Error("words_per_minute: 60–260");
  if (!Number.isInteger(seconds) || seconds < 15 || seconds > 90) throw new Error("duration_s: 15–90");
  const chapters = v.chapters == null ? null : Number(v.chapters);
  if (chapters !== null && (!Number.isInteger(chapters) || chapters < MIN_CHAPTERS || chapters > MAX_CHAPTERS))
    throw new Error(`chapters: ${MIN_CHAPTERS}–${MAX_CHAPTERS}`);
  return {
    ...(v.format === "short" ? { format: "short" as const, duration_s: seconds } : {}),
    genre: str(v.genre ?? DEFAULT_NARRATION.genre),
    style: str(v.style ?? DEFAULT_NARRATION.style),
    mood: str(v.mood ?? DEFAULT_NARRATION.mood),
    pace,
    audience: str(v.audience ?? DEFAULT_NARRATION.audience),
    duration_min: duration,
    ...(rate ? { words_per_minute: rate } : {}),
    ...(chapters ? { chapters } : {}),
  };
}

function toChapter(value: unknown): ConceptChapter {
  if (!isObj(value) || !str(value.title).trim()) throw new Error("chapter: title is required");
  return { title: str(value.title), beats: Array.isArray(value.beats) ? value.beats.map(str) : [] };
}

export function toConcept(value: unknown): Concept {
  if (!isObj(value) || !str(value.title).trim()) throw new Error("concept: title is required");
  const chapters = list(value.chapters, "concept.chapters");
  if (chapters.length > MAX_CHAPTERS) throw new Error(`concept.chapters: at most ${MAX_CHAPTERS}`);
  return {
    title: str(value.title),
    logline: str(value.logline),
    angle: str(value.angle),
    hook: str(value.hook),
    payoff: str(value.payoff),
    stakes: str(value.stakes),
    question: str(value.question),
    ring: str(value.ring),
    chapters: chapters.map(toChapter),
  };
}

const topicsAnswer = (v: unknown) => list(isObj(v) ? v.topics : undefined, "topics").map(toTopic);
const conceptsAnswer = (v: unknown) => list(isObj(v) ? v.concepts : undefined, "concepts").map(toConcept);
const conceptAnswer = (v: unknown) => toConcept(isObj(v) ? v.concept : undefined);

function conceptFits(concept: Concept, low: number, high: number): Concept {
  const count = concept.chapters.length;
  if (count < low)
    throw new Error(`the concept has ${count} chapters, it needs at least ${low}: split chapters or add the parts of the story that are missing`);
  if (count > high) throw new Error(`the concept has ${count} chapters, at most ${high} are allowed`);
  return concept;
}
/** Rejects a wrong chapter count, so the model is asked again. */
export const strictConcepts = (low: number, high: number) => (v: unknown) => conceptsAnswer(v).map((c) => conceptFits(c, low, high));
const strictConcept = (low: number, high: number) => (v: unknown) => conceptFits(conceptAnswer(v), low, high);
function chapterAnswer(v: unknown): string[] {
  const paragraphs = list(isObj(v) ? v.paragraphs : undefined, "paragraphs")
    .map((p) => str(p).trim())
    .filter(Boolean);
  if (!paragraphs.length) throw new Error("paragraphs: no paragraphs");
  return paragraphs;
}
interface ExtendChapter {
  title: string;
  beats: string[];
  paragraphs: string[];
}
function extendChapterAnswer(v: unknown): ExtendChapter {
  const paragraphs = chapterAnswer(v);
  const o = isObj(v) ? v : {};
  const title = str(o.title).trim();
  if (!title) throw new Error("title: required");
  const beats = Array.isArray(o.beats) ? o.beats.map((b) => str(b).trim()).filter(Boolean).slice(0, 6) : [];
  return { title, beats, paragraphs };
}
interface ShowableRewrite {
  index: number;
  text: string;
}
function showableAnswer(v: unknown): { n: number; text: string }[] {
  const items = isObj(v) && Array.isArray(v.rewrites) ? v.rewrites : isObj(v) ? [] : null;
  if (!items) throw new Error("rewrites: expected an object");
  return items.filter(isObj).map((r) => ({ n: Math.trunc(Number(r.n)), text: str(r.text).trim() }));
}
function fullScriptAnswer(v: unknown): string[][] {
  return list(isObj(v) ? v.chapters : undefined, "chapters").map((c) => chapterAnswer(c));
}
function rewriteAnswer(v: unknown): string {
  const text = str(isObj(v) ? v.text : undefined).trim();
  if (!text) throw new Error("text: required");
  return text;
}

// -- shared helpers -------------------------------------------------------------------------
export const wordsPerMinute = (n: Narration): number => n.words_per_minute || WORDS_PER_MINUTE[n.pace];
const rateLine = (n: Narration): string =>
  n.words_per_minute
    ? `- speech rate: ~${n.words_per_minute} words per minute (the narrator's voice)`
    : `- pace: ${n.pace} (~${wordsPerMinute(n)} words per minute)`;
export const isShort = (n: Narration): boolean => n.format === "short";
export const targetWords = (n: Narration): number =>
  isShort(n) ? Math.floor(((n.duration_s ?? 45) * wordsPerMinute(n)) / 60) : n.duration_min * wordsPerMinute(n);

/** What a Short's script is told instead of the genre's structure (ADR 0087). */
const SHORT_LINES = [
  "- format: YouTube Short, vertical 9:16, one continuous piece without chapters",
  "- the very first sentence is the hook: a surprising fact or question, no greeting or intro",
  "- every sentence adds something new; short sentences, no filler",
  "- the last sentence leads back into the first one, so the video loops",
];

const SHORT_POSITION =
  "This is the whole Short: open with the hook in the first sentence, keep every sentence " +
  "short and new, and let the last sentence lead back into the first so the video loops.";

export function chapterRange(n: Narration): [number, number] {
  const count = chapterTarget(n);
  if (isShort(n)) return [1, 1];
  if (n.chapters) return [count, count];
  return [Math.max(MIN_CHAPTERS, count - 1), Math.min(MAX_CHAPTERS, count + 1)];
}

const words = (s: string) => s.replace(/_/g, " ");

/** A Short's rules, then the structure of a Shorts genre (ADR 0088); long genres add nothing. */
const shortLines = (n: Narration): string[] => [...SHORT_LINES, ...(genreOf(n.genre)?.format === "short" ? scriptLines(n.genre) : [])];

export function narrationBlock(n: Narration): string {
  return [
    `- genre: ${words(n.genre)}`,
    `- style: ${words(n.style)}`,
    `- mood: ${words(n.mood)}`,
    rateLine(n),
    `- audience: ${words(n.audience)}`,
    isShort(n) ? `- duration: ${n.duration_s ?? 45} seconds (~${targetWords(n)} words)` : `- duration: ${n.duration_min} minutes (~${targetWords(n)} words)`,
    ...(isShort(n) ? shortLines(n) : scriptLines(n.genre)),
  ].join("\n");
}

export function topicBlock(topic: Topic): string {
  const parts = [topic.title];
  if (topic.summary) parts.push(topic.summary);
  if (topic.hook) parts.push(`Hook: ${topic.hook}`);
  return parts.join(" — ");
}

/** Same text as Python's json.dumps(..., ensure_ascii=False, indent=1). */
const conceptJson = (c: Concept): string => JSON.stringify(c, null, 1);

export function languageName(language: string): string {
  const name = LANGUAGE_NAMES[language];
  if (!name) throw new Error(`unsupported language: ${language}`);
  return name;
}

export function messages(language: string, prompt: string): Message[] {
  return [
    { role: "system", content: render("system", { language_name: languageName(language) }) },
    { role: "user", content: prompt },
  ];
}

export const countWords = (paragraphs: string[]): number =>
  paragraphs.reduce((sum, p) => sum + p.split(/\s+/).filter(Boolean).length, 0);

// -- prompts --------------------------------------------------------------------------------
type Params = Record<string, unknown>;

export function topicsPrompt(params: Params): string {
  const query = str(params.query).trim();
  if (!query) throw new Error("query is empty");
  const count = Math.min(15, Math.max(3, Math.trunc(Number(params.count ?? 12)) || 12));
  const avoid = (Array.isArray(params.avoid) ? params.avoid : []).map(str).slice(0, 60);
  return render("topics", {
    query,
    count,
    similar_to: params.similar_to
      ? `Make the topics close to this one in subject and spirit: ${topicBlock(toTopic(params.similar_to))}\n`
      : "",
    avoid: avoid.length ? `Do not repeat these already suggested topics: ${avoid.join("; ")}\n` : "",
  });
}

function common(params: Params) {
  const narration = toNarration(params.narration);
  const [low, high] = chapterRange(narration);
  return {
    narration,
    values: {
      topic: topicBlock(toTopic(params.topic)),
      narration: narrationBlock(narration),
      target_chapters: chapterTarget(narration),
      min_chapters: low,
      max_chapters: high,
      chapter_minutes: Math.max(1, Math.floor(narration.duration_min / chapterTarget(narration))),
    },
  };
}

export function conceptsPrompt(params: Params): string {
  const count = Math.min(6, Math.max(1, Math.trunc(Number(params.count ?? 5)) || 5));
  return render("concepts", { ...common(params).values, count });
}

export function refinePrompt(params: Params): string {
  const instruction = str(params.instruction).trim();
  if (!instruction) throw new Error("instruction is empty");
  return render("refine_concept", {
    ...common(params).values,
    concept: conceptJson(toConcept(params.concept)),
    instruction,
  });
}

export function mergePrompt(params: Params): string {
  const concepts = list(params.concepts, "concepts", 2).map(toConcept);
  return render("merge_concepts", {
    ...common(params).values,
    concept_a: conceptJson(concepts[0]!),
    concept_b: conceptJson(concepts[1]!),
  });
}

const outlineText = (concept: Concept): string =>
  concept.chapters.map((c, i) => `${i + 1}. ${c.title}: ${c.beats.join("; ")}`).join("\n");

/** The concept's hook, stakes, open question and ring for the chapters that use them (older ones have none). */
function hookPayoff(concept: Concept, index: number, total: number): string {
  const first = index === 0;
  const last = index === total - 1;
  const lines: string[] = [];
  if (concept.hook && first) lines.push(`Hook of the video (cold open): ${concept.hook}`);
  if (concept.stakes && first) lines.push(`Stakes (say them within the first 30 seconds): ${concept.stakes}`);
  if (concept.question && (first || last)) lines.push(`Open question (asked at the start, answered at the end): ${concept.question}`);
  if (concept.payoff && (first || last)) lines.push(`Payoff of the video: ${concept.payoff}`);
  if (concept.ring && (first || last)) lines.push(`Ring image (shown in the opening, returns in the final scene): ${concept.ring}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** What earlier chapters already told: their written gist, else their beats (parallel writing). */
function earlierBlock(concept: Concept, index: number, written: unknown): string {
  const texts = Array.isArray(written) ? written.map((t) => str(t).trim()) : [];
  const lines: string[] = [];
  for (let i = 0; i < index; i++) {
    const text = texts[i] ?? "";
    const gist = text ? text.slice(0, EARLIER_CHARS) : concept.chapters[i]!.beats.join("; ");
    if (gist) lines.push(`${i + 1}. ${concept.chapters[i]!.title}: ${gist}`);
  }
  return lines.length ? `Already told in earlier chapters (do not repeat it):\n${lines.join("\n")}\n` : "";
}

/** A bridge: the chapter's ending leads into what the next chapter opens with. */
function nextBlock(concept: Concept, index: number): string {
  const after = concept.chapters[index + 1];
  if (!after) return "";
  const first = after.beats[0] ?? after.title;
  return `The next chapter, "${after.title}", opens with: ${first}. Lead towards it without telling it.\n`;
}

export function chapterPrompt(params: Params): [string, number] {
  const { narration, values } = common(params);
  const concept = toConcept(params.concept);
  const index = Number(params.chapter_index);
  const chapter = concept.chapters[index];
  if (!Number.isInteger(index) || !chapter) throw new Error(`chapter_index ${index} is out of range`);
  const total = concept.chapters.length;
  const target = isShort(narration) ? Math.max(30, targetWords(narration)) : Math.max(80, Math.floor(targetWords(narration) / total));
  const position = isShort(narration)
    ? SHORT_POSITION
    : index === 0
      ? "This is the opening: start cold with a concrete scene in the middle of events (no " +
        'greeting, no "in this video"), hook the viewer within 30 seconds, say what is at ' +
        "stake, ask the open question the video will answer, then step back to how it began."
      : index === total - 1
        ? "This is the final chapter: answer the open question, give the payoff and close the " +
          "ring: return to the image of the opening, now with a new meaning, in a short " +
          "memorable ending."
        : "End the chapter with a turn or an open question that leads to the next one.";
  const previous = str(params.previous_ending).trim();
  const asked = Math.floor((target * OVERSHOOT_PERCENT) / 100);
  const prompt = render("chapter", {
    topic: values.topic,
    narration: values.narration,
    title: concept.title,
    logline: concept.logline,
    angle: concept.angle,
    hook_payoff: hookPayoff(concept, index, total),
    outline: outlineText(concept),
    number: index + 1,
    total,
    chapter_title: chapter.title,
    beats: chapter.beats.map((b) => `- ${b}`).join("\n") || "- (free)",
    target_words: asked,
    paragraphs: Math.max(2, Math.floor((asked + Math.floor(WORDS_PER_PARAGRAPH / 2)) / WORDS_PER_PARAGRAPH)),
    wpm: wordsPerMinute(narration),
    language_name: languageName(str(params.language || "en")),
    position,
    earlier: earlierBlock(concept, index, params.earlier),
    previous: previous ? `The previous chapter ends with:\n"""\n${previous.slice(-1500)}\n"""\n` : "",
    next: nextBlock(concept, index),
  });
  return [prompt, target];
}

const EXTEND_PARAGRAPHS_ANSWER = '{"paragraphs": ["first new paragraph", "..."]}';
const EXTEND_CHAPTER_ANSWER =
  '{"title": "the new chapter title", "beats": ["key beat", "..."], ' + '"paragraphs": ["first paragraph", "..."]}';

/** "Extend to duration" (mirrors extend_prompt): new paragraphs inside a chapter, or a new chapter between two. */
export function extendPrompt(params: Params): [string, number] {
  const { narration, values } = common(params);
  const concept = toConcept(params.concept);
  const total = concept.chapters.length;
  const mode = str(params.mode || "paragraphs");
  const asked = Math.trunc(Number(params.words ?? 150));
  const words = Math.min(3000, Math.max(40, Number.isFinite(asked) ? asked : 150));
  let task: string;
  let answer: string;
  if (mode === "paragraphs") {
    const index = Number(params.chapter_index);
    const chapter = concept.chapters[index];
    if (!Number.isInteger(index) || !chapter) throw new Error(`chapter_index ${index} is out of range`);
    const count = Math.min(8, Math.max(1, Math.trunc(Number(params.count ?? 1)) || 1));
    task =
      `Write ${count} new paragraph(s), about ${words} words in all, to insert inside ` +
      `chapter ${index + 1} of ${total}, "${chapter.title}", between the ` +
      "text before and the text after. They deepen this chapter: concrete details, " +
      "context, a vivid episode or a fact that fits its beats, without moving the story " +
      "past the text after.";
    answer = EXTEND_PARAGRAPHS_ANSWER;
  } else if (mode === "chapter") {
    const index = Number(params.after_chapter_index);
    if (!Number.isInteger(index) || index < 0 || index >= total - 1)
      throw new Error("a new chapter goes between two chapters, never after the final one");
    task =
      `Write a new chapter of about ${words} words to insert between chapter ${index + 1} ` +
      `"${concept.chapters[index]!.title}" and chapter ${index + 2} ` +
      `"${concept.chapters[index + 1]!.title}". It tells a part of the story the outline ` +
      "skips: an episode, context or turn that belongs between them. Give it a short " +
      "title and 2-4 key beats. End it so that the next chapter follows naturally.";
    answer = EXTEND_CHAPTER_ANSWER;
  } else throw new Error(`unknown extend mode: ${mode}`);
  const before = str(params.before).trim();
  const after = str(params.after).trim();
  const prompt = render("extend", {
    topic: values.topic,
    narration: values.narration,
    title: concept.title,
    logline: concept.logline,
    angle: concept.angle,
    outline: outlineText(concept),
    task,
    wpm: wordsPerMinute(narration),
    before: before.slice(-1500) || "(the beginning)",
    after: after.slice(0, 1500) || "(the end of the chapter)",
    answer,
  });
  return [prompt, words];
}

export function rewritePrompt(params: Params): string {
  const mode = str(params.mode || "rewrite");
  const text = str(params.text).trim();
  if (!text) throw new Error("text is empty");
  const instruction = str(params.instruction).trim();
  const task = mode === "custom" ? instruction : REWRITE_TASKS[mode];
  if (!task) throw new Error(`unknown rewrite mode: ${mode}`);
  const context = str(params.context).trim();
  return render("rewrite", {
    context: context ? `Video: ${context}\n` : "",
    text,
    task,
    language_name: languageName(str(params.language || "en")),
  });
}

/** The concept's craft fields at once: the whole script is one answer (mirrors full_hook_payoff). */
function fullHookPayoff(concept: Concept): string {
  const pairs: [string, string | undefined][] = [
    ["Hook of the video (cold open)", concept.hook],
    ["Stakes", concept.stakes],
    ["Open question (asked at the start, answered at the end)", concept.question],
    ["Payoff of the video", concept.payoff],
    ["Ring image (shown in the opening, returns in the final scene)", concept.ring],
  ];
  const lines = pairs.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** The whole script in one request (mirrors full_prompt). */
export function fullPrompt(params: Params): [string, number] {
  const { narration, values } = common(params);
  const concept = toConcept(params.concept);
  const total = concept.chapters.length;
  const words = targetWords(narration);
  const asked = Math.floor((words * OVERSHOOT_PERCENT) / 100);
  const prompt = render("full_script", {
    topic: values.topic,
    narration: values.narration,
    title: concept.title,
    logline: concept.logline,
    angle: concept.angle,
    hook_payoff: fullHookPayoff(concept),
    outline: concept.chapters
      .map((c, i) => `${i + 1}. ${c.title}\n` + (c.beats.map((b) => `   - ${b}`).join("\n") || "   - (free)"))
      .join("\n"),
    total,
    target_words: asked,
    chapter_words: Math.max(80, Math.floor(asked / total)),
    wpm: wordsPerMinute(narration),
    language_name: languageName(str(params.language || "en")),
  });
  return [prompt, words];
}

/** "Make paragraphs showable" (mirrors showable_prompt). */
export function showablePrompt(params: Params): [string, string[]] {
  const paragraphs = (Array.isArray(params.paragraphs) ? params.paragraphs : []).map((p) => str(p).trim()).filter(Boolean);
  if (!paragraphs.length) throw new Error("paragraphs are empty");
  const context = str(params.context).trim();
  const prompt = render("showable", {
    context: context ? `Video: ${context}\n` : "",
    paragraphs: paragraphs.map((p, i) => `${i + 1}. ${p}`).join("\n\n"),
    language_name: languageName(str(params.language || "en")),
  });
  return [prompt, paragraphs];
}

/** Valid rewrites by 0-based index; numbers out of range and unchanged texts are dropped. */
export function showableRewrites(answer: { n: number; text: string }[], paragraphs: string[]): ShowableRewrite[] {
  const out = new Map<number, string>();
  for (const item of answer) {
    const index = item.n - 1;
    if (index >= 0 && index < paragraphs.length && item.text && item.text !== paragraphs[index]) out.set(index, item.text);
  }
  return [...out.keys()].sort((a, b) => a - b).map((index) => ({ index, text: out.get(index)! }));
}

// -- manual mode (ADR 0070) ------------------------------------------------------------------
const HEADING = /^\s*(#+\s|\*\*[^*]+\*\*\s*$)/;

/** A chapter pasted as plain text: paragraphs split by blank lines, headings dropped. */
export function plainParagraphs(text: string): { paragraphs: string[] } {
  const paragraphs = text
    .trim()
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !HEADING.test(line))
        .map((line) => line.trim())
        .join(" "),
    )
    .filter((p) => p.trim());
  return { paragraphs };
}
const plainText = (text: string) => ({ text: text.trim() });

const CHAPTER_HEADING = /^\s*(#+\s+.*|\*\*[^*]+\*\*\s*|(chapter|глава|capítulo|capitulo|kapitel)\s+\d+.*)$/i;

/** A whole script pasted as text: chapters under heading lines, paragraphs by blank lines. */
export function plainChapters(text: string): { chapters: { title: string; paragraphs: string[] }[] } {
  const chapters: { title: string; paragraphs: string[] }[] = [];
  let block: string[] = [];
  let title = "";
  const flush = () => {
    const { paragraphs } = plainParagraphs(block.join("\n"));
    if (paragraphs.length) chapters.push({ title, paragraphs });
  };
  for (const line of text.trim().split("\n")) {
    if (CHAPTER_HEADING.test(line)) {
      flush();
      block = [];
      title = line.trim().replace(/^[#*]+|[#*]+$/g, "").trim();
    } else block.push(line);
  }
  flush();
  return { chapters };
}

/** manual="prompt": the job only returns the text to paste into a web chat. */
function manualRequest(ctx: JobContext, msgs: Message[]): { manual_prompt: string } | null {
  return ctx.params.manual === "prompt" ? { manual_prompt: manualPromptText(msgs) } : null;
}

/** The chain's answer, or the answer the user pasted from a web chat (manual_answer). */
async function ask<T>(
  chain: LlmChain,
  ctx: JobContext,
  msgs: Message[],
  validate: Validator<T>,
  options: GenerateOptions = {},
  plain?: (text: string) => unknown,
): Promise<[T, string]> {
  const pasted = ctx.params.manual_answer;
  if (typeof pasted === "string") return [parseManual(pasted, validate, plain), "manual"];
  return generateStructured(chain, msgs, validate, { ...options, signal: ctx.signal });
}

/** Asks with the chapter count checked; a model that never gets it right is not a failure. */
async function askCounted<T>(
  chain: LlmChain,
  ctx: JobContext,
  msgs: Message[],
  strict: Validator<T>,
  lenient: Validator<T>,
  options: GenerateOptions = {},
): Promise<[T, string]> {
  if (typeof ctx.params.manual_answer === "string") return ask(chain, ctx, msgs, lenient);
  try {
    return await generateStructured(chain, msgs, strict, { ...options, signal: ctx.signal });
  } catch (e) {
    if (!(e instanceof ProviderError) || e.kind !== "bad_response") throw e;
    ctx.progress(0.5, "the chapter count is off; taking the answer as it is");
    return generateStructured(chain, msgs, lenient, { ...options, signal: ctx.signal });
  }
}

// -- job handlers ---------------------------------------------------------------------------
const lang = (ctx: JobContext) => str(ctx.params.language || "en");

export function writingHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "script.topics": async (ctx) => {
      const msgs = messages(lang(ctx), topicsPrompt(ctx.params));
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "asking the text model");
      const [topics, provider] = await ask(chain, ctx, msgs, topicsAnswer);
      return { topics, provider };
    },
    "script.concepts": async (ctx) => {
      const msgs = messages(lang(ctx), conceptsPrompt(ctx.params));
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "asking the text model");
      const [low, high] = chapterRange(toNarration(ctx.params.narration));
      const [concepts, provider] = await askCounted(chain, ctx, msgs, strictConcepts(low, high), conceptsAnswer, { maxTokens: 16000 });
      return { concepts, provider };
    },
    "script.refine_concept": async (ctx) => {
      const msgs = messages(lang(ctx), refinePrompt(ctx.params));
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "asking the text model");
      const [concept, provider] = await ask(chain, ctx, msgs, conceptAnswer);
      return { concept, provider };
    },
    "script.merge_concepts": async (ctx) => {
      const msgs = messages(lang(ctx), mergePrompt(ctx.params));
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "asking the text model");
      const [concept, provider] = await askCounted(chain, ctx, msgs, strictConcept(...chapterRange(toNarration(ctx.params.narration))), conceptAnswer);
      return { concept, provider };
    },
    "script.chapter": async (ctx) => {
      const [prompt, target] = chapterPrompt(ctx.params);
      const msgs = messages(lang(ctx), prompt);
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, `writing ~${target} words`);
      const [paragraphs, provider] = await ask(
        chain,
        ctx,
        msgs,
        chapterAnswer,
        { temperature: 0.85, maxTokens: Math.max(4096, target * 4) },
        plainParagraphs,
      );
      return { chapter_index: Number(ctx.params.chapter_index), paragraphs, words: countWords(paragraphs), provider };
    },
    "script.extend": async (ctx) => {
      const [prompt, target] = extendPrompt(ctx.params);
      const msgs = messages(lang(ctx), prompt);
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, `writing ~${target} words`);
      const options = { temperature: 0.8, maxTokens: Math.max(4096, target * 4) };
      if (ctx.params.mode === "chapter") {
        const [chapter, provider] = await ask(chain, ctx, msgs, extendChapterAnswer, options);
        return { mode: "chapter", paragraphs: chapter.paragraphs, words: countWords(chapter.paragraphs), provider, title: chapter.title, beats: chapter.beats };
      }
      const [paragraphs, provider] = await ask(chain, ctx, msgs, chapterAnswer, options, plainParagraphs);
      return { mode: "paragraphs", paragraphs, words: countWords(paragraphs), provider };
    },
    "script.full": async (ctx) => {
      const [prompt, target] = fullPrompt(ctx.params);
      const msgs = messages(lang(ctx), prompt);
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, `writing ~${target} words`);
      const [chapters, provider] = await ask(
        chain,
        ctx,
        msgs,
        fullScriptAnswer,
        { temperature: 0.85, maxTokens: Math.max(8192, target * 4) },
        plainChapters,
      );
      const expected = toConcept(ctx.params.concept).chapters.length;
      if (chapters.length !== expected)
        throw new Error(`the answer has ${chapters.length} chapters, the script has ${expected}: ask the chat to keep the chapters of the plan`);
      return {
        chapters: chapters.map((paragraphs) => ({ paragraphs, words: countWords(paragraphs) })),
        words: chapters.reduce((sum, p) => sum + countWords(p), 0),
        provider,
      };
    },
    "script.showable": async (ctx) => {
      const [prompt, paragraphs] = showablePrompt(ctx.params);
      const msgs = messages(lang(ctx), prompt);
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "looking for paragraphs with nothing to show");
      const [answer, provider] = await ask(chain, ctx, msgs, showableAnswer, { temperature: 0.6, maxTokens: 8000 });
      return { rewrites: showableRewrites(answer, paragraphs), provider };
    },
    "script.rewrite": async (ctx) => {
      const msgs = messages(lang(ctx), rewritePrompt(ctx.params));
      const manual = manualRequest(ctx, msgs);
      if (manual) return manual;
      ctx.progress(0.05, "asking the text model");
      const [text, provider] = await ask(chain, ctx, msgs, rewriteAnswer, { temperature: 0.7 }, plainText);
      return { text, provider };
    },
  };
}
