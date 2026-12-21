// Step 9: ambience beds under the voice-over (docs/audio.md#звуковые-эффекты-и-атмосфера,
// ADR 0036). The text model reads the scenes of every chapter and marks stretches that get an
// ambience of the catalogue (sfx.ambience); the engine finds one recording for each kind of
// ambience used, downloads it and measures its loudness (sfx.search); another recording can be
// picked any time (sfx.download). The beds are kept in the chapters, the recordings in the
// script (one per kind, shared by the whole video). `placeAmbience` lays them quietly on an
// effects track of their own, "Ambience", looping a short recording with crossfades; the motion
// graphics sounds keep the other effects tracks.

import type { AmbienceBed, AmbienceSound, ChapterAmbience, Clip, Job, MediaCandidate, Project, ScriptChapter, Timeline, Track } from "../engine/types";
import { narrationStartUs } from "./assembly";
import { bodySpan } from "./bookends";
import { clipEnd } from "./compositor";
import { finish } from "./edit";
import { assetFor, narrationLayout, retimeScenes, scenesOf, type Downloaded } from "./storyboard";
import { toClipType } from "./transitions";
import { briefOf, narrationOf, scriptOf, withScript } from "./wizard";

/** Scenes of one chapter read by sfx.ambience (the engine takes up to 200). */
export const AMBIENCE_SCENES = 200;
/** Kinds searched by one sfx.search job (the engine takes up to 30). */
export const SEARCH_BATCH = 30;
/** The level of an ambience (LUFS): far under the voice (−16) and the music (−25). */
export const AMBIENCE_LUFS = -38;
/** Gain of a recording whose loudness is unknown. */
export const UNKNOWN_GAIN_DB = -20;
const MIN_GAIN_DB = -30;
const MAX_GAIN_DB = 12;
/** A bed comes in and goes out slowly, and outlasts its last scene a little. */
export const BED_FADE_IN_US = 2_500_000;
export const BED_FADE_OUT_US = 3_000_000;
export const BED_TAIL_US = 1_500_000;
/** A short recording repeats with this crossfade; neighbouring beds overlap by at most it. */
export const CROSSFADE_US = 2_000_000;
/** Beds shorter than this are not laid: an ambience needs time to be heard. */
export const MIN_BED_US = 8_000_000;
/** Beds of the same kind closer than this become one. */
const JOIN_GAP_US = 1_500_000;
/** A recording shorter than this is not looped (a crossfade takes at most 40 % of a clip). */
const MIN_PIECE_US = Math.ceil(CROSSFADE_US / 0.4);
const MAX_PIECES = 60;

/** Kind ids of engine/storycut_engine/prompts/ambience.json. */
export const AMBIENCE_KINDS = [
  "wind",
  "rain",
  "storm",
  "sea",
  "ship",
  "river",
  "forest",
  "countryside",
  "night",
  "jungle",
  "desert",
  "snow",
  "crowd",
  "town",
  "city",
  "market",
  "tavern",
  "battle",
  "gunfire",
  "fire",
  "church",
  "factory",
  "room",
] as const;

const EMPTY: ChapterAmbience = { beds: [], checked: false, job_id: null, error: null };
const NO_SOUND: AmbienceSound = { candidates: [], asset_id: null, candidate_id: null, loudness_lufs: null, job_id: null, error: null };

export const ambienceOf = (chapter: ScriptChapter): ChapterAmbience => ({ ...EMPTY, ...chapter.ambience });

/** The recordings found for the kinds of ambience. */
export const soundsOf = (project: Project): Record<string, AmbienceSound> => soundMapOf(project, "ambience");

export const soundOf = (project: Project, kind: string): AmbienceSound => ({ ...NO_SOUND, ...soundsOf(project)[kind] });

function patchChapters(project: Project, ids: Iterable<string>, change: (a: ChapterAmbience) => ChapterAmbience): Project {
  const wanted = new Set(ids);
  return withScript(project, (s) => ({
    ...s,
    chapters: s.chapters.map((c) => (wanted.has(c.id) ? { ...c, ambience: change(ambienceOf(c)) } : c)),
  }));
}

/** Where the script keeps recordings: of the ambience beds, or of the spot effects (ADR 0037). */
export type SoundMap = "ambience" | "spot_sounds";

