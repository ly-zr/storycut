// Language versions of a video (stage 5, ADR 0063). The open version lives in the project as
// usual; the others are kept in project.variants[language] with only what belongs to a
// language: chapter texts and titles, the voice-over, voices, scene words and times, the
// timeline, facts and the publishing package. Pictures, the storyboard's plan, the style bible
// and assets are shared. Switching the language swaps these parts, so every step of the
// wizard and the editor works on the open version unchanged.
//
// A translation keeps the scenes of its source: each paragraph is translated in parts cut where
// scenes change, and every scene gets the translated words of its parts (Paragraph.pieces).

import { LANGUAGES, type Clip, type GlossaryTerm, type Job, type Language, type Paragraph, type Project, type Scene, type ScriptChapter, type Timeline, type Translation } from "../engine/types";
import { TEMPLATES } from "../motion/graphics";
import { framedTimes, sceneTimesOf, withFrame } from "./retime";
import { paragraphWords, retimeScenes, scenesOf, withScenes } from "./storyboard";
import { scriptOf, withScript } from "./wizard";

/** Chapter fields that belong to a language. */
const CHAPTER_KEYS = ["title", "paragraphs", "job_id", "error", "facts_job_id", "facts_error", "facts_checked", "spots", "translated"] as const;
/** Scene fields that belong to a language: its words, times and the graphics read from them. */
const SCENE_KEYS = [
  "text",
  "first_word",
  "word_count",
  "start_us",
  "end_us",
  "paragraph_ids",
  "overlays",
  "overlays_checked",
  "overlays_job_id",
  "overlays_error",
] as const;

export type ChapterText = Partial<Pick<ScriptChapter, (typeof CHAPTER_KEYS)[number]>>;
export type SceneText = Partial<Pick<Scene, (typeof SCENE_KEYS)[number]>>;

/** project.variants[language]: a version that is not open. */
export interface LanguageVersion {
  title: string;
  chapters: Record<string, ChapterText>;
  scenes: Record<string, SceneText>;
  voices: Project["voices"];
  facts: Project["facts"];
  timeline: Timeline;
  publish: Project["publish"];
  translation: Translation | null;
}

/** Longest translated title (the project schema's limit). */
const MAX_TITLE = 300;
/** Terms kept in the glossary (the job's limit). */
export const MAX_GLOSSARY = 300;

function pick<T extends object>(value: T, keys: readonly string[]): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in value) out[key] = (value as Record<string, unknown>)[key];
  return out as Partial<T>;
}

