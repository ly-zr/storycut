// Shorts cut from a long video (ADR 0088). Each Short is a part of the long video's timeline
// made into its own 9:16 edit: the clips of that part, trimmed and moved to zero, the pictures
// on a blurred background (fit.ts), subtitles made anew in the Shorts style. Shorts live in
// project.shorts like language versions: the open Short's timeline, frame and export state are
// in the project, the long video's wait in `shorts.open`, so the editor, the preview and the
// export work on the open Short unchanged.
//
// The AI (shorts.pick, both engines) reads the scenes of the long video and picks moments that
// make sense on their own; a moment is a run of whole scenes, so a thought is never cut.

import type { Clip, Project, ShortCut, ShortsState, Timeline, Track } from "../engine/types";
import { narrationStartUs } from "./assembly";
import { clipEnd } from "./compositor";
import { splitClip } from "./edit";
import { FIT_BLUR } from "./fit";
import { isVertical } from "./frame";
import { SHORT_RESOLUTION } from "./shorts";
import { scenesOf } from "./storyboard";
import { generateSubtitles, presetStyle } from "./subtitles";
import { pendingJobIds } from "./wizard";

/** How many Shorts one search may ask for, and their length in seconds. */
export const MAX_PICKS = 10;
export const SHORT_LENGTHS = [30, 60] as const;
/** A moment may run this much past the asked length rather than cut a thought. */
export const OVERRUN = 1.25;
/** Shorter moments are not worth a Short. */
export const MIN_SHORT_US = 10_000_000;
/** A little air before the first word and after the last one. */
const LEAD_US = 150_000;
const TAIL_US = 400_000;
/** Music comes in and goes out softly at the edges of a Short. */
const MUSIC_FADE_IN_US = 300_000;
const MUSIC_FADE_OUT_US = 1_200_000;
/** Longest scene text sent to the AI. */
const MAX_SCENE_TEXT = 400;
const MAX_SCENES = 900;

export function shortsOf(project: Project): ShortsState {
  const s = project.shorts;
  return { ...(s ?? {}), items: Array.isArray(s?.items) ? s.items : [], open: s?.open ?? null };
}

export const withShorts = (project: Project, change: (s: ShortsState) => ShortsState): Project => ({ ...project, shorts: change(shortsOf(project)) });

/** The open Short, or null when the long video is open. */
export function openShort(project: Project): ShortCut | null {
  const s = shortsOf(project);
  return s.open ? (s.items.find((i) => i.id === s.open!.id) ?? null) : null;
}

export const isShortOpen = (project: Project): boolean => shortsOf(project).open !== null;

/** Shorts can be cut only from a long (16:9) video. */
export const canCutShorts = (project: Project): boolean => isShortOpen(project) || !isVertical(project.settings.resolution);

/** Switching between the long video and its Shorts waits until no job writes into the open one. */
export const canSwitch = (project: Project): boolean => pendingJobIds(project).length === 0 && !shortsOf(project).job_id;

// -- cutting ------------------------------------------------------------------------------------

/** True for a picture wider than tall (unknown sizes count as wide: they come from a 16:9 video). */
function isWide(project: Project, clip: Clip): boolean {
  const asset = project.assets[clip.asset_id ?? ""] as { width?: number | null; height?: number | null } | undefined;
  return !asset?.width || !asset?.height || asset.width >= asset.height;
}

/** The part `start..end` of a clip, moved so that `start` is zero; null when it is outside. */
export function trimClip(clip: Clip, start: number, end: number): Clip | null {
  if (clip.start_us >= end || clipEnd(clip) <= start) return null;
  let c = clip;
  if (c.start_us < start) c = splitClip(c, start, c.id)[1];
  if (clipEnd(c) > end) c = splitClip(c, end, c.id)[0];
  const out = { ...c, start_us: c.start_us - start };
  return out.start_us === 0 ? { ...out, transition_in: null } : out;
}

function musicEdges(clip: Clip, length: number): Clip {
  if (!clip.audio) return clip;
  const atStart = clip.start_us === 0;
  const atEnd = clipEnd(clip) >= length;
  const fit = (v: number) => Math.min(v, Math.round((clipEnd(clip) - clip.start_us) / 2));
  return {
    ...clip,
    audio: {
      ...clip.audio,
      fade_in_us: atStart ? fit(Math.max(clip.audio.fade_in_us, MUSIC_FADE_IN_US)) : clip.audio.fade_in_us,
      fade_out_us: atEnd ? fit(Math.max(clip.audio.fade_out_us, MUSIC_FADE_OUT_US)) : clip.audio.fade_out_us,
    },
  };
}

