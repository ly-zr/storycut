// Steps 1–4 of the web engine: topics, story concepts, script by chapters, rewriting.
// Mirrors engine/storycut_engine/pipeline/writing.py: same job kinds, params, prompts and
// results. Keep the two in step.

import type { Concept, ConceptChapter, Narration, Topic } from "../../engine/types";
import type { JobContext, JobHandler } from "../jobQueue";
import { scriptLines } from "../../lib/genres";
import { render } from "../prompts";
import { generateStructured, type LlmChain, type Message } from "../providers/llm";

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
  return {
    genre: str(v.genre ?? DEFAULT_NARRATION.genre),
    style: str(v.style ?? DEFAULT_NARRATION.style),
    mood: str(v.mood ?? DEFAULT_NARRATION.mood),
    pace,
    audience: str(v.audience ?? DEFAULT_NARRATION.audience),
    duration_min: duration,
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
function rewriteAnswer(v: unknown): string {
  const text = str(isObj(v) ? v.text : undefined).trim();
  if (!text) throw new Error("text: required");
  return text;
}

// -- shared helpers -------------------------------------------------------------------------
export const wordsPerMinute = (n: Narration): number => WORDS_PER_MINUTE[n.pace];
export const targetWords = (n: Narration): number => n.duration_min * wordsPerMinute(n);

/** Integer math only, so both engines get the same numbers. */
export function chapterRange(n: Narration): [number, number] {
  const count = Math.min(12, Math.max(3, Math.floor((n.duration_min + 2) / 5)));
  return [Math.max(3, count - 1), Math.min(12, count + 1)];
}

const words = (s: string) => s.replace(/_/g, " ");

export function narrationBlock(n: Narration): string {
  return [
    `- genre: ${words(n.genre)}`,
    `- style: ${words(n.style)}`,
    `- mood: ${words(n.mood)}`,
    `- pace: ${n.pace} (~${wordsPerMinute(n)} words per minute)`,
    `- audience: ${words(n.audience)}`,
    `- duration: ${n.duration_min} minutes (~${targetWords(n)} words)`,
    ...scriptLines(n.genre),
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
  const target = Math.max(80, Math.floor(targetWords(narration) / total));
  const position =
    index === 0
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

// -- job handlers ---------------------------------------------------------------------------
const lang = (ctx: JobContext) => str(ctx.params.language || "en");

export function writingHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "script.topics": async (ctx) => {
      ctx.progress(0.05, "asking the text model");
      const [topics, provider] = await generateStructured(chain, messages(lang(ctx), topicsPrompt(ctx.params)), topicsAnswer, { signal: ctx.signal });
      return { topics, provider };
    },
    "script.concepts": async (ctx) => {
      ctx.progress(0.05, "asking the text model");
      const [concepts, provider] = await generateStructured(chain, messages(lang(ctx), conceptsPrompt(ctx.params)), conceptsAnswer, { maxTokens: 12000, signal: ctx.signal });
      return { concepts, provider };
    },
    "script.refine_concept": async (ctx) => {
      ctx.progress(0.05, "asking the text model");
      const [concept, provider] = await generateStructured(chain, messages(lang(ctx), refinePrompt(ctx.params)), conceptAnswer, { signal: ctx.signal });
      return { concept, provider };
    },
    "script.merge_concepts": async (ctx) => {
      ctx.progress(0.05, "asking the text model");
      const [concept, provider] = await generateStructured(chain, messages(lang(ctx), mergePrompt(ctx.params)), conceptAnswer, { signal: ctx.signal });
      return { concept, provider };
    },
    "script.chapter": async (ctx) => {
      const [prompt, target] = chapterPrompt(ctx.params);
      ctx.progress(0.05, `writing ~${target} words`);
      const [paragraphs, provider] = await generateStructured(chain, messages(lang(ctx), prompt), chapterAnswer, {
        temperature: 0.85,
        maxTokens: Math.max(4096, target * 4),
        signal: ctx.signal,
      });
      return { chapter_index: Number(ctx.params.chapter_index), paragraphs, words: countWords(paragraphs), provider };
    },
    "script.rewrite": async (ctx) => {
      ctx.progress(0.05, "asking the text model");
      const [text, provider] = await generateStructured(chain, messages(lang(ctx), rewritePrompt(ctx.params)), rewriteAnswer, {
        temperature: 0.7,
        signal: ctx.signal,
      });
      return { text, provider };
    },
  };
}