function omit<T extends object>(value: T, keys: readonly string[]): T {
  const out = { ...value } as Record<string, unknown>;
  for (const key of keys) delete out[key];
  return out as T;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isVersion = (v: unknown): v is LanguageVersion => isObject(v) && isObject(v.chapters) && isObject(v.timeline);

/** The versions that are not open, by language. */
export function versionsOf(project: Project): Partial<Record<Language, LanguageVersion>> {
  const out: Partial<Record<Language, LanguageVersion>> = {};
  for (const language of LANGUAGES) {
    const v = project.variants?.[language];
    if (language !== project.language && isVersion(v)) out[language] = v;
  }
  return out;
}

/** Languages the video has, the open one included, in the order of LANGUAGES. */
export const versionLanguages = (project: Project): Language[] =>
  LANGUAGES.filter((l) => l === project.language || versionsOf(project)[l]);

/** The open version, as it is kept when another one is opened. */
export function versionOf(project: Project): LanguageVersion {
  return {
    title: project.title,
    chapters: Object.fromEntries(scriptOf(project).chapters.map((c) => [c.id, pick(c, CHAPTER_KEYS)])),
    scenes: Object.fromEntries(scenesOf(project).map((s) => [s.id, pick(s, SCENE_KEYS)])),
    voices: project.voices,
    facts: project.facts,
    timeline: project.timeline,
    publish: project.publish,
    translation: project.translation ?? null,
  };
}

/** A scene the version has no words for (the source's storyboard changed after translating). */
const emptySceneText = (scene: Scene): SceneText => ({
  text: "",
  first_word: scene.first_word,
  word_count: 0,
  start_us: scene.start_us,
  end_us: scene.end_us,
  paragraph_ids: scene.paragraph_ids,
  overlays: [],
  overlays_checked: false,
});

function withVersion(project: Project, version: LanguageVersion): Project {
  const chapters = scriptOf(project).chapters.map(
    (c) => ({ ...omit(c, CHAPTER_KEYS), ...(version.chapters[c.id] ?? { title: "", paragraphs: [] }) }) as ScriptChapter,
  );
  const scenes = scenesOf(project).map((s) => ({ ...omit(s, SCENE_KEYS), ...(version.scenes[s.id] ?? emptySceneText(s)) }) as Scene);
  return {
    ...withScenes(
      withScript(project, () => ({ chapters })),
      () => scenes,
    ),
    title: version.title || project.title,
    voices: version.voices ?? {},
    facts: version.facts ?? [],
    timeline: version.timeline ?? project.timeline,
    publish: version.publish ?? {},
    translation: version.translation ?? null,
  };
}

/** Opens another language version; the open one is kept in project.variants. */
export function switchLanguage(project: Project, target: Language): Project {
  if (target === project.language) return project;
  const incoming = versionsOf(project)[target];
  if (!incoming) throw new Error(`the project has no ${target} version`);
  const variants: Project["variants"] = { ...project.variants, [project.language]: versionOf(project) as unknown as Record<string, unknown> };
  delete variants[target];
  return withVersion({ ...project, language: target, variants }, incoming);
}

/**
 * The timeline of a new translation: the source's, without its voice-over and subtitles. It
 * keeps the scene times its graphics, music and effects were laid for, so the first assembly
 * of the translation moves them to the translated narration (ADR 0064); graphics are marked
 * for the translation of their texts.
 */
function translatedTimeline(project: Project): Timeline {
  const timeline = project.timeline;
  const tracks = timeline.tracks.map((t) => {
    if (t.kind === "voice" || t.kind === "subtitles") return { ...t, clips: [] };
    if (t.kind !== "graphics" || t.locked) return t;
    return { ...t, clips: t.clips.map((c) => (graphicTexts(c) ? { ...c, params: { ...c.params, translate_from: project.language } } : c)) };
  });
  const retimed = retimeScenes(project);
  return withFrame({ ...timeline, tracks }, framedTimes(timeline) ?? sceneTimesOf(retimed.scenes, retimed.stale));
}

/**
 * Adds a version in `target` translated from the open one, and opens it. Chapters are
 * translated by script.translate jobs (useTranslationFlow), one after another.
 */
export function createVersion(project: Project, target: Language): Project {
  if (target === project.language || versionsOf(project)[target]) throw new Error(`the project already has a ${target} version`);
  const chapters = Object.fromEntries(
    scriptOf(project).chapters.map((c) => {
      const words = c.paragraphs.some((p) => paragraphWords(p.text).length);
      return [c.id, { title: c.title, paragraphs: [], translated: !words, job_id: null, error: null } satisfies ChapterText];
    }),
  );
  const version: LanguageVersion = {
    title: project.title,
    chapters,
    scenes: {},
    voices: {},
    facts: [],
    timeline: translatedTimeline(project),
    publish: {},
    translation: { from: project.language, glossary: [], title_done: false, texts_job_id: null, texts_error: null },
  };
  return switchLanguage({ ...project, variants: { ...project.variants, [target]: version as unknown as Record<string, unknown> } }, target);
}

/** Removes a version that is not open. */
export function deleteVersion(project: Project, language: Language): Project {
  if (language === project.language) throw new Error("the open version cannot be deleted");
  const variants = { ...project.variants };
  delete variants[language];
  return { ...project, variants };
}

// -- the source of a translation --------------------------------------------------------------

/** The version the open one was translated from, if the project still has it. */
export function sourceVersion(project: Project): LanguageVersion | null {
  const from = project.translation?.from;
  return (from && versionsOf(project)[from]) || null;
}

interface SceneSpan {
  id: string;
  first_word: Scene["first_word"];
  word_count: number;
}

/** A paragraph of the source cut where its scenes begin. */
export interface ParagraphCut {
  id: string;
  text: string;
  words: number;
  /** First word of every part: 0, then each scene start inside the paragraph. */
  starts: number[];
  /** Words in every part. */
  counts: number[];
  /** The scene each part belongs to (null before the first scene). */
  scenes: (string | null)[];
}

/** Cuts a chapter's paragraphs where scenes begin: every part lies within one scene. */
export function chapterCuts(paragraphs: Pick<Paragraph, "id" | "text">[], scenes: SceneSpan[]): ParagraphCut[] {
  const offsets = new Map<string, number>();
  const sizes = paragraphs.map((p) => paragraphWords(p.text).length);
  let total = 0;
  paragraphs.forEach((p, i) => {
    offsets.set(p.id, total);
    total += sizes[i]!;
  });
  const starts = scenes
    .filter((s) => s.word_count > 0 && offsets.has(s.first_word.paragraph_id))
    .map((s) => ({ id: s.id, at: offsets.get(s.first_word.paragraph_id)! + s.first_word.index }))
    .sort((a, b) => a.at - b.at);
  const sceneAt = (at: number): string | null => {
    let found: string | null = null;
    for (const s of starts) {
      if (s.at > at) break;
      found = s.id;
    }
    return found;
  };
  return paragraphs.map((p, i) => {
    const offset = offsets.get(p.id)!;
    const words = sizes[i]!;
    if (!words) return { id: p.id, text: p.text, words, starts: [], counts: [], scenes: [] };
    const inner = starts.map((s) => s.at - offset).filter((at) => at > 0 && at < words);
    const cuts = [0, ...new Set(inner)];
    return {
      id: p.id,
      text: p.text,
      words,
      starts: cuts,
      counts: cuts.map((at, j) => (cuts[j + 1] ?? words) - at),
      scenes: cuts.map((at) => sceneAt(offset + at)),
    };
  });
}

const SPACE = /^\s+$/;
const wordsIn = (piece: string): number => (SPACE.test(piece) ? 0 : paragraphWords(piece).length);

/**
 * Cuts a paragraph's text before the words at `starts` (indexes of paragraphWords). Markup
 * right before a word ([[voice:quote]]) goes with it. Gives one part when the cut fails.
 */
export function splitAtWords(text: string, starts: number[]): string[] {
  const cuts = new Set(starts.filter((s) => s > 0));
  if (!cuts.size) return [text.trim()];
  const parts: string[] = [];
  let current: string[] = [];
  let count = 0;
  for (const piece of text.split(/(\[\[[^\]]*\]\]|\s+)/)) {
    if (!piece) continue;
    const words = wordsIn(piece);
    if (words > 0 && cuts.has(count) && current.length) {
      let at = current.length;
      while (at > 0 && !SPACE.test(current[at - 1]!) && wordsIn(current[at - 1]!) === 0) at -= 1;
      parts.push(current.slice(0, at).join("").trim());
      current = current.slice(at);
    }
    current.push(piece);
    count += words;
  }
  parts.push(current.join("").trim());
  return parts.length === cuts.size + 1 && parts.every((p) => paragraphWords(p).length) ? parts : [text.trim()];
}

