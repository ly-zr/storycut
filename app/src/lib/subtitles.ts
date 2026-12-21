// Subtitles (docs/timeline.md#субтитры, ADR 0016): cues made from the word timings of the
// voice-over, their style, their layout on the frame and how they are drawn. The render
// repeats the style, the layout and the drawing in Python (render/subtitles.py); what both
// compute is written to engine/tests/fixtures/subtitle_parity.json by subtitles.test.ts.

import type { Clip, Project, Script, Timeline, Track, VoiceSegment } from "../engine/types";
import sansUrl from "../assets/fonts/PTSans-Bold.ttf?url";
import serifUrl from "../assets/fonts/PTSerif-Bold.ttf?url";
import robotoUrl from "../assets/fonts/Roboto-Bold.ttf?url";
import montserratUrl from "../assets/fonts/Montserrat-Bold.ttf?url";
import notoUrl from "../assets/fonts/NotoSans-Bold.ttf?url";
import openSansUrl from "../assets/fonts/OpenSans-Bold.ttf?url";
import { clipEnd, clipsAt, fadeAt, sourceTime } from "./compositor";
import { finish } from "./edit";
import {
  balanceLines,
  isSubtitle,
  linesOf,
  spreadWords,
  SUBTITLE_TEMPLATE,
  subtitleParams,
  withText,
  wordsOf,
  type SubtitleWord,
} from "./subtitleText";

// -- style ------------------------------------------------------------------------------------

export type SubtitleFont = "sans" | "serif" | "roboto" | "montserrat" | "noto" | "opensans";

/** Fonts of the subtitles, with the name the font picker shows (all cover en, ru, es, de). */
export const SUBTITLE_FONTS: { id: SubtitleFont; name: string }[] = [
  { id: "sans", name: "PT Sans" },
  { id: "serif", name: "PT Serif" },
  { id: "roboto", name: "Roboto" },
  { id: "montserrat", name: "Montserrat" },
  { id: "noto", name: "Noto Sans" },
  { id: "opensans", name: "Open Sans" },
];
export type SubtitlePosition = "bottom" | "middle" | "top";

export interface SubtitleStyle {
  /** The preset the style came from, or "custom" once a field was changed. */
  preset: string;
  font: SubtitleFont;
  /** Letter size: the font size as a share of the frame height. */
  size: number;
  color: string;
  /** Outline width as a share of the font size; 0 = none. */
  outline: number;
  outline_color: string;
  /** A plate behind every line. */
  box: boolean;
  box_color: string;
  box_opacity: number;
  position: SubtitlePosition;
  /** Distance from the frame edge (bottom or top) as a share of the frame height. */
  margin: number;
  /** Karaoke: the word being spoken gets `highlight_color`. */
  highlight: boolean;
  highlight_color: string;
  uppercase: boolean;
  /** Longest line when cues are made from the voice-over, in characters. */
  max_chars: number;
}

export const DEFAULT_STYLE: SubtitleStyle = {
  preset: "classic",
  font: "sans",
  size: 0.055,
  color: "#ffffff",
  outline: 0.08,
  outline_color: "#000000",
  box: false,
  box_color: "#000000",
  box_opacity: 0.6,
  position: "bottom",
  margin: 0.07,
  highlight: false,
  highlight_color: "#ffd23f",
  uppercase: false,
  max_chars: 42,
};

export const SUBTITLE_PRESETS: Record<string, Partial<SubtitleStyle>> = {
  classic: {},
  boxed: { outline: 0, box: true, box_opacity: 0.6 },
  yellow: { color: "#ffe14d", outline: 0.09 },
  karaoke: { size: 0.06, outline: 0.1, highlight: true, highlight_color: "#ffd23f" },
  documentary: { font: "serif", size: 0.05, outline: 0.06, margin: 0.08 },
  bold: { size: 0.065, outline: 0.12, uppercase: true, highlight: true, highlight_color: "#4fc3ff", max_chars: 32 },
  // Shorts (ADR 0087): 1–3 big words above the bottom, clear of YouTube's buttons.
  shorts: { size: 0.042, outline: 0.13, uppercase: true, highlight: true, highlight_color: "#ffd23f", max_chars: 16, margin: 0.27 },
};
export const PRESET_NAMES = Object.keys(SUBTITLE_PRESETS);