/**
 * The 9:16 edit of the part `start..end` of the long video's timeline: every track's clips
 * trimmed to it, wide pictures on a blurred background, music faded at the edges, subtitles
 * made anew in the Shorts style. Graphics keep their timing; the vertical frame lays them out.
 */
export function cutTimeline(project: Project, timeline: Timeline, start: number, end: number): Timeline {
  const length = end - start;
  const tracks: Track[] = timeline.tracks.map((track) => {
    let clips = track.clips.map((c) => trimClip(c, start, end)).filter((c): c is Clip => c !== null);
    if (track.kind === "main_video" || track.kind === "overlay_video") {
      clips = clips.map((c) => (c.asset_id && isWide(project, c) ? { ...c, params: { ...c.params, fit: FIT_BLUR } } : c));
    }
    if (track.kind === "music") clips = clips.map((c) => musicEdges(c, length));
    if (track.kind === "subtitles") return { ...track, clips: [], params: { ...track.params, style: presetStyle("shorts") } };
    return { ...track, clips };
  });
  const cut: Timeline = { duration_us: length, tracks, markers: [] };
  return generateSubtitles(project, cut)?.timeline ?? cut;
}

/** The long video's timeline, whichever version is open. */
export const longTimeline = (project: Project): Timeline => shortsOf(project).open?.timeline ?? project.timeline;

// -- the AI's picks -------------------------------------------------------------------------------

export interface ShortPick {
  first: number;
  last: number;
  title: string;
  description: string;
  hashtags: string[];
}

/** The scenes of the long video on its timeline, as the AI reads them. */
export function pickScenes(project: Project): { text: string; start_us: number; end_us: number }[] {
  const lead = narrationStartUs(project);
  return scenesOf(project)
    .filter((s) => s.end_us > s.start_us && s.text.trim())
    .slice(0, MAX_SCENES)
    .map((s) => ({ text: s.text.trim().slice(0, MAX_SCENE_TEXT), start_us: lead + s.start_us, end_us: lead + s.end_us }));
}

/** Params of shorts.pick, or null when the long video has no voiced scenes yet. */
export function pickRequest(project: Project, count: number, maxSeconds: number): Record<string, unknown> | null {
  if (isShortOpen(project) || isVertical(project.settings.resolution)) return null;
  const scenes = pickScenes(project);
  if (!scenes.length) return null;
  const brief = project.brief as { topic?: unknown; narration?: { genre?: string } };
  const taken = shortsOf(project).items.map((i) => ({ start_us: i.start_us, end_us: i.end_us }));
  return {
    language: project.language,
    title: project.title,
    topic: brief.topic ?? { title: project.title },
    genre: brief.narration?.genre ?? "documentary",
    count: Math.max(1, Math.min(MAX_PICKS, Math.round(count))),
    max_s: maxSeconds,
    scenes,
    taken,
  };
}

const overlap = (a: { start_us: number; end_us: number }, b: { start_us: number; end_us: number }): number =>
  Math.max(0, Math.min(a.end_us, b.end_us) - Math.max(a.start_us, b.start_us));

/**
 * The parts of the long video for the AI's picks: whole scenes, a little air at the edges, at
 * most OVERRUN × the asked length (scenes are dropped from the end), not too short, and not
 * mostly the same as a Short that is already there.
 */
export function pickRanges(project: Project, picks: ShortPick[], maxSeconds: number): (ShortPick & { start_us: number; end_us: number })[] {
  const scenes = pickScenes(project);
  const limit = maxSeconds * 1_000_000 * OVERRUN;
  const total = longTimeline(project).duration_us;
  const out: (ShortPick & { start_us: number; end_us: number })[] = [];
  const taken = shortsOf(project).items.map((i) => ({ start_us: i.start_us, end_us: i.end_us }));
  for (const pick of picks) {
    const first = Math.max(0, Math.min(pick.first, pick.last));
    let last = Math.min(scenes.length - 1, Math.max(pick.first, pick.last));
    if (!scenes[first] || last < first) continue;
    while (last > first && scenes[last]!.end_us - scenes[first]!.start_us > limit) last--;
    const start = Math.max(0, scenes[first]!.start_us - LEAD_US);
    const end = Math.min(total || Number.MAX_SAFE_INTEGER, scenes[last]!.end_us + TAIL_US);
    const range = { start_us: start, end_us: end };
    if (end - start < MIN_SHORT_US) continue;
    if ([...taken, ...out].some((r) => overlap(r, range) > (end - start) / 2)) continue;
    out.push({ ...pick, first, last, ...range });
  }
  return out;
}

