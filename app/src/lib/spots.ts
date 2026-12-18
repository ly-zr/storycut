// Step 9: spot effects on words and transitions (docs/audio.md#звуковые-эффекты-и-атмосфера,
// ADR 0037). The text model reads the scenes of every chapter and marks the words that get a
// short effect of the catalogue, with a strength (sfx.spots); the engine finds one recording for
// each kind used (sfx.search with set "spots"); a "whoosh" goes on noticeable transitions of the
// main video without the model. The density ("Minimum / Moderate / Cinematic") decides which
// cues are laid and how close: changing it lays the effects again without reading anything.
// `placeSpots` lays them quietly on an effects track of their own, "Effects".

import catalog from "../../../engine/storycut_engine/prompts/spots.json";
import type { ChapterSpots, Clip, Job, Project, ScriptChapter, SfxDensity, SpotCue, Timeline, Track } from "../engine/types";
import { anchorIndex } from "../motion/autoplace";
import { applySoundJob, failure, isAmbienceTrack, patchSoundMap, soundMapOf } from "./ambience";
import { narrationStartUs } from "./assembly";
import { clipEnd } from "./compositor";
import { finish } from "./edit";
import { narrationLayout, retimeScenes, sceneWords, scenesOf, wordStarts } from "./storyboard";
import { fromClipType, type TransitionType } from "./transitions";
import { isShortProject } from "./frame";
import { scriptOf, withScript } from "./wizard";

/** Kind ids of engine/storycut_engine/prompts/spots.json; "whoosh" is for transitions only. */
export const SPOT_KINDS: readonly string[] = catalog.kinds.map((k) => k.id);
export const WHOOSH = "whoosh";

export const DENSITIES: readonly SfxDensity[] = ["minimal", "moderate", "cinematic"];

export interface DensityRule {
  /** Cues weaker than this are left out. */
  minStrength: number;
  /** Two effects are never closer than this. */
  gapUs: number;
  /** Which transitions get a whoosh: chapter breaks with a moving transition, every moving transition, or also every chapter break. */
  whoosh: "chapters" | "motion" | "all";
}

export const DENSITY_RULES: Record<SfxDensity, DensityRule> = {
  minimal: { minStrength: 3, gapUs: 40_000_000, whoosh: "chapters" },
  moderate: { minStrength: 2, gapUs: 15_000_000, whoosh: "motion" },
  cinematic: { minStrength: 1, gapUs: 6_000_000, whoosh: "all" },
};

/** Effects in a Short come closer (ADR 0089): the gap is a sixth, never under this. */
export const SHORT_MIN_GAP_US = 2_500_000;

/** The rule laid by: the chosen density, livelier in a Short (any strength, whooshes on every moving transition). */
export function ruleOf(project: Project): DensityRule {
  const density = densityOf(project);
  const base = DENSITY_RULES[density];
  if (!isShortProject(project)) return base;
  return {
    minStrength: Math.max(1, base.minStrength - 1),
    gapUs: Math.max(SHORT_MIN_GAP_US, Math.round(base.gapUs / 6)),
    whoosh: density === "minimal" ? "motion" : "all",
  };
}

/** The level of an effect of strength 2 (LUFS): heard, yet under the voice (−16). */
export const SPOT_LUFS = -30;
/** Each step of strength from 2 adds or takes this much. */
const STRENGTH_STEP_DB = 3;
/** A whoosh is softer than an event. */
const WHOOSH_LUFS = -33;
export const UNKNOWN_GAIN_DB = -24;
const MIN_GAIN_DB = -30;
const MAX_GAIN_DB = 12;
/** The longest piece of a recording laid: an effect, not a bed. */
export const MAX_SPOT_US = 6_000_000;
export const MAX_WHOOSH_US = 2_500_000;
/** The sound starts this much before its word, so its attack falls on it. */
export const PRE_ROLL_US = 50_000;
const FADE_OUT_US = 300_000;
/** No effect this close to the start of a motion graphic sound (they would clash). */
export const MOTION_CLEAR_US = 1_000_000;
const MOVING: ReadonlySet<TransitionType> = new Set(["wipeleft", "wiperight", "slideleft", "slideright", "smoothleft", "smoothright", "circleopen", "circleclose"]);

const EMPTY: ChapterSpots = { cues: [], checked: false, job_id: null, error: null };

export const spotsOf = (chapter: ScriptChapter): ChapterSpots => ({ ...EMPTY, ...chapter.spots });

export const densityOf = (project: Project): SfxDensity => {
  const value = scriptOf(project).sfx_density;
  return value && DENSITIES.includes(value) ? value : "moderate";
};