/** Ranges of the numeric fields: [min, max]. */
export const STYLE_LIMITS = {
  size: [0.02, 0.12],
  outline: [0, 0.25],
  box_opacity: [0, 1],
  margin: [0, 0.4],
  max_chars: [16, 80],
} as const;

const COLOR = /^#[0-9a-f]{6}$/;

/** A valid style from whatever the project holds: unknown fields dropped, numbers clamped. */
export function normalizeStyle(raw: unknown): SubtitleStyle {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (key: keyof typeof STYLE_LIMITS): number => {
    const v = o[key];
    const [lo, hi] = STYLE_LIMITS[key];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : (DEFAULT_STYLE[key] as number);
  };
  const color = (key: "color" | "outline_color" | "box_color" | "highlight_color"): string => {
    const v = typeof o[key] === "string" ? (o[key] as string).toLowerCase() : "";
    return COLOR.test(v) ? v : DEFAULT_STYLE[key];
  };
  const flag = (key: "box" | "highlight" | "uppercase"): boolean => (typeof o[key] === "boolean" ? (o[key] as boolean) : DEFAULT_STYLE[key]);
  return {
    preset: typeof o.preset === "string" && (o.preset in SUBTITLE_PRESETS || o.preset === "custom") ? o.preset : DEFAULT_STYLE.preset,
    font: SUBTITLE_FONTS.some((f) => f.id === o.font) ? (o.font as SubtitleFont) : "sans",
    size: num("size"),
    color: color("color"),
    outline: num("outline"),
    outline_color: color("outline_color"),
    box: flag("box"),
    box_color: color("box_color"),
    box_opacity: num("box_opacity"),
    position: o.position === "top" || o.position === "middle" ? o.position : "bottom",
    margin: num("margin"),
    highlight: flag("highlight"),
    highlight_color: color("highlight_color"),
    uppercase: flag("uppercase"),
    max_chars: Math.round(num("max_chars")),
  };
}

export const presetStyle = (name: string): SubtitleStyle =>
  normalizeStyle({ ...DEFAULT_STYLE, ...(SUBTITLE_PRESETS[name] ?? {}), preset: name });

export const subtitleTrack = (timeline: Timeline): Track | undefined => timeline.tracks.find((t) => t.kind === "subtitles");

export const styleOf = (track: Track | undefined): SubtitleStyle => normalizeStyle(track?.params?.style);

// -- cues from the voice-over -----------------------------------------------------------------

