// The pace map (docs/pipeline.md#карта-темпа, ADR 0057): places of the timeline that may lose
// the viewer. It is computed from the project alone, so it works the same in the app and in
// the web version, and it is recomputed on every change (a 60-minute project takes a few ms).

import type { Clip, Language, MediaAsset, Project, Script, Timeline, Track } from "../engine/types";
import { bodySpan } from "./bookends";
import { clipEnd } from "./compositor";
import { finish } from "./edit";
import { stripMarkup } from "./voice";
import { DEFAULT_LONG_SHOT_S, longShotUs } from "./genres";
import { countWords, narrationOf, narrationRate, scriptOf } from "./wizard";

export type PaceIssueKind = "long_shot" | "dense_speech" | "silence" | "no_accents" | "no_hook";

export interface PaceIssue {
  /** Stable for the same problem in the same place: the list keeps its selection. */
  id: string;
  kind: PaceIssueKind;
  start_us: number;
  end_us: number;
  /** long_shot: the main picture on screen; dense_speech: none. */
  clip_id: string | null;
  /** no_accents: the chapter's title. */
  label: string;
  /** dense_speech: words per minute at the densest place; the target is `target`. */
  wpm: number;
  target: number;
}

/** A picture that stays this long without a cut is a problem (unless the genre says otherwise). */
export const LONG_SHOT_US = DEFAULT_LONG_SHOT_S * 1_000_000;
/** Speech this much above the pace of the template is too dense. */
export const DENSE_RATIO = 1.2;
/** Speech density is measured over windows this long, moved by `DENSITY_STEP_US`. */
export const DENSITY_WINDOW_US = 20_000_000;
const DENSITY_STEP_US = 5_000_000;
/** A pause of the voice this long, with no other sound, is a problem. */
export const SILENCE_US = 4_000_000;
/** The hook must come within this time from the start. */
export const HOOK_US = 30_000_000;
/** Chapters shorter than this are not checked for accents. */
const MIN_CHAPTER_US = 20_000_000;

const PICTURE = new Set(["main_video", "overlay_video", "graphics"]);
const SOUND = new Set(["music", "sfx"]);

const visible = (track: Track) => !track.hidden && !track.muted;