/**
 * Splits `total` in proportion to `weights` (each at least 1 when there are enough), by the
 * largest remainders; equal remainders go to the earlier parts.
 */
export function rescale(weights: number[], total: number): number[] {
  const n = weights.length;
  if (!n) return [];
  const base = total >= n ? 1 : 0;
  const rest = Math.max(0, total - base * n);
  const w = weights.map((x) => Math.max(1, x));
  const sum = w.reduce((a, b) => a + b, 0);
  const raw = w.map((x) => (x / sum) * rest);
  const out = raw.map((r) => base + Math.floor(r));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left -= 1;
  }
  return out;
}

/** Words in each part of a translated paragraph: its own counts, or the source's rescaled. */
function pieceCounts(own: number[] | undefined, source: number[], total: number): number[] {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  if (own && own.length === source.length) return sum(own) === total ? own : rescale(own, total);
  return rescale(source, total);
}

/** The source's scenes of a chapter, with their words in the source. */
function sourceSpans(project: Project, source: LanguageVersion, chapterId: string): SceneSpan[] {
  return scenesOf(project)
    .filter((s) => s.chapter_id === chapterId)
    .flatMap((s) => {
      const text = source.scenes[s.id];
      return text?.first_word && typeof text.word_count === "number" ? [{ id: s.id, first_word: text.first_word, word_count: text.word_count }] : [];
    });
}

const sourceCuts = (project: Project, source: LanguageVersion, chapterId: string): ParagraphCut[] =>
  chapterCuts(source.chapters[chapterId]?.paragraphs ?? [], sourceSpans(project, source, chapterId));

/**
 * Gives every scene of a translation the translated words of its parts, then the times of
 * those words. Returns the same project when nothing changes.
 */
