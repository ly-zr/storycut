// Step 9: background music of the chapters (docs/audio.md#музыка, ADR 0033). The text model
// gives every chapter a mood and a style (music.plan); the engine finds pieces for the mood,
// downloads enough of them to cover the chapter and measures their loudness (music.search);
// another piece can be picked any time (music.download). What was found is kept in the
// chapters; `placeMusic` lays it on the music track: pieces of a chapter one after another,
// neighbours crossfaded, the level evened out by loudness, ducking under the voice on. The
// text model also marks each chapter's climax and the line to be heard in silence
// (music.moments, ADR 0034): the music swells to the one and stops for the other, through the
// volume envelope of its clips (lib/envelope.ts). In the Windows app a local generator can make
// a chapter's piece instead (music.generate, ACE-Step, ADR 0035).

import type { ChapterMusic, Clip, Job, MediaCandidate, MusicMoment, MusicTrack, Project, ScriptChapter, Timeline, Track } from "../engine/types";
import { anchorIndex } from "../motion/autoplace";
import { narrationStartUs } from "./assembly";
import { bodySpan } from "./bookends";
import { clipEnd } from "./compositor";
import { finish } from "./edit";
import { envelopeGain, SILENT_DB, type EnvelopeCorner, type EnvelopePoint } from "./envelope";
import { assetFor, narrationLayout, retimeScenes, sceneWords, scenesOf, wordStarts, type Downloaded } from "./storyboard";
import { toClipType } from "./transitions";
import { briefOf, narrationOf, scriptOf, withScript } from "./wizard";
import { isShortProject } from "./frame";

/** Chapters read by one music.plan job (the engine takes up to 40). */
export const PLAN_BATCH = 40;
/** Chapters searched by one music.search job (the engine takes up to 20). */
export const SEARCH_BATCH = 10;
/** How much of a chapter's text the model reads to choose its mood. */
export const PLAN_TEXT_CHARS = 1200;
/** Neighbouring pieces overlap by this much: the outgoing one fades out, the next fades in. */
export const CROSSFADE_US = 3_000_000;
/** The music comes in at the start of the video and goes out at its end. */
export const FADE_IN_US = 2_000_000;
export const FADE_OUT_US = 4_000_000;
/** A Short's music starts at once and leaves quickly, before the loop (ADR 0089). */
export const SHORT_FADE_OUT_US = 600_000;
/** The level of the music between phrases (LUFS); under the voice it ducks further (ADR 0032). */
export const MUSIC_LUFS = -25;
/** Gain of a piece whose loudness is unknown. */
export const UNKNOWN_GAIN_DB = -10;
const MIN_GAIN_DB = -24;
const MAX_GAIN_DB = 12;
/** A piece shorter than this is not laid: a crossfade takes at most 40 % of a clip. */
const MIN_PIECE_US = Math.ceil(CROSSFADE_US / 0.4);
/** A safety limit of pieces in one chapter (short pieces repeated in a long chapter). */
const MAX_PIECES = 60;
/** Scenes of one chapter read by music.moments (the engine takes up to 200). */
export const MOMENTS_SCENES = 200;
/** A swell: the music grows this long before the climax, by this much, holds, and settles. */
export const SWELL_RISE_US = 12_000_000;
export const SWELL_DB = 6;
export const SWELL_HOLD_US = 5_000_000;
export const SWELL_FALL_US = 4_000_000;
/** A pause: the music fades out and is silent this long before the line… */
export const PAUSE_OUT_US = 1_500_000;
export const PAUSE_LEAD_US = 300_000;
/** …stays silent while it is said and comes back. */
export const PAUSE_HOLD_US = 4_000_000;
export const PAUSE_BACK_US = 3_000_000;

/** Mood and style ids of engine/storycut_engine/prompts/music_moods.json. */
export const MOODS = ["epic", "tense", "dark", "somber", "mysterious", "majestic", "heroic", "adventurous", "calm", "light"] as const;
export const STYLES = ["orchestral", "period", "world", "electronic"] as const;