/** A silence this long ends a cue. */
const PAUSE_US = 700_000;
/** Cue limits, and how long a cue stays after its last word. */
const MAX_CUE_US = 6_000_000;
const MIN_CUE_US = 1_000_000;
const HOLD_US = 400_000;
/** Shortest gap between cues, so they do not merge into one. */
const GAP_US = 80_000;
/** A sentence end closes a cue that has at least this many characters. */
const MIN_SENTENCE_CHARS = 12;
const SENTENCE_END = /[.!?…]["»”’')\]]*$/u;
const CLAUSE_END = /[,;:—–]["»”’')\]]*$/u;

export interface Cue {
  start_us: number;
  end_us: number;
  /** Text with "\n" between lines. */
  text: string;
  /** Words on the timeline. */
  words: SubtitleWord[];
}

const joinedLength = (words: SubtitleWord[]) => words.reduce((n, w) => n + w.text.length, 0) + Math.max(0, words.length - 1);

/**
 * Groups timed words into cues of at most two lines of `maxChars`: a cue ends at a pause, at
 * the end of a sentence, after a clause once it fills a line, or when it grows too long.
 */
export function buildCues(words: SubtitleWord[], maxChars: number): Cue[] {
  const groups: SubtitleWord[][] = [];
  let current: SubtitleWord[] = [];
  const flush = () => {
    if (current.length) groups.push(current);
    current = [];
  };
  for (const word of words) {
    if (current.length) {
      const last = current[current.length - 1]!;
      const longer = joinedLength(current) + 1 + word.text.length;
      if (word.start_us - last.end_us >= PAUSE_US || longer > maxChars * 2 || word.end_us - current[0]!.start_us > MAX_CUE_US) flush();
    }
    current.push(word);
    const length = joinedLength(current);
    if ((SENTENCE_END.test(word.text) && length >= MIN_SENTENCE_CHARS) || (CLAUSE_END.test(word.text) && length > maxChars)) flush();
  }
  flush();
  return groups.map((group, i) => {
    const start = group[0]!.start_us;
    const lastEnd = group[group.length - 1]!.end_us;
    const next = groups[i + 1]?.[0]?.start_us ?? Infinity;
    let end = Math.max(lastEnd + HOLD_US, start + MIN_CUE_US);
    end = Math.min(end, next - GAP_US);
    end = Math.min(Math.max(end, lastEnd, start + 1), next);
    return { start_us: start, end_us: end, text: balanceLines(group.map((w) => w.text).join(" "), maxChars), words: group };
  });
}

export interface SpokenWords {
  words: SubtitleWord[];
  /** Voice fragments without word timings: their words were spread over the fragment. */
  estimated: number;
}

/** Voice fragments of the script by their audio asset. */
/** Words recognized in a voice clip's audio that has no script text (ADR 0126). */
export interface Transcript {
  text: string;
  duration_us: number;
  words: { text: string; start_us: number; end_us: number }[];
}

/** Transcripts kept on the subtitles track: params.transcripts[asset_id]. */
export function transcriptsOf(timeline: Timeline | undefined): Record<string, Transcript> {
  const found = timeline?.tracks ? subtitleTrack(timeline)?.params?.transcripts : undefined;
  return found && typeof found === "object" ? (found as Record<string, Transcript>) : {};
}

function segmentsByAsset(project: Project, timeline: Timeline = project.timeline): Map<string, VoiceSegment> {
  const segments = new Map<string, VoiceSegment>();
  // Recognized speech first: a voiced script fragment of the same asset wins below.
  for (const [asset, tr] of Object.entries(transcriptsOf(timeline))) {
    segments.set(asset, { id: `transcript_${asset}`, text: tr.text, asset_id: asset, duration_us: tr.duration_us, pause_after_us: 0, words: tr.words } as VoiceSegment);
  }
  for (const chapter of (project.script as Partial<Script>).chapters ?? []) {
    for (const paragraph of chapter.paragraphs ?? []) {
      for (const segment of paragraph.audio?.segments ?? []) if (segment.asset_id) segments.set(segment.asset_id, segment);
    }
  }
  return segments;
}

/** The words of one voice clip on the timeline; null when the clip plays no voiced fragment. */
function clipWords(clip: Clip, segments: Map<string, VoiceSegment>): { words: SubtitleWord[]; estimated: boolean } | null {
  const segment = clip.asset_id ? segments.get(clip.asset_id) : undefined;
  if (!segment) return null;
  const timings = segment.words?.length ? segment.words : spreadWords(wordsOf(segment.text), 0, segment.duration_us);
  const end = clipEnd(clip);
  const at = (us: number) => clip.start_us + Math.round((us - clip.in_us) / clip.speed);
  const words: SubtitleWord[] = [];
  for (const w of timings) {
    if (w.start_us < clip.in_us || w.start_us >= clip.out_us) continue;
    words.push({ text: w.text, start_us: at(w.start_us), end_us: Math.min(end, Math.max(at(w.start_us), at(w.end_us))) });
  }
  return { words, estimated: !segment.words?.length };
}

/** The words of the voice-over clips, on the timeline (in order). */
export function spokenWords(project: Project, voiceClips: Clip[]): SpokenWords {
  const segments = segmentsByAsset(project);
  const words: SubtitleWord[] = [];
  let estimated = 0;
  for (const clip of [...voiceClips].sort((a, b) => a.start_us - b.start_us)) {
    const found = clipWords(clip, segments);
    if (!found) continue;
    if (found.estimated) estimated++;
    words.push(...found.words);
  }
  return { words, estimated };
}

/** A subtitle clip showing a cue; its words are kept relative to the clip's start. */
export function cueClip(id: string, cue: Cue): Clip {
  return {
    id,
    asset_id: null,
    template_id: SUBTITLE_TEMPLATE,
    start_us: cue.start_us,
    in_us: 0,
    out_us: Math.max(1, cue.end_us - cue.start_us),
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {
      text: cue.text,
      words: cue.words.map((w) => ({ text: w.text, start_us: w.start_us - cue.start_us, end_us: w.end_us - cue.start_us })),
    },
  };
}

// -- binding to the voice (ADR 0123) ------------------------------------------------------------

/** What a cue remembers of the voice clip it was made from. */
export interface VoiceLink {
  /** Id of the voice clip. */
  clip: string;
  /** The clip's audio, window, speed and word timings when the cue was made. */
  key: string;
  /** The voice clip's start then: a move of the clip moves its cues by the difference. */
  start_us: number;
}

/** Everything about a voice clip that changes its words, except where it starts. */
function voiceKey(clip: Clip, segments: Map<string, VoiceSegment>): string {
  const words = (clip.asset_id && segments.get(clip.asset_id)?.words) || [];
  const last = words[words.length - 1];
  return [clip.asset_id ?? "", clip.in_us, clip.out_us, clip.speed, words.length, words[0]?.start_us ?? 0, last?.end_us ?? 0].join("|");
}

export function linkOf(clip: Clip): VoiceLink | null {
  const v = clip.params?.voice as Partial<VoiceLink> | undefined;
  return v && typeof v.clip === "string" && typeof v.key === "string" && typeof v.start_us === "number" ? (v as VoiceLink) : null;
}

/** Cues of one voice clip, bound to it; ids `subtitle_<voice clip>_<n>`, or from `id`. */
function boundCues(clip: Clip, segments: Map<string, VoiceSegment>, maxChars: number, id?: (i: number) => string): { clips: Clip[]; estimated: boolean } {
  const found = clipWords(clip, segments);
  if (!found) return { clips: [], estimated: false };
  const voice: VoiceLink = { clip: clip.id, key: voiceKey(clip, segments), start_us: clip.start_us };
  const clips = buildCues(found.words, maxChars).map((cue, i) => {
    const c = cueClip(id ? id(i) : `subtitle_${clip.id}_${i + 1}`, cue);
    return { ...c, params: { ...c.params, voice } };
  });
  return { clips, estimated: found.estimated };
}

/** A cue never runs into the next one (cues of two voice clips are built apart). */
function clampEnds(clips: Clip[]): Clip[] {
  const sorted = [...clips].sort((a, b) => a.start_us - b.start_us);
  return sorted.map((c, i) => {
    const next = sorted[i + 1];
    const room = next ? next.start_us - c.start_us : Infinity;
    const length = c.out_us - c.in_us;
    return room < length && room >= 1 ? { ...c, out_us: c.in_us + room } : c;
  });
}

/** Subtitle clips for the voice-over clips: what "Make subtitles" and the assembly put on the track. */
export function subtitleClips(project: Project, voiceClips: Clip[], maxChars: number, timeline: Timeline = project.timeline): { clips: Clip[]; estimated: number } {
  const segments = segmentsByAsset(project, timeline);
  const clips: Clip[] = [];
  let estimated = 0;
  for (const voice of [...voiceClips].sort((a, b) => a.start_us - b.start_us)) {
    const made = boundCues(voice, segments, maxChars, (i) => `subtitle_${clips.length + i + 1}`);
    if (made.estimated && made.clips.length) estimated++;
    clips.push(...made.clips);
  }
  return { clips: clampEnds(clips), estimated };
}

/**
 * Keeps the subtitles on their voice (ADR 0123): when a voice clip moves, its cues move with
 * it; when it is voiced again, trimmed, sped up or gets word timings, its cues are made anew
 * from the new words; cues of a removed voice clip go. Cues without a link (older projects,
 * added by hand) stay as they are. Returns the same timeline when nothing changes.
 */
export function syncSubtitles(project: Project, timeline: Timeline): Timeline {
  if (!timeline?.tracks) return timeline;
  const track = subtitleTrack(timeline);
  if (!track || track.locked || !track.clips.some((c) => linkOf(c))) return timeline;
  const voice = new Map(timeline.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const segments = segmentsByAsset(project, timeline);
  const maxChars = styleOf(track).max_chars;
  const groups = new Map<string, Clip[]>();
  const kept: Clip[] = [];
  for (const cue of track.clips) {
    const link = linkOf(cue);
    if (!link) kept.push(cue);
    else groups.set(link.clip, [...(groups.get(link.clip) ?? []), cue]);
  }
  let changed = false;
  for (const [id, cues] of groups) {
    const clip = voice.get(id);
    if (!clip) {
      changed = true;
      continue;
    }
    const link = linkOf(cues[0]!)!;
    if (link.key !== voiceKey(clip, segments)) {
      kept.push(...boundCues(clip, segments, maxChars).clips);
      changed = true;
    } else if (link.start_us !== clip.start_us) {
      const shift = clip.start_us - link.start_us;
      const moved: VoiceLink = { ...link, start_us: clip.start_us };
      kept.push(...cues.map((c) => ({ ...c, start_us: Math.max(0, c.start_us + shift), params: { ...c.params, voice: moved } })));
      changed = true;
    } else kept.push(...cues);
  }
  if (!changed) return timeline;
  const clips = clampEnds(kept);
  return finish(timeline, timeline.tracks.map((t) => (t === track ? { ...t, clips } : t))) ?? timeline;
}

export interface SubtitleReport {
  cues: number;
  estimated: number;
}

/**
 * Replaces the subtitles track with cues made from the voice track; null when the track is
 * locked or there is nothing spoken.
 */
export function generateSubtitles(project: Project, timeline = project.timeline): { timeline: Timeline; report: SubtitleReport } | null {
  const track = subtitleTrack(timeline);
  if (!track || track.locked) return null;
  const voice = timeline.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips);
  const { clips, estimated } = subtitleClips(project, voice, styleOf(track).max_chars, timeline);
  if (!clips.length) return null;
  const next = finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips } : t)),
  );
  return next && { timeline: next, report: { cues: clips.length, estimated } };
}