/** Adds Shorts for the AI's picks (the long video must be open). */
export function addShorts(project: Project, picks: ShortPick[], maxSeconds: number, newId: () => string, now = Date.now()): Project {
  if (isShortOpen(project)) return project;
  const items: ShortCut[] = pickRanges(project, picks, maxSeconds).map((p) => ({
    id: newId(),
    title: p.title,
    description: p.description,
    hashtags: p.hashtags,
    start_us: p.start_us,
    end_us: p.end_us,
    timeline: cutTimeline(project, project.timeline, p.start_us, p.end_us),
    publish: {},
    created_at: now / 1000,
  }));
  return withShorts(project, (s) => ({ ...s, items: [...s.items, ...items] }));
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The picks of a finished shorts.pick job. */
export function picksOf(result: Record<string, unknown> | null): ShortPick[] {
  const list = Array.isArray(result?.shorts) ? result.shorts : [];
  return list.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const r = raw as Record<string, unknown>;
    const first = Number(r.first);
    const last = Number(r.last);
    if (!Number.isInteger(first) || !Number.isInteger(last)) return [];
    const hashtags = Array.isArray(r.hashtags) ? r.hashtags.map(text).filter(Boolean) : [];
    return [{ first, last, title: text(r.title), description: text(r.description), hashtags }];
  });
}

// -- open, close, change ---------------------------------------------------------------------------

/** Puts the open Short's edit back into its item and opens the long video. */
export function closeShort(project: Project): Project {
  const s = shortsOf(project);
  if (!s.open) return project;
  const { id, timeline, resolution, publish } = s.open;
  const items = s.items.map((i) => (i.id === id ? { ...i, timeline: project.timeline, publish: project.publish } : i));
  return {
    ...project,
    timeline,
    publish,
    settings: { ...project.settings, resolution: [...resolution] },
    shorts: { ...s, items, open: null },
  };
}

/** Opens a Short: its edit, its 9:16 frame and its export state come into the project. */
export function openShortById(project: Project, id: string): Project {
  const closed = closeShort(project);
  const s = shortsOf(closed);
  const item = s.items.find((i) => i.id === id);
  if (!item) return closed;
  return {
    ...closed,
    timeline: item.timeline,
    publish: item.publish ?? {},
    settings: { ...closed.settings, resolution: [...SHORT_RESOLUTION] },
    shorts: { ...s, open: { id, timeline: closed.timeline, resolution: [...closed.settings.resolution], publish: closed.publish } },
  };
}

export function deleteShort(project: Project, id: string): Project {
  const base = shortsOf(project).open?.id === id ? closeShort(project) : project;
  return withShorts(base, (s) => ({ ...s, items: s.items.filter((i) => i.id !== id) }));
}

/** Changes a Short's title, description or hashtags. */
export function editShort(project: Project, id: string, patch: Partial<Pick<ShortCut, "title" | "description" | "hashtags">>): Project {
  return withShorts(project, (s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
}

/** Cuts a Short again from the long video as it is now (its own edits are replaced). */
export function recutShort(project: Project, id: string): Project {
  const wasOpen = shortsOf(project).open?.id === id;
  const base = closeShort(project);
  const s = shortsOf(base);
  const item = s.items.find((i) => i.id === id);
  if (!item) return project;
  const timeline = cutTimeline(base, base.timeline, item.start_us, Math.min(item.end_us, base.timeline.duration_us || item.end_us));
  const next = withShorts(base, (st) => ({ ...st, items: st.items.map((i) => (i.id === id ? { ...i, timeline } : i)) }));
  return wasOpen ? openShortById(next, id) : next;
}

/** "Title #tag #tag": the text for the Short's YouTube page. */
export const shortPageText = (item: ShortCut): string =>
  [item.title, item.description, item.hashtags.map((h) => `#${h.replace(/^#+/, "").replace(/\s+/g, "")}`).join(" ")].filter(Boolean).join("\n\n");

/** The name of the open Short's video file. */
export function shortFileName(project: Project): string | null {
  const item = openShort(project);
  if (!item) return null;
  const index = shortsOf(project).items.indexOf(item) + 1;
  return `${project.title} - Short ${index}${item.title ? ` - ${item.title}` : ""}`.slice(0, 120);
}