export function fitScenes(project: Project): Project {
  const source = sourceVersion(project);
  if (!source) return project;
  const found = new Map<string, { first: Scene["first_word"] | null; words: string[]; paragraphs: Set<string> }>();
  for (const chapter of scriptOf(project).chapters) {
    const targets = new Map(chapter.paragraphs.map((p) => [p.id, p]));
    for (const cut of sourceCuts(project, source, chapter.id)) {
      if (!cut.words) continue;
      const target = targets.get(cut.id);
      const words = target ? paragraphWords(target.text) : [];
      const counts = pieceCounts(target?.pieces, cut.counts, words.length);
      let at = 0;
      cut.scenes.forEach((sceneId, j) => {
        const n = counts[j]!;
        if (sceneId) {
          const entry = found.get(sceneId) ?? { first: null, words: [], paragraphs: new Set<string>() };
          if (n > 0) {
            entry.first ??= { paragraph_id: cut.id, index: at };
            entry.words.push(...words.slice(at, at + n));
            entry.paragraphs.add(cut.id);
          }
          found.set(sceneId, entry);
        }
        at += n;
      });
    }
  }
  let changed = false;
  const scenes = scenesOf(project).map((s) => {
    const entry = found.get(s.id);
    const next: Scene = entry?.first
      ? { ...s, text: entry.words.join(" "), first_word: entry.first, word_count: entry.words.length, paragraph_ids: [...entry.paragraphs] }
      : { ...s, text: "", word_count: 0 };
    if (next.text === s.text && next.word_count === s.word_count && next.first_word.paragraph_id === s.first_word.paragraph_id && next.first_word.index === s.first_word.index) {
      return s;
    }
    changed = true;
    return next;
  });
  const fitted = changed ? withScenes(project, () => scenes) : project;
  const retimed = retimeScenes(fitted);
  return retimed.changed ? withScenes(fitted, () => retimed.scenes) : fitted;
}

// -- translation jobs -------------------------------------------------------------------------

/**
 * The next chapter to translate: one at a time, so the glossary grows from chapter to chapter.
 * A failed chapter stops the translation until it is retried (the text model may be down).
 */
export function nextChapterToTranslate(project: Project): ScriptChapter | null {
  if (!project.translation || !sourceVersion(project)) return null;
  const chapters = scriptOf(project).chapters.filter((c) => c.translated === false);
  if (scriptOf(project).chapters.some((c) => c.job_id) || chapters.some((c) => c.error)) return null;
  return chapters[0] ?? null;
}

/** Chapters translated and to translate (those with words in the source). */
export function translationProgress(project: Project): { done: number; total: number; failed: number } {
  const chapters = scriptOf(project).chapters.filter((c) => c.translated !== undefined);
  return {
    done: chapters.filter((c) => c.translated).length,
    total: chapters.length,
    failed: chapters.filter((c) => c.error && !c.translated).length,
  };
}

/** True while chapters or texts of the open version are being translated. */
export const isTranslating = (project: Project): boolean =>
  !!project.translation &&
  (!!project.translation.texts_job_id ||
    !!project.translation.graphics_job_id ||
    scriptOf(project).chapters.some((c) => c.job_id || (c.translated === false && !c.error)));

/** Params of script.translate for a chapter, or null when it has nothing to translate. */
export function chapterRequest(project: Project, chapter: ScriptChapter): Record<string, unknown> | null {
  const source = sourceVersion(project);
  const translation = project.translation;
  if (!source || !translation) return null;
  const items = sourceCuts(project, source, chapter.id)
    .filter((c) => c.words > 0)
    .map((c) => ({ id: c.id, parts: splitAtWords(c.text, c.starts) }));
  if (!items.length) return null;
  return {
    source_language: translation.from,
    language: project.language,
    kind: "chapter",
    context: source.title,
    title: source.chapters[chapter.id]?.title ?? "",
    glossary: translation.glossary.slice(0, MAX_GLOSSARY),
    items,
  };
}

/** Params of script.translate for the video title. */
export function titleRequest(project: Project): Record<string, unknown> | null {
  const source = sourceVersion(project);
  const translation = project.translation;
  if (!source || !translation || !source.title.trim()) return null;
  return {
    source_language: translation.from,
    language: project.language,
    kind: "texts",
    context: source.title,
    glossary: translation.glossary.slice(0, MAX_GLOSSARY),
    items: [{ id: "title", parts: [source.title] }],
  };
}