const EMPTY: ChapterMusic = {
  mood: "",
  style: "",
  candidates: [],
  tracks: [],
  plan_job_id: null,
  job_id: null,
  error: null,
  moments: [],
  moments_checked: false,
  moments_job_id: null,
};

export const musicOf = (chapter: ScriptChapter): ChapterMusic => ({ ...EMPTY, ...chapter.music });

function patchChapters(project: Project, ids: Iterable<string>, change: (music: ChapterMusic, chapter: ScriptChapter) => ChapterMusic): Project {
  const wanted = new Set(ids);
  return withScript(project, (s) => ({
    chapters: s.chapters.map((c) => (wanted.has(c.id) ? { ...c, music: change(musicOf(c), c) } : c)),
  }));
}

// -- chapters on the timeline -----------------------------------------------------------------

export interface ChapterSpan {
  chapterId: string;
  startUs: number;
  endUs: number;
}

/**
 * Where the chapters are on the timeline: from one chapter marker of the assembly to the next;
 * the first chapter begins with the video, the last one ends with it. The intro and outro bring
 * their own sound, so the music is between them (ADR 0060).
 */
export function chapterSpans(project: Project, timeline: Timeline = project.timeline): ChapterSpan[] {
  const at = new Map(timeline.markers.filter((m) => m.kind === "chapter").map((m) => [m.id, m.at_us]));
  const placed = scriptOf(project)
    .chapters.map((c) => ({ chapterId: c.id, startUs: at.get(`chapter_${c.id}`) }))
    .filter((c): c is { chapterId: string; startUs: number } => c.startUs !== undefined)
    .sort((a, b) => a.startUs - b.startUs);
  const body = bodySpan(timeline);
  return placed.map((c, i) => ({
    chapterId: c.chapterId,
    startUs: i === 0 ? body.startUs : c.startUs,
    endUs: i + 1 < placed.length ? placed[i + 1]!.startUs : body.endUs,
  }));
}

// -- jobs ---------------------------------------------------------------------------------------

export interface ChapterJobRequest {
  chapterIds: string[];
  params: Record<string, unknown>;
}

const chapterText = (chapter: ScriptChapter): string =>
  chapter.paragraphs
    .map((p) => p.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PLAN_TEXT_CHARS);

/** Chapters with text whose mood is not chosen yet, and no job chooses it now. */
export const unplannedChapters = (project: Project): ScriptChapter[] =>
  scriptOf(project).chapters.filter((c) => {
    const m = musicOf(c);
    return !m.mood && !m.plan_job_id && c.paragraphs.some((p) => p.text.trim());
  });

/** music.plan requests for `targets`, in batches. */
export function planRequests(project: Project, targets: ScriptChapter[]): ChapterJobRequest[] {
  const brief = briefOf(project);
  const narration = narrationOf(project);
  const requests: ChapterJobRequest[] = [];
  for (let i = 0; i < targets.length; i += PLAN_BATCH) {
    const batch = targets.slice(i, i + PLAN_BATCH);
    requests.push({
      chapterIds: batch.map((c) => c.id),
      params: {
        language: project.language,
        topic: brief.topic ?? { title: project.title },
        title: brief.concept?.title ?? project.title,
        genre: narration.genre,
        style: narration.style,
        chapters: batch.map((c) => ({ id: c.id, title: c.title, text: chapterText(c) })),
      },
    });
  }
  return requests;
}

export const markPlanJob = (project: Project, ids: string[], jobId: string): Project =>
  patchChapters(project, ids, (m) => ({ ...m, plan_job_id: jobId, error: null }));

/** Chapters on the timeline with a mood but without music, no job looks for it now and no search failed. */
export function unsearchedChapters(project: Project): ScriptChapter[] {
  const spans = new Set(chapterSpans(project).map((s) => s.chapterId));
  return scriptOf(project).chapters.filter((c) => {
    const m = musicOf(c);
    return spans.has(c.id) && m.mood && !m.tracks.length && !m.job_id && !m.plan_job_id && !m.error;
  });
}