export const soundMapOf = (project: Project, map: SoundMap): Record<string, AmbienceSound> => scriptOf(project)[map] ?? {};

export function patchSoundMap(project: Project, map: SoundMap, kinds: Iterable<string>, change: (s: AmbienceSound, kind: string) => AmbienceSound): Project {
  return withScript(project, (s) => {
    const sounds = { ...(s[map] ?? {}) };
    for (const kind of kinds) sounds[kind] = change({ ...NO_SOUND, ...sounds[kind] }, kind);
    return { ...s, [map]: sounds };
  });
}

const patchSounds = (project: Project, kinds: Iterable<string>, change: (s: AmbienceSound, kind: string) => AmbienceSound): Project => patchSoundMap(project, "ambience", kinds, change);

// -- jobs ---------------------------------------------------------------------------------------

export interface AmbienceJobRequest {
  chapterIds: string[];
  params: Record<string, unknown>;
}

/** Chapters with scenes not read for ambience yet, and no job reads them now. */
export function unreadChapters(project: Project): ScriptChapter[] {
  const withScenes = new Set(
    scenesOf(project)
      .filter((s) => s.text.trim())
      .map((s) => s.chapter_id),
  );
  return scriptOf(project).chapters.filter((c) => {
    const a = ambienceOf(c);
    return withScenes.has(c.id) && !a.checked && !a.job_id;
  });
}