/** A chapter that has nothing to translate gets the source's paragraphs as they are. */
export function copyChapter(project: Project, chapterId: string): Project {
  const source = sourceVersion(project);
  const paragraphs = (source?.chapters[chapterId]?.paragraphs ?? []).map((p) => ({ id: p.id, text: p.text, stale: false }));
  const title = source?.chapters[chapterId]?.title;
  return withScript(project, (s) => ({
    chapters: s.chapters.map((c) => (c.id === chapterId ? { ...c, title: title ?? c.title, paragraphs, translated: true, job_id: null, error: null } : c)),
  }));
}

export const markChapterJob = (project: Project, chapterId: string, jobId: string): Project =>
  withScript(project, (s) => ({ chapters: s.chapters.map((c) => (c.id === chapterId ? { ...c, job_id: jobId, error: null } : c)) }));

export const withTranslation = (project: Project, change: (t: Translation) => Translation): Project =>
  project.translation ? { ...project, translation: change(project.translation) } : project;

/** Chapters to translate again (all when `ids` is null); their voice-over becomes stale. */
export function retranslate(project: Project, ids: string[] | null): Project {
  const set = ids && new Set(ids);
  const next = withScript(project, (s) => ({
    chapters: s.chapters.map((c) => (c.translated !== undefined && (!set || set.has(c.id)) ? { ...c, translated: false, job_id: null, error: null } : c)),
  }));
  return ids ? next : withTranslation(next, (t) => ({ ...t, title_done: false, texts_error: null }));
}

/** Terms of the glossary with new ones added; a term already there keeps its translation. */
export function mergeGlossary(glossary: GlossaryTerm[], terms: GlossaryTerm[]): GlossaryTerm[] {
  const known = new Set(glossary.map((t) => t.source.toLowerCase()));
  const added = terms.filter((t) => t.source && t.target && !known.has(t.source.toLowerCase()) && known.add(t.source.toLowerCase()));
  return [...glossary, ...added].slice(0, MAX_GLOSSARY);
}

const failure = (job: Job): string => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

interface TranslatedItem {
  id: string;
  parts: string[];
}

function translatedParagraphs(project: Project, chapterId: string, items: TranslatedItem[]): Paragraph[] {
  const source = sourceVersion(project);
  if (!source) return [];
  const byId = new Map(items.map((i) => [i.id, i.parts]));
  return sourceCuts(project, source, chapterId).map((cut) => {
    const parts = byId.get(cut.id);
    if (!parts) return { id: cut.id, text: cut.text, stale: false };
    const text = parts.filter(Boolean).join(" ");
    const sizes = parts.map((p) => paragraphWords(p).length);
    const exact = parts.length === cut.counts.length && sizes.every((n) => n > 0);
    return { id: cut.id, text, stale: false, pieces: exact ? sizes : rescale(cut.counts, paragraphWords(text).length) };
  });
}

/** Applies a finished script.translate job of the open version; null when it is not one. */
export function applyTranslateJob(project: Project, job: Job): Project | null {
  const translation = project.translation;
  if (!translation || !["done", "failed", "cancelled"].includes(job.status)) return null;
  const ok = job.status === "done" && job.result !== null;
  const result = (job.result ?? {}) as { title?: string; items?: TranslatedItem[]; terms?: GlossaryTerm[] };
  const glossary = (p: Project) => (ok ? withTranslation(p, (t) => ({ ...t, glossary: mergeGlossary(t.glossary, result.terms ?? []) })) : p);

  if (translation.graphics_job_id === job.id) {
    const next = withTranslation(project, (t) => ({ ...t, graphics_job_id: null, graphics_ids: [], graphics_error: ok ? null : failure(job) }));
    return ok ? glossary(withGraphicTexts(next, translation.graphics_ids ?? [], result.items ?? [])) : next;
  }

  if (translation.texts_job_id === job.id) {
    const title = (result.items ?? []).find((i) => i.id === "title")?.parts.join(" ").trim().slice(0, MAX_TITLE);
    const next = withTranslation(project, (t) => ({
      ...t,
      texts_job_id: null,
      texts_error: ok ? null : failure(job),
      title_done: ok || t.title_done,
    }));
    return glossary(ok && title ? { ...next, title } : next);
  }

  const chapter = scriptOf(project).chapters.find((c) => c.job_id === job.id);
  if (!chapter) return null;
  if (!ok) {
    return withScript(project, (s) => ({ chapters: s.chapters.map((c) => (c.id === chapter.id ? { ...c, job_id: null, error: failure(job) } : c)) }));
  }
  const paragraphs = translatedParagraphs(project, chapter.id, result.items ?? []);
  const next = withScript(project, (s) => ({
    chapters: s.chapters.map((c) =>
      c.id === chapter.id ? { ...c, title: result.title?.trim() || c.title, paragraphs, translated: true, job_id: null, error: null } : c,
    ),
  }));
  return fitScenes(glossary(next));
}