/** music.search requests for `targets`; pieces of the other chapters are avoided. */
export function searchRequests(project: Project, targets: ScriptChapter[], directory: string): ChapterJobRequest[] {
  const spans = new Map(chapterSpans(project).map((s) => [s.chapterId, s]));
  const chapters = scriptOf(project).chapters;
  const requests: ChapterJobRequest[] = [];
  for (let i = 0; i < targets.length; i += SEARCH_BATCH) {
    const batch = targets.slice(i, i + SEARCH_BATCH);
    const ids = new Set(batch.map((c) => c.id));
    const avoid = [...new Set(chapters.filter((c) => !ids.has(c.id)).flatMap((c) => musicOf(c).tracks.map((t) => t.candidate_id)))];
    requests.push({
      chapterIds: batch.map((c) => c.id),
      params: {
        directory,
        chapters: batch.map((c) => {
          const span = spans.get(c.id);
          const m = musicOf(c);
          return { id: c.id, mood: m.mood, style: m.style, duration_us: span ? span.endUs - span.startUs : 0, avoid };
        }),
      },
    });
  }
  return requests;
}

/** A music.generate request: a piece for the chapter's mood, as long as the chapter (ADR 0035). */
export function generateRequest(project: Project, chapter: ScriptChapter, directory: string, seed: number | null = null): Record<string, unknown> {
  const span = chapterSpans(project).find((s) => s.chapterId === chapter.id);
  const m = musicOf(chapter);
  return {
    directory,
    chapter_id: chapter.id,
    mood: m.mood || "calm",
    style: m.style || STYLES[0],
    duration_us: span ? span.endUs - span.startUs : 0,
    seed,
  };
}

export const markMusicJob = (project: Project, ids: string[], jobId: string): Project =>
  patchChapters(project, ids, (m) => ({ ...m, job_id: jobId, error: null }));

/** Another mood or style for a chapter: what was found for the old one is forgotten. */
export const setChapterMood = (project: Project, chapterId: string, mood: string, style: string): Project =>
  patchChapters(project, [chapterId], (m) => ({ ...m, mood, style, candidates: [], tracks: [], error: null }));

/** Forgets the moods and the music found, so everything is chosen again. */
export const forgetMusic = (project: Project): Project =>
  patchChapters(
    project,
    scriptOf(project)
      .chapters.filter((c) => !musicOf(c).job_id && !musicOf(c).plan_job_id)
      .map((c) => c.id),
    () => ({ ...EMPTY }),
  );

/** Chapters with scenes not read for moments yet, and no job reads them now. */
export const unreadMomentChapters = (project: Project): ScriptChapter[] => {
  const withScenes = new Set(
    scenesOf(project)
      .filter((s) => s.text.trim())
      .map((s) => s.chapter_id),
  );
  return scriptOf(project).chapters.filter((c) => {
    const m = musicOf(c);
    return withScenes.has(c.id) && !m.moments_checked && !m.moments_job_id;
  });
};

/** music.moments requests for `targets`: one per chapter, its first MOMENTS_SCENES scenes. */
export function momentsRequests(project: Project, targets: ScriptChapter[]): ChapterJobRequest[] {
  const brief = briefOf(project);
  const narration = narrationOf(project);
  const scenes = scenesOf(project);
  return targets.flatMap((chapter) => {
    const own = scenes.filter((s) => s.chapter_id === chapter.id && s.text.trim()).slice(0, MOMENTS_SCENES);
    if (!own.length) return [];
    return [
      {
        chapterIds: [chapter.id],
        params: {
          language: project.language,
          topic: brief.topic ?? { title: project.title },
          title: brief.concept?.title ?? project.title,
          genre: narration.genre,
          style: narration.style,
          chapter_title: chapter.title,
          scenes: own.map((s) => ({ id: s.id, text: s.text.slice(0, 3000) })),
        },
      },
    ];
  });
}

