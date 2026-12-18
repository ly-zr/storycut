import type { Paragraph, Project, ScriptChapter } from "../engine/types";
import { audioDurationUs } from "./voice";
import { countWords, isShort, narrationOf, narrationRate, newId, scriptOf, withScript } from "./wizard";

/**
 * "Extend to duration" (ADR 0091). After the voice-over the video may come out shorter than
 * planned (7:34 of 10:00). The missing time is laid out without touching the finale:
 * - a small shortfall: new paragraphs inside the middle chapters, in proportion to their length;
 * - a large one (over LARGE_SHARE): new chapters between existing ones, never after the last.
 * The plan is shown before anything is written; only the new paragraphs are voiced.
 */

/** Below this share of the planned length nothing is suggested (a few seconds do not matter). */
export const MIN_SHORT_SHARE = 0.05;
export const MIN_SHORT_S = 15;
/** Over this share of the planned length the time goes into new chapters. */
export const LARGE_SHARE = 0.2;
/** About this many words make a paragraph of the new text. */
export const WORDS_PER_PARAGRAPH = 90;
const MAX_NEW_CHAPTERS = 3;

export interface Shortfall {
  /** Planned and voiced length, in seconds. */
  targetS: number;
  voicedS: number;
  missingS: number;
  /** True when every paragraph has its voice-over: only then is the voiced length final. */
  complete: boolean;
}

export const targetSeconds = (project: Project): number => {
  const n = narrationOf(project);
  return isShort(n) ? (n.duration_s ?? 45) : n.duration_min * 60;
};

const voiced = (p: Paragraph) => !!p.audio && p.audio.source_text === p.text && p.audio.segments.length > 0 && p.audio.segments.every((s) => s.asset_id);

export function shortfall(project: Project): Shortfall {
  const paragraphs = scriptOf(project).chapters.flatMap((c) => c.paragraphs).filter((p) => p.text.trim());
  const voicedS = paragraphs.reduce((sum, p) => sum + (voiced(p) ? audioDurationUs(p.audio) : 0), 0) / 1_000_000;
  const targetS = targetSeconds(project);
  return {
    targetS,
    voicedS,
    missingS: Math.max(0, targetS - voicedS),
    complete: paragraphs.length > 0 && paragraphs.every(voiced),
  };
}

/** True when the finished voice-over is noticeably shorter than planned. */
export const needsExtension = (s: Shortfall): boolean =>
  s.complete && s.missingS >= MIN_SHORT_S && s.missingS >= s.targetS * MIN_SHORT_SHARE;

export type ExtendStep =
  | { kind: "paragraphs"; chapterId: string; chapterIndex: number; afterParagraphId: string | null; count: number; words: number }
  | { kind: "chapter"; afterChapterId: string; afterChapterIndex: number; words: number };

export interface ExtendPlan {
  missingWords: number;
  mode: "paragraphs" | "chapters";
  steps: ExtendStep[];
}

const chapterWords = (c: ScriptChapter) => c.paragraphs.reduce((n, p) => n + countWords(p.text), 0);

/** Chapters that may grow: all but the finale, and not the opening when there are three or more. */
export function middleChapters(chapters: ScriptChapter[]): number[] {
  const n = chapters.length;
  if (n <= 1) return n ? [0] : [];
  if (n === 2) return [0];
  return Array.from({ length: n - 2 }, (_, i) => i + 1);
}

/** The paragraph new text goes after: the middle of the chapter, never after its last paragraph in a one-chapter script. */
function insertionPoint(chapter: ScriptChapter, finale: boolean): string | null {
  const own = chapter.paragraphs.filter((p) => p.text.trim());
  if (!own.length) return null;
  const at = finale ? Math.max(0, Math.ceil(own.length / 2) - 1) : Math.max(0, Math.floor(own.length / 2));
  const index = Math.min(at, finale ? Math.max(0, own.length - 2) : own.length - 1);
  return own[index]!.id;
}