/** Jobs of the open version's translation (chapter jobs are in ScriptChapter.job_id). */
export const translationJobIds = (project: Project): string[] =>
  [project.translation?.texts_job_id, project.translation?.graphics_job_id].filter((id): id is string => !!id);

// -- texts of graphics ----------------------------------------------------------------------------

/** Clips of graphics whose texts one script.translate job carries. */
export const GRAPHICS_BATCH = 40;
/** Parameter kinds that are words on screen; places, shapes and choices stay as they are. */
const TEXT_KINDS = new Set(["text", "multiline"]);
/** Ids script.translate accepts as item ids. */
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The texts of a graphic to translate (the keys of its non-empty text parameters), or null. */
export function graphicTexts(clip: Clip): { keys: string[]; parts: string[] } | null {
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl || !ITEM_ID.test(clip.id)) return null;
  const keys = tpl.params.filter((p) => TEXT_KINDS.has(p.kind) && typeof clip.params?.[p.key] === "string" && (clip.params[p.key] as string).trim()).map((p) => p.key);
  return keys.length ? { keys, parts: keys.map((k) => clip.params[k] as string) } : null;
}

const marked = (clip: Clip): boolean => typeof clip.params?.translate_from === "string";

/** Graphics of the open version whose texts are still in the source language. */
export const untranslatedGraphics = (project: Project): Clip[] =>
  project.timeline.tracks.filter((t) => t.kind === "graphics" && !t.locked).flatMap((t) => t.clips.filter((c) => marked(c) && graphicTexts(c)));

/** True when the texts of graphics should be sent now: after the chapters, one job at a time. */
export function graphicsWanted(project: Project): boolean {
  const t = project.translation;
  if (!t || t.graphics_job_id || t.graphics_error || t.texts_job_id || !sourceVersion(project)) return false;
  if (scriptOf(project).chapters.some((c) => c.translated === false || c.job_id)) return false;
  return untranslatedGraphics(project).length > 0;
}

/** Params of script.translate for the next texts of graphics, with the clips they carry. */
export function graphicsRequest(project: Project): { ids: string[]; params: Record<string, unknown> } | null {
  const source = sourceVersion(project);
  const translation = project.translation;
  const clips = untranslatedGraphics(project).slice(0, GRAPHICS_BATCH);
  if (!source || !translation || !clips.length) return null;
  return {
    ids: clips.map((c) => c.id),
    params: {
      source_language: translation.from,
      language: project.language,
      kind: "texts",
      context: source.title,
      glossary: translation.glossary.slice(0, MAX_GLOSSARY),
      items: clips.map((c) => ({ id: c.id, parts: graphicTexts(c)!.parts })),
    },
  };
}

export const markGraphicsJob = (project: Project, ids: string[], jobId: string): Project =>
  withTranslation(project, (t) => ({ ...t, graphics_job_id: jobId, graphics_ids: ids, graphics_error: null }));

/**
 * Puts translated texts into the graphics `ids`; every one of them loses its mark, so a text the
 * model left out keeps the source's words instead of being asked for again and again.
 */
export function withGraphicTexts(project: Project, ids: string[], items: TranslatedItem[]): Project {
  const wanted = new Set(ids);
  const found = new Map(items.map((i) => [i.id, i.parts]));
  let changed = false;
  const tracks = project.timeline.tracks.map((track) => {
    if (track.kind !== "graphics" || track.locked || !track.clips.some((c) => wanted.has(c.id) && marked(c))) return track;
    const clips = track.clips.map((clip) => {
      if (!wanted.has(clip.id) || !marked(clip)) return clip;
      changed = true;
      const params = { ...clip.params };
      delete params.translate_from;
      const texts = graphicTexts(clip);
      const parts = found.get(clip.id);
      const tpl = TEMPLATES[clip.template_id ?? ""];
      if (texts && tpl && parts && parts.length === texts.keys.length) {
        texts.keys.forEach((key, i) => {
          const max = tpl.params.find((p) => p.key === key)?.max ?? 0;
          const text = parts[i]!.trim();
          if (text) params[key] = text.slice(0, max);
        });
      }
      return { ...clip, params };
    });
    return { ...track, clips };
  });
  return changed ? { ...project, timeline: { ...project.timeline, tracks } } : project;
}
