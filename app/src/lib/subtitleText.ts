// Text of subtitle clips (docs/timeline.md#субтитры, ADR 0016): words, line breaks, and the
// words' timings kept in `clip.params`. Shared by the subtitle module and the editing
// operations (a split divides a subtitle's words between the halves).

import type { Clip } from "../engine/types";

/** Template id of a subtitle clip on the subtitles track. */
export const SUBTITLE_TEMPLATE = "subtitle";

/** A word of a subtitle, its times in the clip's source time (from `in_us`'s origin). */
export interface SubtitleWord {
  text: string;
  start_us: number;
  end_us: number;
}

export interface SubtitleParams {
  /** The text as shown; "\n" separates lines. */
  text: string;
  /** Timings of the words of `text`, in order; empty when the text has none. */
  words: SubtitleWord[];
}

export const isSubtitle = (clip: Clip): boolean => clip.template_id === SUBTITLE_TEMPLATE;

/** Words of a text, as the subtitles count them (split by white space). */
export const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);

export function subtitleParams(clip: Clip): SubtitleParams {
  const text = typeof clip.params?.text === "string" ? clip.params.text : "";
  const raw = Array.isArray(clip.params?.words) ? (clip.params.words as unknown[]) : [];
  const words: SubtitleWord[] = [];
  for (const w of raw) {
    const o = w as Partial<SubtitleWord> | null;
    if (o && typeof o.text === "string" && typeof o.start_us === "number" && typeof o.end_us === "number") {
      words.push({ text: o.text, start_us: o.start_us, end_us: o.end_us });
    }
  }
  return { text, words };
}

/** Lines of a subtitle text: trimmed, empty ones dropped. */
export const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

const BREAK_AFTER = /[.!?…,;:]["»”’')\]]*$/u;

/**
 * Breaks a text into at most two lines of about `maxChars`: one line when it fits, otherwise
 * at the space that makes the longer line shortest, preferring a break after punctuation.
 */
export function balanceLines(text: string, maxChars: number): string {
  const words = wordsOf(text);
  const one = words.join(" ");
  if (one.length <= maxChars || words.length < 2) return one;
  let best = 1;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const left = words.slice(0, i).join(" ").length;
    const right = one.length - left - 1;
    // A break after punctuation is worth a few characters of imbalance.
    const score = Math.max(left, right) - (BREAK_AFTER.test(words[i - 1]!) ? 4 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return `${words.slice(0, best).join(" ")}\n${words.slice(best).join(" ")}`;
}

/** Longest line a balanced text may have, from the text's own longest line (≥ 16). */
export const lineLimitOf = (text: string): number => Math.max(16, ...linesOf(text).map((l) => l.length));

/** Spreads words over [start, end] in proportion to their letters. */
export function spreadWords(words: string[], startUs: number, endUs: number): SubtitleWord[] {
  const weights = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, "").length || 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, endUs - startUs);
  let at = startUs;
  return words.map((text, i) => {
    const next = i === words.length - 1 ? endUs : at + Math.round((span * weights[i]!) / total);
    const w = { text, start_us: at, end_us: next };
    at = next;
    return w;
  });
}

/**
 * New text for a subtitle clip: the same number of words keeps their timings (a typo fixed),
 * another number spreads the new words over the clip.
 */
export function withText(clip: Clip, text: string): Clip {
  const old = subtitleParams(clip);
  const words = wordsOf(text);
  const timed =
    words.length === old.words.length
      ? old.words.map((w, i) => ({ ...w, text: words[i]! }))
      : spreadWords(words, clip.in_us, clip.out_us);
  return { ...clip, params: { ...clip.params, text: text.trim(), words: timed } };
}

/**
 * The halves of a subtitle split at source time `cutUs`: words that start before the cut go
 * left, the rest right, and both texts are rebuilt from their words. Without timings both
 * halves keep the text.
 */
export function splitSubtitle(left: Clip, right: Clip, cutUs: number): [Clip, Clip] {
  const { text, words } = subtitleParams(left);
  if (!words.length || words.length !== wordsOf(text).length) return [left, right];
  const limit = lineLimitOf(text);
  const a = words.filter((w) => w.start_us < cutUs);
  const b = words.filter((w) => w.start_us >= cutUs);
  const textOf = (ws: SubtitleWord[]) => balanceLines(ws.map((w) => w.text).join(" "), limit);
  return [
    { ...left, params: { ...left.params, text: textOf(a), words: a } },
    { ...right, params: { ...right.params, text: textOf(b), words: b } },
  ];
}