export const markMomentsJob = (project: Project, ids: string[], jobId: string): Project =>
  patchChapters(project, ids, (m) => ({ ...m, moments_job_id: jobId }));

/** A music.download request for a candidate in the chapter's piece number `slot`. */
export const downloadRequest = (directory: string, candidate: MediaCandidate, slot: number): Record<string, unknown> => ({
  directory,
  candidate,
  slot,
});

export const musicJobIds = (project: Project): string[] =>
  scriptOf(project).chapters.flatMap((c) => {
    const m = musicOf(c);
    return [m.plan_job_id, m.job_id, m.moments_job_id].filter((id): id is string => !!id);
  });

const failure = (job: Job) => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

interface MusicFile extends Downloaded {
  loudness_lufs: number | null;
}

interface SearchItem {
  id: string;
  candidates: MediaCandidate[];
  tracks: MusicFile[];
  error: string | null;
}

interface PlanItem {
  chapter_id: string;
  mood: string;
  style: string;
}

/** Applies a finished music job; null when no chapter waits for it. */
export function applyMusicJob(project: Project, job: Job): Project | null {
  const chapters = scriptOf(project).chapters;
  const ok = job.status === "done" && job.result !== null;
  if (job.kind === "music.moments") {
    const waiting = chapters.filter((c) => musicOf(c).moments_job_id === job.id);
    if (!waiting.length) return null;
    const found = ((job.result?.moments as MusicMoment[] | undefined) ?? []).filter((x) => x.kind === "swell" || x.kind === "pause");
    // A failed reading is not repeated by itself: the music is laid without moments.
    return patchChapters(
      project,
      waiting.map((c) => c.id),
      (m) => ({
        ...m,
        moments_job_id: null,
        moments_checked: true,
        moments: ok ? found.map((x) => ({ scene_id: x.scene_id, kind: x.kind, anchor: x.anchor })) : [],
      }),
    );
  }
  if (job.kind === "music.plan") {
    const waiting = chapters.filter((c) => musicOf(c).plan_job_id === job.id);
    if (!waiting.length) return null;
    const plans = new Map(((job.result?.chapters as PlanItem[] | undefined) ?? []).map((p) => [p.chapter_id, p]));
    return patchChapters(
      project,
      waiting.map((c) => c.id),
      (m, c) => {
        const plan = plans.get(c.id);
        if (!ok || !plan) return { ...m, plan_job_id: null, error: ok ? "no answer for the chapter" : failure(job) };
        return { ...m, plan_job_id: null, error: null, mood: plan.mood, style: plan.style, candidates: [], tracks: [] };
      },
    );
  }
  const waiting = chapters.filter((c) => musicOf(c).job_id === job.id);
  if (!waiting.length) return null;
  const assets: Record<string, unknown> = { ...project.assets };
  const track = (candidate: MediaCandidate, file: MusicFile): MusicTrack => ({
    asset_id: assetFor(assets, candidate, file),
    candidate_id: candidate.id,
    loudness_lufs: typeof file.loudness_lufs === "number" ? file.loudness_lufs : null,
  });

  if (job.kind === "music.generate") {
    const result = job.result as { candidate?: MediaCandidate; file?: MusicFile } | null;
    const next = patchChapters(
      project,
      waiting.map((c) => c.id),
      (m) => {
        if (!ok || !result?.candidate || !result.file) return { ...m, job_id: null, error: failure(job) };
        const made = result.candidate;
        // The new piece covers the chapter alone; the pieces found or made before stay to choose from.
        return {
          ...m,
          job_id: null,
          error: null,
          candidates: [made, ...m.candidates.filter((x) => x.id !== made.id)],
          tracks: [track(made, result.file)],
        };
      },
    );
    return { ...next, assets };
  }

  if (job.kind === "music.download") {
    const candidate = job.params.candidate as MediaCandidate;
    const slot = Number(job.params.slot ?? 0);
    const file = job.result as unknown as MusicFile | null;
    const next = patchChapters(
      project,
      waiting.map((c) => c.id),
      (m) => {
        if (!ok || !file) return { ...m, job_id: null, error: failure(job) };
        const tracks = [...m.tracks];
        tracks.splice(Math.max(0, Math.min(slot, tracks.length)), 1, track(candidate, file));
        return { ...m, job_id: null, error: null, tracks };
      },
    );
    return { ...next, assets };
  }

  const items = new Map(((job.result?.items as SearchItem[] | undefined) ?? []).map((i) => [i.id, i]));
  const next = patchChapters(
    project,
    waiting.map((c) => c.id),
    (m, c) => {
      const item = items.get(c.id);
      if (!ok || !item) return { ...m, job_id: null, error: ok ? "no answer for the chapter" : failure(job) };
      const byId = new Map(item.candidates.map((x) => [x.id, x]));
      const tracks = item.tracks.flatMap((file) => {
        const candidate = byId.get(file.candidate_id);
        return candidate ? [track(candidate, file)] : [];
      });
      return { ...m, job_id: null, error: item.error, candidates: item.candidates, tracks };
    },
  );
  return { ...next, assets };
}