/** Why "Make subtitles" can make nothing, or what it needs first (ADR 0126). */
export type SubtitleProblem =
  | { kind: "noTrack" }
  | { kind: "locked" }
  | { kind: "noVoice" }
  | { kind: "silent" }
  | { kind: "transcribe"; items: { asset_id: string; path: string }[] };

/** Voice clips that have audio, but neither script words nor a transcript. */
export function untimedVoice(project: Project, timeline = project.timeline): { asset_id: string; path: string }[] {
  const segments = segmentsByAsset(project, timeline);
  const found = new Map<string, string>();
  for (const track of timeline.tracks) {
    if (track.kind !== "voice") continue;
    for (const clip of track.clips) {
      if (!clip.asset_id || segments.has(clip.asset_id) || found.has(clip.asset_id)) continue;
      const asset = project.assets?.[clip.asset_id] as { path?: unknown } | undefined;
      if (typeof asset?.path === "string" && asset.path) found.set(clip.asset_id, asset.path);
    }
  }
  return [...found].map(([asset_id, path]) => ({ asset_id, path }));
}

export function subtitleProblem(project: Project, timeline = project.timeline): SubtitleProblem | null {
  const track = subtitleTrack(timeline);
  if (!track) return { kind: "noTrack" };
  if (track.locked) return { kind: "locked" };
  const voice = timeline.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips);
  if (!voice.length) return { kind: "noVoice" };
  const items = untimedVoice(project, timeline);
  if (items.length) return { kind: "transcribe", items };
  if (!subtitleClips(project, voice, styleOf(track).max_chars, timeline).clips.length) return { kind: "silent" };
  return null;
}