/** Merges overlapping or touching ranges. */
function union(ranges: [number, number][]): [number, number][] {
  const sorted = ranges.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const covered = (ranges: [number, number][], from: number, to: number): boolean =>
  ranges.some(([a, b]) => a <= from && b >= to);

function longShots(timeline: Timeline, assets: Project["assets"], limitUs: number): PaceIssue[] {
  const main = timeline.tracks.find((t) => t.kind === "main_video" && !t.hidden);
  if (!main?.clips.length) return [];
  const points = new Set<number>();
  for (const track of timeline.tracks) {
    if (!PICTURE.has(track.kind) || track.hidden) continue;
    for (const clip of track.clips) {
      points.add(clip.start_us);
      points.add(clipEnd(clip));
    }
  }
  const sorted = [...points].sort((a, b) => a - b);
  const from = main.clips[0]!.start_us;
  const to = Math.max(...main.clips.map(clipEnd));
  const issues: PaceIssue[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    if (b - a <= limitUs || a < from || b > to) continue;
    const mid = (a + b) / 2;
    const clip = main.clips.find((c) => c.start_us <= mid && clipEnd(c) >= mid) ?? null;
    if (!clip) continue;
    // Footage moves by itself (and parallax clips are videos too).
    const asset = clip.asset_id ? (assets[clip.asset_id] as MediaAsset | undefined) : undefined;
    if (asset?.kind === "video") continue;
    issues.push({ id: `long_shot:${clip.id}:${a}`, kind: "long_shot", start_us: a, end_us: b, clip_id: clip.id, label: "", wpm: 0, target: 0 });
  }
  return issues;
}

/** Words of each voice-over audio asset, by asset id. */
function wordsByAsset(script: Script): Map<string, number> {
  const out = new Map<string, number>();
  for (const chapter of script.chapters) {
    for (const paragraph of chapter.paragraphs) {
      for (const segment of paragraph.audio?.segments ?? []) {
        if (segment.asset_id) out.set(segment.asset_id, segment.words?.length || countWords(stripMarkup(segment.text)));
      }
    }
  }
  return out;
}

interface Spoken {
  start: number;
  end: number;
  words: number;
}

function spokenParts(timeline: Timeline, assets: Project["assets"], words: Map<string, number>): Spoken[] {
  const out: Spoken[] = [];
  for (const track of timeline.tracks) {
    if (track.kind !== "voice" || !visible(track)) continue;
    for (const clip of track.clips) {
      const n = clip.asset_id ? words.get(clip.asset_id) : undefined;
      if (!n) continue;
      // A trimmed clip keeps its share of the words.
      const full = (assets[clip.asset_id!] as { duration_us?: number } | undefined)?.duration_us || clip.out_us - clip.in_us;
      const share = Math.min(1, (clip.out_us - clip.in_us) / Math.max(1, full));
      out.push({ start: clip.start_us, end: clipEnd(clip), words: n * share });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function denseSpeech(spoken: Spoken[], target: number): PaceIssue[] {
  if (!spoken.length) return [];
  const from = spoken[0]!.start;
  const to = Math.max(...spoken.map((s) => s.end));
  const limit = target * DENSE_RATIO;
  const flagged: { start: number; end: number; wpm: number }[] = [];
  let first = 0;
  for (let w = from; w + DENSITY_WINDOW_US <= to; w += DENSITY_STEP_US) {
    const we = w + DENSITY_WINDOW_US;
    while (first < spoken.length && spoken[first]!.end <= w) first++;
    let words = 0;
    for (let i = first; i < spoken.length && spoken[i]!.start < we; i++) {
      const s = spoken[i]!;
      const overlap = Math.min(s.end, we) - Math.max(s.start, w);
      if (overlap > 0) words += (s.words * overlap) / Math.max(1, s.end - s.start);
    }
    const wpm = (words / DENSITY_WINDOW_US) * 60e6;
    if (wpm <= limit) continue;
    const last = flagged[flagged.length - 1];
    if (last && w <= last.end) {
      last.end = we;
      last.wpm = Math.max(last.wpm, wpm);
    } else flagged.push({ start: w, end: we, wpm });
  }
  return flagged.map((f) => ({
    id: `dense_speech:${f.start}`,
    kind: "dense_speech",
    start_us: f.start,
    end_us: f.end,
    clip_id: null,
    label: "",
    wpm: Math.round(f.wpm),
    target,
  }));
}

function silences(timeline: Timeline, spoken: Spoken[]): PaceIssue[] {
  const voice = union(spoken.map((s) => [s.start, s.end]));
  const sound = union(
    timeline.tracks.filter((t) => SOUND.has(t.kind) && visible(t)).flatMap((t) => t.clips.map((c): [number, number] => [c.start_us, clipEnd(c)])),
  );
  const issues: PaceIssue[] = [];
  for (let i = 1; i < voice.length; i++) {
    const a = voice[i - 1]![1];
    const b = voice[i]![0];
    if (b - a <= SILENCE_US || covered(sound, a, b)) continue;
    issues.push({ id: `silence:${a}`, kind: "silence", start_us: a, end_us: b, clip_id: null, label: "", wpm: 0, target: 0 });
  }
  return issues;
}

function chaptersWithoutAccents(timeline: Timeline): PaceIssue[] {
  const chapters = timeline.markers.filter((m) => m.kind === "chapter").sort((a, b) => a.at_us - b.at_us);
  const accents = timeline.tracks
    // Atmosphere layers (ADR 0103) are no accents: they only tint the picture.
    .filter((t) => (t.kind === "graphics" || t.kind === "overlay_video") && !t.hidden && t.params?.atmosphere !== true)
    .flatMap((t) => t.clips.map((c): [number, number] => [c.start_us, clipEnd(c)]));
  return chapters.flatMap((marker, i) => {
    const start = marker.at_us;
    const end = chapters[i + 1]?.at_us ?? bodySpan(timeline).endUs;
    if (end - start < MIN_CHAPTER_US || accents.some(([a, b]) => a < end && b > start)) return [];
    return [{ id: `no_accents:${marker.id}`, kind: "no_accents" as const, start_us: start, end_us: end, clip_id: null, label: marker.label, wpm: 0, target: 0 }];
  });
}

/** Words that open a hook: a question, a mystery, a contrast, a call to imagine. */
const HOOK_WORDS: Record<Language, string[]> = {
  en: ["imagine", "what if", "why", "how", "secret", "mystery", "never", "nobody", "no one", "but", "until", "strange", "truth", "lie", "disappeared", "vanished", "forgotten"],
  ru: ["представьте", "что если", "почему", "как ", "тайн", "загадк", "никогда", "никто", "но ", "однако", "странн", "правд", "ложь", "исчез", "забыт"],
  es: ["imagina", "qué pasaría", "por qué", "cómo", "secreto", "misterio", "nunca", "nadie", "pero", "hasta que", "extraño", "verdad", "mentira", "desapareci", "olvidad"],
  de: ["stell dir vor", "stellen sie sich vor", "was wäre", "warum", "wie ", "geheim", "rätsel", "niemals", "nie ", "niemand", "aber", "bis ", "seltsam", "wahrheit", "lüge", "verschwand", "vergessen"],
};

/** The script's opening, as many words as are spoken in `HOOK_US` at the template's pace. */
export function opening(script: Script, wpm: number): string {
  const limit = Math.round((HOOK_US / 60e6) * wpm);
  const out: string[] = [];
  for (const chapter of script.chapters) {
    for (const paragraph of chapter.paragraphs) {
      for (const word of stripMarkup(paragraph.text).split(/\s+/).filter(Boolean)) {
        out.push(word);
        if (out.length >= limit) return out.join(" ");
      }
    }
  }
  return out.join(" ");
}

/** A heuristic: the opening asks, exclaims, names a number or uses a word of a hook. */
export function hasHook(text: string, language: Language): boolean {
  if (/[?!¿¡]/.test(text) || /\d/.test(text)) return true;
  const lower = ` ${text.toLowerCase()} `;
  return HOOK_WORDS[language].some((w) => lower.includes(w.startsWith(" ") ? w : ` ${w}`));
}

function noHook(project: Project, wpm: number): PaceIssue[] {
  const text = opening(scriptOf(project), wpm);
  if (!text || hasHook(text, project.language)) return [];
  // The hook is in the narration, after the intro (ADR 0060).
  const start = bodySpan(project.timeline).startUs;
  const end = Math.min(start + HOOK_US, project.timeline.duration_us || start + HOOK_US);
  return [{ id: "no_hook", kind: "no_hook", start_us: start, end_us: end, clip_id: null, label: "", wpm: 0, target: 0 }];
}

/** Every problem of the project's timeline, in time order. */
export function paceIssues(project: Project): PaceIssue[] {
  const timeline = project.timeline;
  const narration = narrationOf(project);
  const target = narrationRate(narration);
  const spoken = spokenParts(timeline, project.assets, wordsByAsset(scriptOf(project)));
  return [
    ...noHook(project, target),
    ...longShots(timeline, project.assets, longShotUs(narration.genre, narration.shot_length)),
    ...denseSpeech(spoken, target),
    ...silences(timeline, spoken),
    ...chaptersWithoutAccents(timeline),
  ].sort((a, b) => a.start_us - b.start_us || a.kind.localeCompare(b.kind));
}

/** The issue under timeline time `t`, the shortest one when they overlap. */
export function issueAt(issues: PaceIssue[], t: number): PaceIssue | null {
  let best: PaceIssue | null = null;
  for (const issue of issues) {
    if (t < issue.start_us || t > issue.end_us) continue;
    if (!best || issue.end_us - issue.start_us < best.end_us - best.start_us) best = issue;
  }
  return best;
}

/** Pause kept when a silence is closed. */
export const KEPT_PAUSE_US = 1_000_000;

/** A clip without the timeline time [from, to): later clips come `to - from` earlier. */
function cutClip(clip: Clip, from: number, to: number): Clip | null {
  const len = to - from;
  const start = clip.start_us;
  const end = clipEnd(clip);
  if (end <= from) return clip;
  if (start >= to) return { ...clip, start_us: start - len };
  const keepHead = Math.max(0, from - start);
  const keepTail = Math.max(0, end - to);
  if (keepHead + keepTail < MIN_KEPT_US) return null;
  // The clip loses the cut time: from its end when it starts before the cut, else from its head.
  const out = keepHead
    ? { ...clip, out_us: clip.out_us - Math.round((end - start - keepHead - keepTail) * clip.speed) }
    : { ...clip, start_us: from, in_us: clip.in_us + Math.round((to - start) * clip.speed), transition_in: null };
  const length = keepHead + keepTail;
  return { ...out, fade_in_us: Math.min(out.fade_in_us, length), fade_out_us: Math.min(out.fade_out_us, length) };
}

const MIN_KEPT_US = 100_000;

/**
 * Closes a silence, leaving a short pause: the time is cut out of every unlocked track. A
 * picture or music spanning the silence gets shorter, clips inside it go away, everything
 * after it (markers too) comes earlier. Null when a locked track would fall out of step.
 */
export function closeSilence(timeline: Timeline, issue: PaceIssue): Timeline | null {
  const from = issue.start_us + KEPT_PAUSE_US / 2;
  const to = issue.end_us - KEPT_PAUSE_US / 2;
  if (to <= from) return null;
  const touches = (c: Clip) => clipEnd(c) > from;
  if (timeline.tracks.some((t) => t.locked && t.clips.some(touches))) return null;
  const tracks = timeline.tracks.map((t) =>
    t.locked ? t : { ...t, clips: t.clips.map((c) => cutClip(c, from, to)).filter((c): c is Clip => c !== null) },
  );
  const done = finish(timeline, tracks);
  if (!done) return null;
  const len = to - from;
  return { ...done, markers: done.markers.map((m) => (m.at_us >= to ? { ...m, at_us: m.at_us - len } : m.at_us > from ? { ...m, at_us: from } : m)) };
}

/** The voice-over clips of an issue's range: selected for a dense-speech fix. */
export function voiceClipsIn(timeline: Timeline, issue: PaceIssue): Clip[] {
  return timeline.tracks
    .filter((t) => t.kind === "voice")
    .flatMap((t) => t.clips.filter((c) => c.start_us < issue.end_us && clipEnd(c) > issue.start_us));
}