// -- placing ------------------------------------------------------------------------------------

/** The mark of a music clip laid by `placeMusic`. */
export interface MusicMark {
  chapter_id: string;
  /** Laid automatically: placing again replaces it. */
  auto: boolean;
}

export function musicMarkOf(clip: Clip): MusicMark | null {
  const mark = clip.params?.music as Partial<MusicMark> | undefined;
  return mark && typeof mark === "object" && typeof mark.chapter_id === "string" ? { chapter_id: mark.chapter_id, auto: !!mark.auto } : null;
}

export const isAutoMusic = (clip: Clip): boolean => !!musicMarkOf(clip)?.auto;

export const musicTrackOf = (timeline: Timeline): Track | undefined => timeline.tracks.find((t) => t.kind === "music");

/** Gain that brings a piece to the music level. */
export function gainFor(loudness: number | null): number {
  if (loudness === null || !Number.isFinite(loudness)) return UNKNOWN_GAIN_DB;
  const gain = MUSIC_LUFS - loudness;
  return Math.round(Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, gain)) * 10) / 10;
}

// -- swells and pauses -------------------------------------------------------------------------

export interface MomentAt {
  chapterId: string;
  kind: MusicMoment["kind"];
  /** When the first word of the anchor is spoken (timeline µs). */
  atUs: number;
}

/** Where the chapters' moments fall on the timeline: at the first word of their anchor. */
export function momentTimes(project: Project): MomentAt[] {
  const chapters = scriptOf(project).chapters.filter((c) => musicOf(c).moments?.length);
  if (!chapters.length) return [];
  const layout = narrationLayout(project);
  const starts = wordStarts(layout);
  const { scenes, stale } = retimeScenes(project, layout);
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const out: MomentAt[] = [];
  for (const chapter of chapters) {
    for (const moment of musicOf(chapter).moments ?? []) {
      const scene = byId.get(moment.scene_id);
      if (!scene || stale.has(scene.id)) continue;
      const words = sceneWords(scene, layout, starts);
      if (!words?.length) continue;
      const word = words[anchorIndex(words.map((w) => w.text), moment.anchor)]!;
      out.push({ chapterId: chapter.id, kind: moment.kind, atUs: narrationStartUs(project) + word.start_us });
    }
  }
  return out.sort((a, b) => a.atUs - b.atUs);
}

/** The stretch of the timeline a moment changes. */
export const momentWindow = (m: MomentAt): [number, number] =>
  m.kind === "swell" ? [m.atUs - SWELL_RISE_US, m.atUs + SWELL_HOLD_US + SWELL_FALL_US] : [m.atUs - PAUSE_LEAD_US - PAUSE_OUT_US, m.atUs + PAUSE_HOLD_US + PAUSE_BACK_US];