/** Keeps recognized words of voice clips on the subtitles track (one undo step with the cues). */
export function withTranscripts(timeline: Timeline, add: Record<string, Transcript>): Timeline {
  const track = subtitleTrack(timeline);
  if (!track) return timeline;
  const transcripts = { ...transcriptsOf(timeline), ...add };
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, transcripts } } : t)) };
}

// -- editing ----------------------------------------------------------------------------------

/** Changes the style of the subtitles track (the preset becomes "custom" unless one is given). */
export function setSubtitleStyle(timeline: Timeline, patch: Partial<SubtitleStyle>): Timeline | null {
  const track = subtitleTrack(timeline);
  if (!track || track.locked) return null;
  const style = normalizeStyle({ ...styleOf(track), preset: "custom", ...patch });
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, style } } : t)) };
}

/** New text of a subtitle clip (see `withText` for what happens to the timings). */
export function setSubtitleText(timeline: Timeline, id: string, text: string): Timeline | null {
  if (!text.trim()) return null;
  let found = false;
  const tracks = timeline.tracks.map((t) => {
    if (t.locked || t.kind !== "subtitles") return t;
    return {
      ...t,
      clips: t.clips.map((c) => {
        if (c.id !== id || !isSubtitle(c)) return c;
        found = true;
        return withText(c, text);
      }),
    };
  });
  return found ? finish(timeline, tracks) : null;
}

