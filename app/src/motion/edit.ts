// Editing of graphics clips (ADR 0018): adding a template to the graphics track, changing its
// texts, choosing the project's theme. Each returns a new timeline (or null when it cannot),
// so the editor makes it one undo step.

import type { Clip, Timeline } from "../engine/types";
import { clipEnd } from "../lib/compositor";
import { finish } from "../lib/edit";
import { atmosphereTrackOf, graphicsTrack, TEMPLATES, THEMES, withAtmosphereTrack } from "./graphics";
import { freeSoundTrack, MAX_SOUND_DB, MIN_SOUND_DB, soundClipFor, type SoundSettings } from "./sound/sound";
import type { ThemeId } from "./types";

/** The earliest start ≥ `atUs` where `lengthUs` fits between the clips of a track. */
export function freeSlot(clips: Clip[], atUs: number, lengthUs: number): number {
  let start = Math.max(0, Math.round(atUs));
  for (const clip of [...clips].sort((a, b) => a.start_us - b.start_us)) {
    if (clipEnd(clip) <= start) continue;
    if (clip.start_us >= start + lengthUs) break;
    start = clipEnd(clip);
  }
  return start;
}

/**
 * A new clip of a template at `atUs` (or the next free place on the graphics track), with its
 * sound on the first effects track that is free there (ADR 0030; none when all are busy).
 */
export function insertGraphic(
  timeline: Timeline,
  templateId: string,
  atUs: number,
  params: Record<string, string>,
  id: string,
  soundId: string = `${id}_sound`,
  extra: Record<string, unknown> = {},
): { timeline: Timeline; clipId: string } | null {
  const tpl = TEMPLATES[templateId];
  // An atmosphere layer has its own track and no sound.
  if (tpl?.atmosphere) return insertAtmosphere(timeline, templateId, atUs, params, id);
  const track = graphicsTrack(timeline);
  if (!tpl || !track || track.locked) return null;
  const clip: Clip = {
    id,
    asset_id: null,
    template_id: tpl.id,
    start_us: freeSlot(track.clips, atUs, tpl.durationUs),
    in_us: 0,
    out_us: tpl.durationUs,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: { ...extra, ...Object.fromEntries(tpl.params.map((p) => [p.key, (params[p.key] ?? "").slice(0, p.max)])) },
  };
  const soundTrack = freeSoundTrack(timeline, clip.start_us, clip.start_us + tpl.durationUs);
  const sound = soundClipFor(clip, soundId);
  const next = finish(
    timeline,
    timeline.tracks.map((t) =>
      t === track ? { ...t, clips: [...t.clips, clip] } : t === soundTrack ? { ...t, clips: [...t.clips, sound] } : t,
    ),
  );
  return next && { timeline: next, clipId: id };
}

/** Fades of a new atmosphere layer: it comes and goes softly. */
export const ATMOSPHERE_FADE_US = 1_000_000;

/**
 * A new atmosphere layer (ADR 0103) on the atmosphere track (made when missing): over the
 * picture clip under `atUs` (the scene), or the template's length from `atUs` when there is
 * none; in the next free place of the track. Atmosphere is silent: no graphics sound.
 */
export function insertAtmosphere(
  timeline: Timeline,
  templateId: string,
  atUs: number,
  params: Record<string, string>,
  id: string,
): { timeline: Timeline; clipId: string } | null {
  const tpl = TEMPLATES[templateId];
  if (!tpl?.atmosphere) return null;
  const withTrack = withAtmosphereTrack(timeline);
  const track = atmosphereTrackOf(withTrack)!;
  if (track.locked) return null;
  const main = withTrack.tracks.find((t) => t.kind === "main_video");
  const under = main?.clips.find((c) => c.start_us <= atUs && clipEnd(c) > atUs);
  const from = under ? under.start_us : atUs;
  const length = Math.max(2_000_000, under ? clipEnd(under) - under.start_us : tpl.durationUs);
  const start = freeSlot(track.clips, from, length);
  const fade = Math.min(ATMOSPHERE_FADE_US, Math.floor(length / 4));
  const clip: Clip = {
    id,
    asset_id: null,
    template_id: tpl.id,
    start_us: start,
    in_us: 0,
    out_us: length,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: fade,
    fade_out_us: fade,
    filters: [],
    transition_in: null,
    audio: null,
    params: Object.fromEntries(tpl.params.map((p) => [p.key, (params[p.key] ?? "").slice(0, p.max)])),
  };
  const next = finish(
    withTrack,
    withTrack.tracks.map((t) => (t === track ? { ...t, clips: [...t.clips, clip] } : t)),
  );
  return next && { timeline: next, clipId: id };
}

/** New values of a graphics clip's texts. */
export function setGraphicParams(timeline: Timeline, id: string, patch: Record<string, string>): Timeline | null {
  let found = false;
  const tracks = timeline.tracks.map((t) => {
    if (t.locked || t.kind !== "graphics") return t;
    return {
      ...t,
      clips: t.clips.map((c) => {
        const tpl = TEMPLATES[c.template_id ?? ""];
        if (c.id !== id || !tpl) return c;
        found = true;
        const params = { ...c.params };
        for (const spec of tpl.params) if (spec.key in patch) params[spec.key] = (patch[spec.key] ?? "").slice(0, spec.max);
        // Editing the texts of a suggested graphic accepts it (ADR 0031).
        const mark = params.suggestion as { pending?: boolean } | undefined;
        if (mark && typeof mark === "object" && mark.pending) params.suggestion = { ...mark, pending: false };
        return { ...c, params };
      }),
    };
  });
  return found ? { ...timeline, tracks } : null;
}

/** The project's theme of graphics. */
export function setTheme(timeline: Timeline, theme: ThemeId): Timeline | null {
  const track = graphicsTrack(timeline);
  if (!track || track.locked || !(theme in THEMES)) return null;
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, theme } } : t)) };
}

/** The switch and level of graphics sounds for the whole project (ADR 0030). */
export function setSoundSettings(timeline: Timeline, patch: Partial<SoundSettings>): Timeline | null {
  const track = graphicsTrack(timeline);
  if (!track || track.locked) return null;
  const params = { ...track.params };
  if (patch.on !== undefined) params.sounds = patch.on;
  if (patch.db !== undefined) params.sound_db = Math.round(Math.min(MAX_SOUND_DB, Math.max(MIN_SOUND_DB, patch.db)));
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params } : t)) };
}