/** sfx.ambience requests: one per chapter, its first AMBIENCE_SCENES scenes. */
export function ambienceRequests(project: Project, targets: ScriptChapter[]): AmbienceJobRequest[] {
  const brief = briefOf(project);
  const narration = narrationOf(project);
  const scenes = scenesOf(project);
  return targets.flatMap((chapter) => {
    const own = scenes.filter((s) => s.chapter_id === chapter.id && s.text.trim()).slice(0, AMBIENCE_SCENES);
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

export const markAmbienceJob = (project: Project, ids: string[], jobId: string): Project =>
  patchChapters(project, ids, (a) => ({ ...a, job_id: jobId, error: null }));

/** Kinds the beds use with no recording yet, no job looking for one and no failed search. */
export function neededKinds(project: Project): string[] {
  const used = new Set(scriptOf(project).chapters.flatMap((c) => ambienceOf(c).beds.map((b) => b.kind)));
  return [...used].filter((kind) => {
    const s = soundOf(project, kind);
    return !s.asset_id && !s.job_id && !s.error;
  });
}

/** sfx.search params for `kinds` in batches; recordings of the other kinds are avoided. */
export function searchRequests(project: Project, kinds: string[], directory: string, map: SoundMap = "ambience"): { kinds: string[]; params: Record<string, unknown> }[] {
  const sounds = soundMapOf(project, map);
  const out: { kinds: string[]; params: Record<string, unknown> }[] = [];
  for (let i = 0; i < kinds.length; i += SEARCH_BATCH) {
    const batch = kinds.slice(i, i + SEARCH_BATCH);
    const avoid = Object.entries(sounds)
      .filter(([kind, s]) => !batch.includes(kind) && s.candidate_id)
      .map(([, s]) => s.candidate_id!);
    const set = map === "spot_sounds" ? { set: "spots" } : {};
    out.push({ kinds: batch, params: { directory, ...set, kinds: batch.map((kind) => ({ kind, avoid })) } });
  }
  return out;
}

export const markSoundJob = (project: Project, kinds: string[], jobId: string, map: SoundMap = "ambience"): Project =>
  patchSoundMap(project, map, kinds, (s) => ({ ...s, job_id: jobId, error: null }));

/** An sfx.download request: another recording for a kind of ambience. */
export const downloadRequest = (directory: string, candidate: MediaCandidate, kind: string): Record<string, unknown> => ({ directory, candidate, kind });

export const ambienceJobIds = (project: Project): string[] => [
  ...scriptOf(project)
    .chapters.map((c) => ambienceOf(c).job_id)
    .filter((id): id is string => !!id),
  ...Object.values(soundsOf(project))
    .map((s) => s.job_id)
    .filter((id): id is string => !!id),
];

export const failure = (job: Job) => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

interface SoundFile extends Downloaded {
  loudness_lufs: number | null;
}

interface SearchItem {
  kind: string;
  candidates: MediaCandidate[];
  file: SoundFile | null;
  error: string | null;
}

/** Applies a finished sfx job; null when nothing waits for it. */
export function applyAmbienceJob(project: Project, job: Job): Project | null {
  const ok = job.status === "done" && job.result !== null;
  if (job.kind === "sfx.ambience") {
    const waiting = scriptOf(project).chapters.filter((c) => ambienceOf(c).job_id === job.id);
    if (!waiting.length) return null;
    const beds = ((job.result?.beds as AmbienceBed[] | undefined) ?? []).filter((b) => (AMBIENCE_KINDS as readonly string[]).includes(b.kind));
    // A failed reading is not repeated by itself: the chapter simply gets no ambience.
    return patchChapters(
      project,
      waiting.map((c) => c.id),
      (a) => ({
        ...a,
        job_id: null,
        checked: true,
        error: ok ? null : failure(job),
        beds: ok ? beds.map((b) => ({ from_scene_id: b.from_scene_id, to_scene_id: b.to_scene_id, kind: b.kind })) : [],
      }),
    );
  }
  return applySoundJob(project, job, "ambience");
}

/** Applies a finished sfx.search or sfx.download job to the recordings of `map`; null when none waits. */
export function applySoundJob(project: Project, job: Job, map: SoundMap): Project | null {
  if (job.kind === "sfx.ambience" || job.kind === "sfx.spots") return null;
  const ok = job.status === "done" && job.result !== null;
  const waiting = Object.entries(soundMapOf(project, map))
    .filter(([, s]) => s.job_id === job.id)
    .map(([kind]) => kind);
  if (!waiting.length) return null;
  const patch = (p: Project, kinds: Iterable<string>, change: (s: AmbienceSound, kind: string) => AmbienceSound) => patchSoundMap(p, map, kinds, change);
  const assets: Record<string, unknown> = { ...project.assets };
  const chosen = (candidate: MediaCandidate, file: SoundFile) => ({
    asset_id: assetFor(assets, candidate, file),
    candidate_id: candidate.id,
    loudness_lufs: typeof file.loudness_lufs === "number" ? file.loudness_lufs : null,
  });

  if (job.kind === "sfx.download") {
    const candidate = job.params.candidate as MediaCandidate;
    const file = job.result as unknown as SoundFile | null;
    const next = patch(project, waiting, (s) => (ok && file ? { ...s, ...chosen(candidate, file), job_id: null, error: null } : { ...s, job_id: null, error: failure(job) }));
    return { ...next, assets };
  }
  const items = new Map(((job.result?.items as SearchItem[] | undefined) ?? []).map((i) => [i.kind, i]));
  const next = patch(project, waiting, (s, kind) => {
    const item = items.get(kind);
    if (!ok || !item) return { ...s, job_id: null, error: ok ? "no answer for the kind" : failure(job) };
    const candidate = item.file && item.candidates.find((c) => c.id === item.file!.candidate_id);
    const base = { ...s, job_id: null, candidates: item.candidates };
    return candidate && item.file ? { ...base, ...chosen(candidate, item.file), error: null } : { ...base, error: item.error ?? "nothing found" };
  });
  return { ...next, assets };
}

/** Forgets the beds and the recordings found, so everything is chosen again. */
export function forgetAmbience(project: Project): Project {
  const idle = scriptOf(project)
    .chapters.filter((c) => !ambienceOf(c).job_id)
    .map((c) => c.id);
  const kinds = Object.entries(soundsOf(project))
    .filter(([, s]) => !s.job_id)
    .map(([kind]) => kind);
  return withScript(patchChapters(project, idle, () => ({ ...EMPTY })), (s) => {
    const sounds = { ...(s.ambience ?? {}) };
    for (const kind of kinds) delete sounds[kind];
    return { ...s, ambience: sounds };
  });
}

/** Clears the errors of the chapters and the kinds, so that a new run tries them again. */
export function clearAmbienceErrors(project: Project): Project {
  const kinds = Object.entries(soundsOf(project))
    .filter(([, s]) => s.error)
    .map(([kind]) => kind);
  const chapters = scriptOf(project)
    .chapters.filter((c) => c.ambience?.error)
    .map((c) => c.id);
  return patchSounds(
    patchChapters(project, chapters, (a) => ({ ...a, error: null, checked: false })),
    kinds,
    (s) => ({ ...s, error: null }),
  );
}

// -- placing ------------------------------------------------------------------------------------

/** The mark of a clip laid by `placeAmbience`. */
export interface AmbienceMark {
  kind: string;
  auto: boolean;
}

export function ambienceMarkOf(clip: Clip): AmbienceMark | null {
  const mark = clip.params?.ambience as Partial<AmbienceMark> | undefined;
  return mark && typeof mark === "object" && typeof mark.kind === "string" ? { kind: mark.kind, auto: !!mark.auto } : null;
}

export const isAutoAmbience = (clip: Clip): boolean => !!ambienceMarkOf(clip)?.auto;

/** The effects track of the ambience beds ("Ambience"): `params.ambience` is true. */
export const isAmbienceTrack = (track: Pick<Track, "kind" | "params">): boolean => track.kind === "sfx" && track.params?.ambience === true;

export const ambienceTrackOf = (timeline: Timeline): Track | undefined => timeline.tracks.find(isAmbienceTrack);

/** The timeline with an ambience track: a new one goes right after the last effects track. */
export function withAmbienceTrack(timeline: Timeline): Timeline {
  if (ambienceTrackOf(timeline)) return timeline;
  const track: Track = { id: "track_ambience", kind: "sfx", name: "", muted: false, locked: false, hidden: false, volume_db: 0, params: { ambience: true }, clips: [] };
  const tracks = [...timeline.tracks];
  const lastSfx = tracks.map((t) => t.kind).lastIndexOf("sfx");
  tracks.splice(lastSfx >= 0 ? lastSfx + 1 : tracks.length, 0, track);
  return { ...timeline, tracks };
}

export interface BedSpan {
  kind: string;
  startUs: number;
  endUs: number;
}

/** Where the beds fall on the timeline: from their first scene to their last; same kinds join. */
export function bedSpans(project: Project): BedSpan[] {
  const chapters = scriptOf(project).chapters.filter((c) => ambienceOf(c).beds.length);
  if (!chapters.length) return [];
  const { scenes, stale } = retimeScenes(project, narrationLayout(project));
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const spans: BedSpan[] = [];
  for (const chapter of chapters) {
    for (const bed of ambienceOf(chapter).beds) {
      const first = byId.get(bed.from_scene_id);
      const last = byId.get(bed.to_scene_id);
      if (!first || !last || stale.has(first.id) || stale.has(last.id) || last.end_us <= first.start_us) continue;
      spans.push({ kind: bed.kind, startUs: narrationStartUs(project) + first.start_us, endUs: narrationStartUs(project) + last.end_us });
    }
  }
  spans.sort((a, b) => a.startUs - b.startUs);
  const joined: BedSpan[] = [];
  for (const span of spans) {
    const prev = joined[joined.length - 1];
    if (prev && span.startUs < prev.endUs) continue; // beds of different chapters never overlap; keep the first
    if (prev && prev.kind === span.kind && span.startUs - prev.endUs <= JOIN_GAP_US) prev.endUs = span.endUs;
    else joined.push({ ...span });
  }
  return joined.filter((s) => s.endUs - s.startUs >= MIN_BED_US);
}

/** Gain that brings a recording to the ambience level. */
export function gainFor(loudness: number | null): number {
  if (loudness === null || !Number.isFinite(loudness)) return UNKNOWN_GAIN_DB;
  const gain = AMBIENCE_LUFS - loudness;
  return Math.round(Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, gain)) * 10) / 10;
}

export interface AmbiencePlacement {
  timeline: Timeline;
  /** Beds laid. */
  placed: number;
  /** Beds left out: no recording, or a clip laid by hand is there. */
  skipped: number;
}

/**
 * Lays the beds on the ambience track (made if missing), replacing the clips laid before;
 * clips the user laid there by hand stay, and beds they meet are left out. Null when the
 * ambience track is locked.
 */
export function placeAmbience(project: Project, timeline: Timeline, newId: () => string): AmbiencePlacement | null {
  const spans = bedSpans(project);
  const existing = ambienceTrackOf(timeline);
  if (existing?.locked) return null;
  if (!existing && !spans.length) return { timeline, placed: 0, skipped: 0 };
  const withTrack = withAmbienceTrack(timeline);
  const track = ambienceTrackOf(withTrack)!;
  const assets = project.assets as Record<string, { duration_us?: number | null } | undefined>;
  const manual = track.clips.filter((c) => !isAutoAmbience(c));
  const clips: Clip[] = [...manual];
  // The outro brings its own sound (ADR 0060).
  const end = bodySpan(timeline).endUs;
  let placed = 0;
  let skipped = 0;
  /** The last clip laid, for a crossfade into the next bed. */
  let previous: Clip | null = null;

  for (const [index, span] of spans.entries()) {
    const sound = soundOf(project, span.kind);
    const length = sound.asset_id ? (assets[sound.asset_id]?.duration_us ?? 0) : 0;
    const next = spans[index + 1];
    let bedEnd = Math.min(end, span.endUs + BED_TAIL_US);
    if (next) bedEnd = Math.min(bedEnd, next.startUs + CROSSFADE_US);
    const busy = manual.some((c) => c.start_us < bedEnd && clipEnd(c) > span.startUs);
    if (!sound.asset_id || length < MIN_PIECE_US || busy || bedEnd - span.startUs < MIN_BED_US) {
      skipped++;
      continue;
    }
    // The bed before may still sound here (at most CROSSFADE_US): it crossfades into this one.
    let start = span.startUs;
    let first = true;
    for (let n = 0; n < MAX_PIECES && bedEnd - start >= MIN_PIECE_US; n++) {
      let pieceUs = Math.min(length, bedEnd - start);
      // Leave the next repeat room enough, so the bed does not stop short of its end.
      const rest = bedEnd - (start + pieceUs - CROSSFADE_US);
      if (pieceUs < bedEnd - start && rest < MIN_PIECE_US) pieceUs = Math.max(MIN_PIECE_US, pieceUs - (MIN_PIECE_US - rest));
      const overlap = previous && clipEnd(previous) > start ? clipEnd(previous) - start : 0;
      if (previous && overlap) previous.audio = { ...previous.audio!, fade_out_us: overlap };
      const clip: Clip = {
        id: newId(),
        asset_id: sound.asset_id,
        template_id: null,
        start_us: Math.round(start),
        in_us: 0,
        out_us: Math.round(pieceUs),
        speed: 1,
        transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
        motion: null,
        opacity: 1,
        fade_in_us: 0,
        fade_out_us: 0,
        filters: [],
        transition_in: overlap ? { type: toClipType("fade"), duration_us: overlap } : null,
        audio: { volume_db: gainFor(sound.loudness_lufs), fade_in_us: overlap || (first ? BED_FADE_IN_US : 0), fade_out_us: 0, ducking: true },
        params: { ambience: { kind: span.kind, auto: true } satisfies AmbienceMark },
      };
      clips.push(clip);
      previous = clip;
      first = false;
      if (clipEnd(clip) >= bedEnd) break;
      start = clipEnd(clip) - CROSSFADE_US;
    }
    // The bed goes out slowly unless the next one takes over (its crossfade sets the fade).
    const last = previous!;
    last.audio = { ...last.audio!, fade_out_us: Math.min(BED_FADE_OUT_US, Math.round((clipEnd(last) - last.start_us) * 0.4)) };
    placed++;
  }
  const before = track.clips.filter(isAutoAmbience).length;
  if (!placed && !before) return { timeline, placed, skipped };
  const result = finish(
    withTrack,
    withTrack.tracks.map((t) => (t === track ? { ...t, clips } : t)),
  );
  return result ? { timeline: result, placed, skipped } : null;
}

/** Removes the beds laid automatically (clips laid by hand stay). */
export function clearAmbience(timeline: Timeline): Timeline | null {
  const track = ambienceTrackOf(timeline);
  if (!track || track.locked || !track.clips.some(isAutoAmbience)) return null;
  return finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips: t.clips.filter((c) => !isAutoAmbience(c)) } : t)),
  );
}