export const withDensity = (project: Project, density: SfxDensity): Project => withScript(project, (s) => ({ ...s, sfx_density: density }));

function patchChapters(project: Project, ids: Iterable<string>, change: (a: ChapterSpots) => ChapterSpots): Project {
  const wanted = new Set(ids);
  return withScript(project, (s) => ({
    ...s,
    chapters: s.chapters.map((c) => (wanted.has(c.id) ? { ...c, spots: change(spotsOf(c)) } : c)),
  }));
}

// -- jobs ---------------------------------------------------------------------------------------

/** Chapters with scenes not read for spot effects yet, and no job reads them now. */
export function unreadSpotChapters(project: Project): ScriptChapter[] {
  const withScenes = new Set(
    scenesOf(project)
      .filter((s) => s.text.trim())
      .map((s) => s.chapter_id),
  );
  return scriptOf(project).chapters.filter((c) => {
    if (!withScenes.has(c.id)) return false;
    const s = spotsOf(c);
    return !s.checked && !s.job_id;
  });
}

export const markSpotsJob = (project: Project, ids: string[], jobId: string): Project => patchChapters(project, ids, (s) => ({ ...s, job_id: jobId, error: null }));

/** Applies a finished sfx.spots job, or a search for the spot recordings; null when nothing waits. */
export function applySpotsJob(project: Project, job: Job): Project | null {
  if (job.kind !== "sfx.spots") return applySoundJob(project, job, "spot_sounds");
  const waiting = scriptOf(project).chapters.filter((c) => spotsOf(c).job_id === job.id);
  if (!waiting.length) return null;
  const ok = job.status === "done" && job.result !== null;
  const cues = ((job.result?.spots as SpotCue[] | undefined) ?? []).filter((c) => SPOT_KINDS.includes(c.kind) && c.kind !== WHOOSH);
  return patchChapters(
    project,
    waiting.map((c) => c.id),
    (s) => ({
      ...s,
      job_id: null,
      checked: true,
      error: ok ? null : failure(job),
      cues: ok ? cues.map((c) => ({ scene_id: c.scene_id, anchor: String(c.anchor ?? ""), kind: c.kind, strength: Math.min(3, Math.max(1, Math.round(Number(c.strength) || 2))) })) : [],
    }),
  );
}

export const spotJobIds = (project: Project): string[] => [
  ...new Set([
    ...scriptOf(project)
    .chapters.map((c) => spotsOf(c).job_id)
    .filter((id): id is string => !!id),
    ...Object.values(soundMapOf(project, "spot_sounds"))
      .map((s) => s.job_id)
      .filter((id): id is string => !!id),
  ]),
];

/** Kinds the current density lays with no recording yet, no job looking for one and no failed search. */
export function neededSpotKinds(project: Project): string[] {
  const used = new Set(spotCandidates(project).map((c) => c.kind));
  const sounds = soundMapOf(project, "spot_sounds");
  return [...used].filter((kind) => {
    const s = sounds[kind];
    return !s?.asset_id && !s?.job_id && !s?.error;
  });
}

/** Forgets the cues and the recordings found, so everything is chosen again. */
export function forgetSpots(project: Project): Project {
  const idle = scriptOf(project)
    .chapters.filter((c) => !spotsOf(c).job_id)
    .map((c) => c.id);
  return withScript(patchChapters(project, idle, () => ({ ...EMPTY })), (s) => {
    const sounds = { ...(s.spot_sounds ?? {}) };
    for (const [kind, sound] of Object.entries(sounds)) if (!sound.job_id) delete sounds[kind];
    return { ...s, spot_sounds: sounds };
  });
}

/** Clears the errors of the chapters and the kinds, so that a new run tries them again. */
export function clearSpotErrors(project: Project): Project {
  const kinds = Object.entries(soundMapOf(project, "spot_sounds"))
    .filter(([, s]) => s.error)
    .map(([kind]) => kind);
  const chapters = scriptOf(project)
    .chapters.filter((c) => c.spots?.error)
    .map((c) => c.id);
  return patchSoundMap(
    patchChapters(project, chapters, (s) => ({ ...s, error: null, checked: false })),
    "spot_sounds",
    kinds,
    (s) => ({ ...s, error: null }),
  );
}

// -- placing ------------------------------------------------------------------------------------

/** The mark of a clip laid by `placeSpots`. */
export interface SpotMark {
  kind: string;
  auto: boolean;
}

export function spotMarkOf(clip: Clip): SpotMark | null {
  const mark = clip.params?.spot as Partial<SpotMark> | undefined;
  return mark && typeof mark === "object" && typeof mark.kind === "string" ? { kind: mark.kind, auto: !!mark.auto } : null;
}