// -- layout -----------------------------------------------------------------------------------

/** Width of `text` set at `px` pixels in the style's font. */
export type Measure = (text: string, px: number) => number;

export interface LineLayout {
  text: string;
  x: number;
  baseline: number;
  width: number;
  /** Words of the line: where each starts and how wide it is. */
  words: { text: string; x: number; width: number }[];
}

export interface CueLayout {
  fontPx: number;
  /** Outline width in pixels (on each side of the letters). */
  stroke: number;
  lines: LineLayout[];
  /** Plates behind the lines: [x, y, w, h]. */
  boxes: [number, number, number, number][];
}

/** Share of the frame width a line may take. */
const SAFE_WIDTH = 0.9;
const LINE_HEIGHT = 1.25;
const BOX_PAD_X = 0.4;
const BOX_PAD_Y = 0.15;
/** From the middle of a line to its baseline, in font sizes. */
const BASELINE = 0.35;

const shown = (text: string, style: SubtitleStyle) => (style.uppercase ? text.toUpperCase() : text);

/**
 * Where the lines of a cue go on a W×H frame: centred, stacked from the bottom margin (or
 * the top, or the middle); a line wider than the safe area makes the whole cue smaller.
 */
export function layoutCue(text: string, style: SubtitleStyle, W: number, H: number, measure: Measure): CueLayout | null {
  const lines = linesOf(shown(text, style));
  if (!lines.length) return null;
  let fontPx = Math.round(style.size * H);
  const padShare = style.box ? 2 * BOX_PAD_X : 0;
  const widest = Math.max(...lines.map((l) => measure(l, fontPx)));
  const need = widest + padShare * fontPx;
  if (need > W * SAFE_WIDTH) fontPx = Math.max(8, Math.floor((fontPx * W * SAFE_WIDTH) / need));
  const lineH = Math.round(fontPx * LINE_HEIGHT);
  const padX = style.box ? Math.round(fontPx * BOX_PAD_X) : 0;
  const padY = style.box ? Math.round(fontPx * BOX_PAD_Y) : 0;
  const blockH = lines.length * lineH + 2 * padY;
  const top =
    style.position === "top"
      ? Math.round(style.margin * H)
      : style.position === "middle"
        ? Math.round((H - blockH) / 2)
        : H - Math.round(style.margin * H) - blockH;
  const out: LineLayout[] = [];
  const boxes: CueLayout["boxes"] = [];
  lines.forEach((line, i) => {
    const width = measure(line, fontPx);
    const x = (W - width) / 2;
    const lineTop = top + padY + i * lineH;
    const words = wordsOf(line);
    let prefix = "";
    const placed = words.map((word, j) => {
      const at = x + (j ? measure(`${prefix} `, fontPx) : 0);
      prefix = j ? `${prefix} ${word}` : word;
      return { text: word, x: at, width: measure(word, fontPx) };
    });
    out.push({ text: line, x, baseline: lineTop + Math.round(lineH / 2 + fontPx * BASELINE), width, words: placed });
    if (style.box) {
      const y0 = lineTop - (i === 0 ? padY : 0);
      const y1 = lineTop + lineH + (i === lines.length - 1 ? padY : 0);
      boxes.push([x - padX, y0, width + 2 * padX, y1 - y0]);
    }
  });
  return { fontPx, stroke: style.outline * fontPx, lines: out, boxes };
}

/** Index (over all lines) of the word being spoken at source time `sourceUs`; -1 before the first. */
export function spokenIndex(clip: Clip, sourceUs: number): number {
  const { text, words } = subtitleParams(clip);
  if (!words.length || words.length !== wordsOf(text).length) return -1;
  let found = -1;
  words.forEach((w, i) => {
    if (w.start_us <= sourceUs) found = i;
  });
  return found;
}

// -- drawing ----------------------------------------------------------------------------------

export const FONT_FAMILIES: Record<SubtitleFont, string> = {
  sans: "StoryCut Sans",
  serif: "StoryCut Serif",
  roboto: "StoryCut Roboto",
  montserrat: "StoryCut Montserrat",
  noto: "StoryCut Noto Sans",
  opensans: "StoryCut Open Sans",
};
const FONT_URLS: Record<SubtitleFont, string> = {
  sans: sansUrl,
  serif: serifUrl,
  roboto: robotoUrl,
  montserrat: montserratUrl,
  noto: notoUrl,
  opensans: openSansUrl,
};