/**
 * Corners of the music's gain over the timeline (linear, 1 between the moments). Pauses go
 * first; a moment whose stretch meets one already taken, or that would start before the video,
 * is left out.
 */
export function accentCorners(moments: readonly MomentAt[]): EnvelopeCorner[] {
  const order = [...moments].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "pause" ? -1 : 1) || a.atUs - b.atUs);
  const taken: { from: number; to: number; moment: MomentAt }[] = [];
  for (const moment of order) {
    const [from, to] = momentWindow(moment);
    if (from < 0 || taken.some((x) => from < x.to && to > x.from)) continue;
    taken.push({ from, to, moment });
  }
  const peak = 10 ** (SWELL_DB / 20);
  return taken
    .sort((a, b) => a.from - b.from)
    .flatMap(({ from, to, moment: m }) =>
      m.kind === "swell"
        ? [
            { at: from, gain: 1 },
            { at: m.atUs, gain: peak },
            { at: m.atUs + SWELL_HOLD_US, gain: peak },
            { at: to, gain: 1 },
          ]
        : [
            { at: from, gain: 1 },
            { at: m.atUs - PAUSE_LEAD_US, gain: 0 },
            { at: m.atUs + PAUSE_HOLD_US, gain: 0 },
            { at: to, gain: 1 },
          ],
    );
}

/** The part of the timeline's gain curve that falls on a clip, as its envelope (source time). */
export function clipEnvelope(clip: Clip, corners: readonly EnvelopeCorner[]): EnvelopePoint[] {
  const start = clip.start_us;
  const end = clipEnd(clip);
  const inside = corners.filter((c) => c.at > start && c.at < end);
  const first = envelopeGain(corners, start);
  const last = envelopeGain(corners, end);
  if (!inside.length && first === 1 && last === 1) return [];
  const toDb = (gain: number) => (gain <= 0 ? SILENT_DB : Math.max(SILENT_DB, Math.round(2000 * Math.log10(gain)) / 100));
  return [{ at: start, gain: first }, ...inside, { at: end, gain: last }].map((c) => ({
    at_us: Math.round(clip.in_us + (c.at - start) * clip.speed),
    gain_db: toDb(c.gain),
  }));
}

/** Swells and pauses are on for the music track unless `params.accents` is false. */
export const accentsOn = (track: Pick<Track, "params">): boolean => track.params?.accents !== false;

/** The chapters' music is made by the generator instead of found in libraries (ADR 0035). */
export const generateOn = (track: Pick<Track, "params"> | undefined): boolean => track?.params?.generate === true;

export function setMusicGenerate(timeline: Timeline, on: boolean): Timeline | null {
  const track = musicTrackOf(timeline);
  if (!track) return null;
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, generate: on } } : t)) };
}

/** Turns swells and pauses on or off for the music track (the music is laid again after). */
export function setMusicAccents(timeline: Timeline, on: boolean): Timeline | null {
  const track = musicTrackOf(timeline);
  if (!track) return null;
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, accents: on } } : t)) };
}

export interface MusicPlacement {
  timeline: Timeline;
  /** Chapters given music. */
  placed: number;
  /** Chapters left alone: no music found, or clips laid by hand are there. */
  skipped: number;
}

/**
 * Lays the music of the chapters on the music track, replacing the clips laid before; clips
 * the user laid by hand stay, and their chapters are left alone. Null when there is no
 * unlocked music track or the timeline has no chapters.
 */
