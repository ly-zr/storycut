// Steps 1–4 of the web engine: topics, story concepts, script by chapters, rewriting.
// Mirrors engine/storycut_engine/pipeline/writing.py: same job kinds, params, prompts and
// results. Keep the two in step.

import type { Concept, ConceptChapter, Narration, Topic } from "../../engine/types";
import type { JobContext, JobHandler } from "../jobQueue";
import { genreOf, scriptLines } from "../../lib/genres";
import { render } from "../prompts";
import { generateStructured, manualPromptText, parseManual, type GenerateOptions, type LlmChain, type Message, type Validator } from "../providers/llm";

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  ru: "Russian",
  es: "Spanish",
  de: "German",
};
export const WORDS_PER_MINUTE = { slow: 120, medium: 145, fast: 165 } as const;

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
  return {
    ...(v.format === "short" ? { format: "short" as const, duration_s: seconds } : {}),
    genre: str(v.genre ?? DEFAULT_NARRATION.genre),
    style: str(v.style ?? DEFAULT_NARRATION.style),
    mood: str(v.mood ?? DEFAULT_NARRATION.mood),
    pace,
    audience: str(v.audience ?? DEFAULT_NARRATION.audience),
    duration_min: duration,
    ...(rate ? { words_per_minute: rate } : {}),
  };
}

function toChapter(value: unknown): ConceptChapter {
  if (!isObj(value) || !str(value.title).trim()) throw new Error("chapter: title is required");
  return { title: str(value.title), beats: Array.isArray(value.beats) ? value.beats.map(str) : [] };
}

export function toConcept(value: unknown): Concept {
  if (!isObj(value) || !str(value.title).trim()) throw new Error("concept: title is required");
  const chapters = list(value.chapters, "concept.chapters");
  if (chapters.length > 20) throw new Error("concept.chapters: at most 20");
  return {
    title: str(value.title),
    logline: str(value.logline),
    angle: str(value.angle),
    chapters: chapters.map(toChapter),
  };
}

const topicsAnswer = (v: unknown) => list(isObj(v) ? v.topics : undefined, "topics").map(toTopic);
const conceptsAnswer = (v: unknown) => list(isObj(v) ? v.concepts : undefined, "concepts").map(toConcept);
const conceptAnswer = (v: unknown) => toConcept(isObj(v) ? v.concept : undefined);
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

/** Integer math only, so both engines get the same numbers. */
export function chapterRange(n: Narration): [number, number] {
  if (isShort(n)) return [1, 1];
  const count = Math.min(12, Math.max(3, Math.floor((n.duration_min + 2) / 5)));
  return [Math.max(3, count - 1), Math.min(12, count + 1)];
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
      min_chapters: low,
      max_chapters: high,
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
      ? "This is the opening: hook the viewer in the first 2-3 sentences (within 30 seconds) " +
        "with the most intriguing question or moment, then promise what the video will reveal."
      : index === total - 1
        ? "This is the final chapter: resolve the open questions, give the payoff and a short " +
          "memorable ending."
        : "End the chapter with a mini-climax or an open question that leads to the next one.";
  const previous = str(params.previous_ending).trim();
  const prompt = render("chapter", {
    topic: values.topic,
    narration: values.narration,
    title: concept.title,
    logline: concept.logline,
    angle: concept.angle,
    outline: concept.chapters.map((c, i) => `${i + 1}. ${c.title}: ${c.beats.join("; ")}`).join("\n"),
    number: index + 1,
    total,
    chapter_title: chapter.title,
    beats: chapter.beats.map((b) => `- ${b}`).join("\n") || "- (free)",
    target_words: target,
    wpm: wordsPerMinute(narration),
    position,
    previous: previous ? `The previous chapter ends with:\n"""\n${previous.slice(-1500)}\n"""\n` : "",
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
    outline: concept.chapters.map((c, i) => `${i + 1}. ${c.title}: ${c.beats.join("; ")}`).join("\n"),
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
      const [concepts, provider] = await ask(chain, ctx, msgs, conceptsAnswer, { maxTokens: 12000 });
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
      const [concept, provider] = await ask(chain, ctx, msgs, conceptAnswer);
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
