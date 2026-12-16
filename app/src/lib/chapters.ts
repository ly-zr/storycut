// How many chapters a long video gets (ADR 0096). Shared by the wizard and the web engine;
// engine/storycut_engine/pipeline/writing.py computes the same numbers.

import type { Narration } from "../engine/types";

export const MIN_CHAPTERS = 3;
export const MAX_CHAPTERS = 20;
export const CHAPTER_CHOICES = Array.from({ length: MAX_CHAPTERS - MIN_CHAPTERS + 1 }, (_, i) => MIN_CHAPTERS + i);

/** About one chapter per 3 minutes, or the count the user chose. Integer math only. */
export function chapterTarget(n: Narration): number {
  if (n.format === "short") return 1;
  if (n.chapters) return n.chapters;
  return Math.min(MAX_CHAPTERS, Math.max(MIN_CHAPTERS, Math.floor((n.duration_min + 4) / 3)));
}