export const isAutoSpot = (clip: Clip): boolean => !!spotMarkOf(clip)?.auto;

/** The effects track of the spot effects ("Effects"): `params.spots` is true. */
export const isSpotsTrack = (track: Pick<Track, "kind" | "params">): boolean => track.kind === "sfx" && track.params?.spots === true;

export const spotsTrackOf = (timeline: Timeline): Track | undefined => timeline.tracks.find(isSpotsTrack);

/** The timeline with a spot track: a new one goes after the effects tracks of the graphics, before the ambience. */
export function withSpotsTrack(timeline: Timeline): Timeline {
  if (spotsTrackOf(timeline)) return timeline;
  const track: Track = { id: "track_spots", kind: "sfx", name: "", muted: false, locked: false, hidden: false, volume_db: 0, params: { spots: true }, clips: [] };
  const tracks = [...timeline.tracks];
  const plain = tracks.map((t) => t.kind === "sfx" && !isAmbienceTrack(t)).lastIndexOf(true);
  const ambience = tracks.findIndex(isAmbienceTrack);
  const at = plain >= 0 ? plain + 1 : ambience >= 0 ? ambience : tracks.length;
  tracks.splice(at, 0, track);
  return { ...timeline, tracks };
}

/** An effect that could be laid: on a word, or a whoosh on a transition. */
export interface SpotAt {
  kind: string;
  atUs: number;
  /** Order of importance: stronger first. */
  strength: number;
  /** A whoosh is centred on its transition; an effect starts on its word. */
  centred: boolean;
}

/** The whooshes the density puts on the transitions of the main video. */
export function whooshPoints(project: Project, rule: DensityRule): SpotAt[] {
  const main = project.timeline.tracks.find((t) => t.kind === "main_video");
  if (!main) return [];
  const sceneChapter = new Map(scenesOf(project).map((s) => [s.id, s.chapter_id]));
  const chapterAt = (clip: Clip) => {
    const ids = clip.params?.scene_ids;
    return Array.isArray(ids) && ids.length ? (sceneChapter.get(String(ids[0])) ?? "") : "";
  };
  const clips = [...main.clips].sort((a, b) => a.start_us - b.start_us);
  const out: SpotAt[] = [];
  for (let i = 1; i < clips.length; i++) {
    const clip = clips[i]!;
    const type = fromClipType(clip.transition_in?.type);
    if (!type || !clip.transition_in) continue;
    const before = chapterAt(clips[i - 1]!);
    const chapterBreak = !!before && before !== chapterAt(clip);
    const moving = MOVING.has(type);
    const wanted = rule.whoosh === "chapters" ? chapterBreak && moving : rule.whoosh === "motion" ? moving : moving || chapterBreak;
    if (!wanted) continue;
    out.push({ kind: WHOOSH, atUs: clip.start_us + Math.round(clip.transition_in.duration_us / 2), strength: chapterBreak ? 2.5 : 1.5, centred: true });
  }
  return out;
}

/** Every effect the density would lay, before the spacing rules. */
export function spotCandidates(project: Project): SpotAt[] {
  const rule = ruleOf(project);
  const chapters = scriptOf(project).chapters.filter((c) => spotsOf(c).cues.length);
  const out: SpotAt[] = [];
  if (chapters.length) {
    const layout = narrationLayout(project);
    const starts = wordStarts(layout);
    const { scenes, stale } = retimeScenes(project, layout);
    const byId = new Map(scenes.map((s) => [s.id, s]));
    for (const chapter of chapters) {
      for (const cue of spotsOf(chapter).cues) {
        if (cue.strength < rule.minStrength) continue;
        const scene = byId.get(cue.scene_id);
        if (!scene || stale.has(scene.id)) continue;
        const words = sceneWords(scene, layout, starts);
        if (!words?.length) continue;
        const word = words[anchorIndex(words.map((w) => w.text), cue.anchor)]!;
        out.push({ kind: cue.kind, atUs: narrationStartUs(project) + word.start_us, strength: cue.strength, centred: false });
      }
    }
  }
  out.push(...whooshPoints(project, rule));
  return out.sort((a, b) => a.atUs - b.atUs);
}

/** Gain that brings a recording to the level of its effect. */
export function spotGain(loudness: number | null, spot: Pick<SpotAt, "kind" | "strength">): number {
  if (loudness === null || !Number.isFinite(loudness)) return UNKNOWN_GAIN_DB;
  const target = spot.kind === WHOOSH ? WHOOSH_LUFS : SPOT_LUFS + (Math.round(spot.strength) - 2) * STRENGTH_STEP_DB;
  return Math.round(Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, target - loudness)) * 10) / 10;
}