/** Where the missing time goes. Pure: the dialog shows it before any text is written. */
export function planExtension(project: Project, missingS = shortfall(project).missingS): ExtendPlan {
  const chapters = scriptOf(project).chapters;
  const rate = narrationRate(narrationOf(project));
  const missingWords = Math.round((missingS * rate) / 60);
  const share = missingS / Math.max(1, targetSeconds(project));
  if (!chapters.length || missingWords < 20) return { missingWords, mode: "paragraphs", steps: [] };

  if (share > LARGE_SHARE && chapters.length >= 2) {
    const average = Math.max(1, chapters.reduce((n, c) => n + chapterWords(c), 0) / chapters.length);
    const count = Math.min(MAX_NEW_CHAPTERS, chapters.length - 1, Math.max(1, Math.round(missingWords / average)));
    // Gaps after chapter i (never after the finale), spread evenly with the middle preferred.
    const gaps = chapters.length - 1;
    const picked = new Set<number>();
    for (let k = 0; k < count; k++) picked.add(Math.min(gaps - 1, Math.floor(((k + 0.5) * gaps) / count)));
    const order = [...picked].sort((a, b) => a - b);
    const each = Math.round(missingWords / order.length);
    return {
      missingWords,
      mode: "chapters",
      steps: order.map((i) => ({ kind: "chapter", afterChapterId: chapters[i]!.id, afterChapterIndex: i, words: each })),
    };
  }

  const middle = middleChapters(chapters).filter((i) => chapters[i]!.paragraphs.some((p) => p.text.trim()));
  const weights = middle.map((i) => Math.max(1, chapterWords(chapters[i]!)));
  const total = weights.reduce((a, b) => a + b, 0);
  // Too little for one paragraph per chapter: the longest chapters take it.
  const room = Math.max(1, Math.floor(missingWords / 40));
  const chosen = middle
    .map((index, k) => ({ index, weight: weights[k]! }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, room)
    .sort((a, b) => a.index - b.index);
  const chosenTotal = chosen.reduce((n, c) => n + c.weight, 0) || total;
  const steps: ExtendStep[] = chosen.map(({ index, weight }) => {
    const words = Math.max(40, Math.round((missingWords * weight) / chosenTotal));
    const chapter = chapters[index]!;
    return {
      kind: "paragraphs",
      chapterId: chapter.id,
      chapterIndex: index,
      afterParagraphId: insertionPoint(chapter, index === chapters.length - 1),
      count: Math.max(1, Math.round(words / WORDS_PER_PARAGRAPH)),
      words,
    };
  });
  return { missingWords, mode: "paragraphs", steps };
}

/** The text before and after an insertion, for the prompt. */
export function insertionContext(project: Project, step: ExtendStep): { before: string; after: string } {
  const chapters = scriptOf(project).chapters;
  if (step.kind === "chapter") {
    const a = chapters.find((c) => c.id === step.afterChapterId);
    const b = a ? chapters[chapters.indexOf(a) + 1] : undefined;
    return {
      before: a?.paragraphs.slice(-2).map((p) => p.text).join("\n\n") ?? "",
      after: b?.paragraphs.slice(0, 2).map((p) => p.text).join("\n\n") ?? "",
    };
  }
  const chapter = chapters.find((c) => c.id === step.chapterId);
  const own = chapter?.paragraphs ?? [];
  const at = step.afterParagraphId ? own.findIndex((p) => p.id === step.afterParagraphId) : -1;
  return {
    before: own.slice(Math.max(0, at - 1), at + 1).map((p) => p.text).join("\n\n"),
    after: own.slice(at + 1, at + 3).map((p) => p.text).join("\n\n"),
  };
}

/** The project with an answer of script.extend put in place; returns the ids of the new paragraphs. */
export function applyExtension(
  project: Project,
  step: ExtendStep,
  answer: { paragraphs: string[]; title?: string; beats?: string[] },
): { project: Project; paragraphIds: string[] } {
  const fresh: Paragraph[] = answer.paragraphs.map((text) => ({ id: newId(), text: text.trim(), stale: false })).filter((p) => p.text);
  const ids = fresh.map((p) => p.id);
  if (!fresh.length) return { project, paragraphIds: [] };
  const next = withScript(project, (script) => {
    const chapters = [...script.chapters];
    if (step.kind === "chapter") {
      const at = chapters.findIndex((c) => c.id === step.afterChapterId);
      // Never after the finale: an unknown chapter puts the new one before the last.
      const index = at >= 0 && at < chapters.length - 1 ? at + 1 : Math.max(0, chapters.length - 1);
      chapters.splice(index, 0, {
        id: newId(),
        title: answer.title?.trim() || "…",
        beats: answer.beats ?? [],
        paragraphs: fresh,
        job_id: null,
        error: null,
      });
      return { ...script, chapters };
    }
    return {
      ...script,
      chapters: chapters.map((c) => {
        if (c.id !== step.chapterId) return c;
        const paragraphs = [...c.paragraphs];
        const at = step.afterParagraphId ? paragraphs.findIndex((p) => p.id === step.afterParagraphId) : -1;
        // A paragraph that is gone: the new text goes before the chapter's last paragraph.
        const index = at >= 0 ? at + 1 : Math.max(0, paragraphs.length - 1);
        paragraphs.splice(index, 0, ...fresh);
        return { ...c, paragraphs };
      }),
    };
  });
  return { project: next, paragraphIds: ids };
}