export function placeMusic(project: Project, timeline: Timeline, newId: () => string): MusicPlacement | null {
  const track = musicTrackOf(timeline);
  const spans = chapterSpans(project, timeline);
  if (!track || track.locked || !spans.length) return null;
  const assets = project.assets as Record<string, { duration_us?: number | null } | undefined>;
  const music = new Map(scriptOf(project).chapters.map((c) => [c.id, musicOf(c)]));
  const manual = track.clips.filter((c) => !isAutoMusic(c));
  const clips: Clip[] = [...manual];
  let placed = 0;
  let skipped = 0;
  const short = isShortProject(project);
  /** The last clip laid, while it meets the next chapter (for a crossfade). */
  let previous: Clip | null = null;

  for (const [index, span] of spans.entries()) {
    const last = index === spans.length - 1;
    const tracks = (music.get(span.chapterId)?.tracks ?? []).filter((t) => (assets[t.asset_id]?.duration_us ?? 0) >= MIN_PIECE_US);
    const end = last ? span.endUs : span.endUs + CROSSFADE_US / 2;
    const busy = manual.some((c) => c.start_us < span.endUs && clipEnd(c) > span.startUs);
    if (!tracks.length || busy || span.endUs - span.startUs < MIN_PIECE_US) {
      if (busy || tracks.length) skipped++;
      if (previous) {
        // The music of the chapter before ends in a fade where this one begins.
        const overshoot = clipEnd(previous) - span.startUs;
        if (overshoot > 0) previous.out_us = Math.max(MIN_PIECE_US, previous.out_us - overshoot);
        previous.audio = { ...previous.audio!, fade_out_us: CROSSFADE_US };
      }
      previous = null;
      continue;
    }
    let start = previous ? clipEnd(previous) - CROSSFADE_US : span.startUs;
    for (let n = 0; n < MAX_PIECES && end - start >= MIN_PIECE_US; n++) {
      const piece = tracks[n % tracks.length]!;
      const length = Math.min(assets[piece.asset_id]!.duration_us!, end - start);
      const crossfade = previous !== null;
      if (previous) previous.audio = { ...previous.audio!, fade_out_us: CROSSFADE_US };
      const clip: Clip = {
        id: newId(),
        asset_id: piece.asset_id,
        template_id: null,
        start_us: Math.round(start),
        in_us: 0,
        out_us: Math.round(length),
        speed: 1,
        transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
        motion: null,
        opacity: 1,
        fade_in_us: 0,
        fade_out_us: 0,
        filters: [],
        transition_in: crossfade ? { type: toClipType("fade"), duration_us: CROSSFADE_US } : null,
        audio: { volume_db: gainFor(piece.loudness_lufs), fade_in_us: crossfade ? CROSSFADE_US : short ? 0 : FADE_IN_US, fade_out_us: 0, ducking: true },
        params: { music: { chapter_id: span.chapterId, auto: true } satisfies MusicMark },
      };
      clips.push(clip);
      previous = clip;
      start = clipEnd(clip) - CROSSFADE_US;
      if (clipEnd(clip) >= end) break;
    }
    placed++;
  }
  if (previous) previous.audio = { ...previous.audio!, fade_out_us: short ? SHORT_FADE_OUT_US : FADE_OUT_US };
  // Swells to the climaxes and silences for the key lines (ADR 0034).
  const corners = accentsOn(track) ? accentCorners(momentTimes(project)) : [];
  if (corners.length) {
    for (const clip of clips) {
      if (!isAutoMusic(clip)) continue;
      const envelope = clipEnvelope(clip, corners);
      if (envelope.length) clip.audio = { ...clip.audio!, envelope };
    }
  }
  const before = track.clips.filter(isAutoMusic).length;
  if (!placed && !before) return { timeline, placed, skipped };
  const next = finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips } : t)),
  );
  return next ? { timeline: next, placed, skipped } : null;
}

/** Removes the music laid automatically (clips laid by hand stay). */
export function clearMusic(timeline: Timeline): Timeline | null {
  const track = musicTrackOf(timeline);
  if (!track || track.locked || !track.clips.some(isAutoMusic)) return null;
  return finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips: t.clips.filter((c) => !isAutoMusic(c)) } : t)),
  );
}

/** Clears the errors of the chapters, so that a new run tries them again. */
export const clearMusicErrors = (project: Project): Project =>
  patchChapters(
    project,
    scriptOf(project)
      .chapters.filter((c) => c.music?.error)
      .map((c) => c.id),
    (m) => ({ ...m, error: null }),
  );