export interface SpotPlacement {
  timeline: Timeline;
  placed: number;
  /** Effects left out: no recording, too close to another sound, or a clip laid by hand is there. */
  skipped: number;
}

/**
 * Lays the effects the density allows on the spot track (made if missing), replacing the ones
 * laid before; clips the user laid there by hand stay and keep their place. Stronger effects
 * are chosen first; none comes closer than the density's gap to another, or right on a motion
 * graphic sound. Null when the spot track is locked.
 */
export function placeSpots(project: Project, timeline: Timeline, newId: () => string): SpotPlacement | null {
  const rule = ruleOf(project);
  const wanted = spotCandidates({ ...project, timeline });
  const existing = spotsTrackOf(timeline);
  if (existing?.locked) return null;
  if (!existing && !wanted.length) return { timeline, placed: 0, skipped: 0 };
  const withTrack = withSpotsTrack(timeline);
  const track = spotsTrackOf(withTrack)!;
  const manual = track.clips.filter((c) => !isAutoSpot(c));
  const motionStarts = timeline.tracks.flatMap((t) => (t.kind === "sfx" ? t.clips.filter((c) => c.template_id === "motion_sound").map((c) => c.start_us) : []));
  const sounds = soundMapOf(project, "spot_sounds");
  const assets = project.assets as Record<string, { duration_us?: number | null } | undefined>;

  interface Chosen {
    spot: SpotAt;
    start: number;
    length: number;
    full: number;
  }
  const chosen: Chosen[] = [];
  let skipped = 0;
  const byImportance = [...wanted].sort((a, b) => b.strength - a.strength || a.atUs - b.atUs);
  for (const spot of byImportance) {
    const sound = sounds[spot.kind];
    const full = sound?.asset_id ? (assets[sound.asset_id]?.duration_us ?? 0) : 0;
    const length = Math.min(full, spot.centred ? MAX_WHOOSH_US : MAX_SPOT_US);
    const start = Math.max(0, Math.round(spot.centred ? spot.atUs - length / 2 : spot.atUs - PRE_ROLL_US));
    const end = start + length;
    const crowded = chosen.some((c) => Math.abs(c.spot.atUs - spot.atUs) < rule.gapUs) || motionStarts.some((at) => Math.abs(at - spot.atUs) < MOTION_CLEAR_US);
    const busy = manual.some((c) => c.start_us < end && clipEnd(c) > start);
    if (!length || crowded || busy) {
      skipped++;
      continue;
    }
    chosen.push({ spot, start, length, full });
  }
  chosen.sort((a, b) => a.start - b.start);
  const clips: Clip[] = [...manual];
  for (const [index, c] of chosen.entries()) {
    const next = chosen[index + 1];
    // An effect stops before the next one starts: the track holds one sound at a time.
    const length = next ? Math.min(c.length, next.start - c.start) : c.length;
    const trimmed = length < c.full;
    const sound = sounds[c.spot.kind]!;
    clips.push({
      id: newId(),
      asset_id: sound.asset_id,
      template_id: null,
      start_us: c.start,
      in_us: 0,
      out_us: length,
      speed: 1,
      transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
      motion: null,
      opacity: 1,
      fade_in_us: 0,
      fade_out_us: 0,
      filters: [],
      transition_in: null,
      audio: {
        volume_db: spotGain(sound.loudness_lufs, c.spot),
        fade_in_us: c.spot.centred ? Math.round(length * 0.2) : 0,
        fade_out_us: trimmed ? Math.min(FADE_OUT_US, Math.round(length * 0.3)) : 0,
        // Effects punctuate the voice: they are quiet already, and ducking would swallow them.
        ducking: false,
      },
      params: { spot: { kind: c.spot.kind, auto: true } satisfies SpotMark },
    });
  }
  const before = track.clips.filter(isAutoSpot).length;
  if (!chosen.length && !before) return { timeline, placed: 0, skipped };
  const result = finish(
    withTrack,
    withTrack.tracks.map((t) => (t === track ? { ...t, clips: clips.sort((a, b) => a.start_us - b.start_us) } : t)),
  );
  return result ? { timeline: result, placed: chosen.length, skipped } : null;
}

/** Removes the effects laid automatically (clips laid by hand stay). */
export function clearSpots(timeline: Timeline): Timeline | null {
  const track = spotsTrackOf(timeline);
  if (!track || track.locked || !track.clips.some(isAutoSpot)) return null;
  return finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips: t.clips.filter((c) => !isAutoSpot(c)) } : t)),
  );
}