let fontsLoading: Promise<void> | null = null;

/** Loads the subtitle fonts (the files the render uses too); resolves when they can be drawn. */
export function loadSubtitleFonts(): Promise<void> {
  if (!fontsLoading) {
    fontsLoading =
      typeof FontFace === "undefined" || typeof document === "undefined"
        ? Promise.resolve()
        : Promise.all(
            (Object.keys(FONT_URLS) as SubtitleFont[]).map(async (font) => {
              const face = new FontFace(FONT_FAMILIES[font], `url(${FONT_URLS[font]})`);
              document.fonts.add(await face.load());
            }),
          ).then(
            () => undefined,
            () => undefined, // the system font draws instead; the render still uses the file
          );
  }
  return fontsLoading;
}

const fontOf = (style: SubtitleStyle, px: number) => `${px}px "${FONT_FAMILIES[style.font]}", sans-serif`;

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function canvasMeasure(ctx: Ctx2D, style: SubtitleStyle): Measure {
  return (text, px) => {
    ctx.font = fontOf(style, px);
    return ctx.measureText(text).width;
  };
}

/** Draws one cue: plates, outline, letters, and the spoken word in the highlight colour. */
export function drawCue(ctx: Ctx2D, layout: CueLayout, style: SubtitleStyle, highlight: number, alpha: number): void {
  if (alpha <= 0) return;
  ctx.save();
  if (layout.boxes.length) {
    ctx.globalAlpha = alpha * style.box_opacity;
    ctx.fillStyle = style.box_color;
    for (const [x, y, w, h] of layout.boxes) ctx.fillRect(x, y, w, h);
  }
  ctx.globalAlpha = alpha;
  ctx.font = fontOf(style, layout.fontPx);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  let index = 0;
  for (const line of layout.lines) {
    if (layout.stroke > 0) {
      ctx.strokeStyle = style.outline_color;
      ctx.lineWidth = layout.stroke * 2;
      ctx.strokeText(line.text, line.x, line.baseline);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line.text, line.x, line.baseline);
    for (const word of line.words) {
      if (style.highlight && index === highlight) {
        ctx.fillStyle = style.highlight_color;
        ctx.fillText(word.text, word.x, line.baseline);
      }
      index++;
    }
  }
  ctx.restore();
}

/** The subtitles at timeline time `t` on a W×H canvas (nothing when the track is hidden). */
export function drawSubtitles(ctx: Ctx2D, timeline: Timeline, t: number, W: number, H: number): void {
  const track = subtitleTrack(timeline);
  if (!track || track.hidden) return;
  const style = styleOf(track);
  const measure = canvasMeasure(ctx, style);
  for (const clip of clipsAt(track.clips, t)) {
    if (!isSubtitle(clip)) continue;
    const layout = layoutCue(subtitleParams(clip).text, style, W, H, measure);
    if (layout) drawCue(ctx, layout, style, spokenIndex(clip, sourceTime(clip, t)), fadeAt(clip, t) * clip.opacity);
  }
}

/** True when the subtitles track shows something. */
export const hasSubtitles = (timeline: Timeline): boolean => {
  const track = subtitleTrack(timeline);
  return !!track && !track.hidden && track.clips.some(isSubtitle);
};

// -- SRT --------------------------------------------------------------------------------------

const srtTime = (us: number): string => {
  const ms = Math.round(us / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/** SRT of a subtitles track, kept while the track is unchanged (an hour has ~1000 cues). */
const srtCache = new WeakMap<Clip[], string>();

/** The subtitles track as an SRT file (also written by the render next to the video). */
export function toSrt(timeline: Timeline): string {
  const track = subtitleTrack(timeline)?.clips ?? [];
  const known = srtCache.get(track);
  if (known !== undefined) return known;
  const clips = track.filter(isSubtitle).sort((a, b) => a.start_us - b.start_us);
  let n = 0;
  let out = "";
  for (const clip of clips) {
    const lines = linesOf(subtitleParams(clip).text);
    if (!lines.length) continue;
    out += `${++n}\n${srtTime(clip.start_us)} --> ${srtTime(clipEnd(clip))}\n${lines.join("\n")}\n\n`;
  }
  srtCache.set(track, out);
  return out;
}
