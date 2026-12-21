// Intro and outro of a video (ADR 0060): the user's own clip at the start and at the end, the
// same in every video of a series. They live in project.brief.bookends; the assembly puts
// them on the main video track and starts the voice after the intro, so everything placed from
// the narration (music, ambience, effects, graphics) moves with it. Setting them on an
// assembled timeline shifts the whole timeline by the change of the intro.

import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { clipEnd } from "./compositor";
import { toClipType } from "./transitions";

export interface Bookend {
  asset_id: string;
  /** How long it is on screen; a video plays from its start. */
  duration_us: number;
}

export interface Bookends {
  intro: Bookend | null;
  outro: Bookend | null;
}

export type BookendKind = keyof Bookends;
export const BOOKEND_KINDS: BookendKind[] = ["intro", "outro"];

/** The cross-dissolve between a bookend and the video. */
export const BOOKEND_JOINT_US = 1_000_000;
export const MIN_BOOKEND_US = 2_000_000;
export const MAX_BOOKEND_US = 60_000_000;
/** A picture as an intro or outro stays this long unless the user says otherwise. */
export const PICTURE_BOOKEND_US = 5_000_000;

export const bookendClipId = (kind: BookendKind): string => `bookend_${kind}`;

export const bookendOfClip = (clip: Clip): BookendKind | null =>
  clip.params?.bookend === "intro" || clip.params?.bookend === "outro" ? clip.params.bookend : null;

const clamp = (us: number): number => Math.round(Math.min(MAX_BOOKEND_US, Math.max(MIN_BOOKEND_US, us)));

const mediaAsset = (project: Pick<Project, "assets">, id: unknown): MediaAsset | null => {
  const asset = typeof id === "string" ? (project.assets[id] as MediaAsset | undefined) : undefined;
  return asset && (asset.kind === "image" || asset.kind === "video") ? asset : null;
};

/** How long a bookend of this asset lasts: a video its own length, a picture as asked. */
export function bookendLength(asset: MediaAsset, wantedUs?: number | null): number {
  if (asset.kind === "video" && asset.duration_us && asset.duration_us > 0) {
    const own = Math.min(asset.duration_us, MAX_BOOKEND_US);
    return Math.round(Math.max(Math.min(MIN_BOOKEND_US, own), Math.min(wantedUs ?? own, own)));
  }
  return clamp(wantedUs ?? PICTURE_BOOKEND_US);
}

function parse(project: Pick<Project, "assets">, raw: unknown): Bookend | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { asset_id, duration_us } = raw as Record<string, unknown>;
  const asset = mediaAsset(project, asset_id);
  if (!asset) return null;
  return { asset_id: String(asset_id), duration_us: bookendLength(asset, typeof duration_us === "number" && Number.isFinite(duration_us) ? duration_us : null) };
}

/** The intro and outro the project asks for; a lost or broken one is none. */
export function bookendsOf(project: Pick<Project, "assets" | "brief">): Bookends {
  const raw = (project.brief as { bookends?: Record<string, unknown> }).bookends ?? {};
  return { intro: parse(project, raw.intro), outro: parse(project, raw.outro) };
}

export const introUs = (project: Pick<Project, "assets" | "brief">): number => bookendsOf(project).intro?.duration_us ?? 0;

/** The clip of a bookend on the main video track. */
export function bookendClip(project: Pick<Project, "assets">, kind: BookendKind, bookend: Bookend, startUs: number): Clip {
  const asset = mediaAsset(project, bookend.asset_id);
  return {
    id: bookendClipId(kind),
    asset_id: bookend.asset_id,
    template_id: null,
    start_us: startUs,
    in_us: 0,
    out_us: bookend.duration_us,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    // No fade from or to black: "Fade in and out" is an export option (ADR 0091).
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: kind === "outro" ? { type: toClipType("fade"), duration_us: BOOKEND_JOINT_US } : null,
    // A video brings its own sound (a jingle, the channel's sting); the music is not under it.
    audio: asset?.kind === "video" ? { volume_db: 0, fade_in_us: 0, fade_out_us: kind === "outro" ? 1_500_000 : 300_000, ducking: false } : null,
    params: { bookend: kind },
  };
}

/**
 * The part of the timeline between the intro and the outro: where the narration, its music and
 * its ambience are. Read from the clips, so it is right for the timeline as it is.
 */
export function bodySpan(timeline: Timeline): { startUs: number; endUs: number } {
  const main = timeline.tracks.find((t) => t.kind === "main_video");
  let startUs = 0;
  let endUs = timeline.duration_us;
  for (const clip of main?.clips ?? []) {
    const kind = bookendOfClip(clip);
    if (kind === "intro") startUs = clipEnd(clip);
    if (kind === "outro") endUs = clip.start_us + (clip.transition_in?.duration_us ?? 0);
  }
  return { startUs, endUs: Math.max(startUs, endUs) };
}

/** The brief with these bookends (none of both removes the key). */
export function briefWithBookends(brief: Project["brief"], next: Bookends): Project["brief"] {
  const { bookends: _old, ...rest } = brief as { bookends?: unknown };
  if (!next.intro && !next.outro) return rest;
  return { ...rest, bookends: { intro: next.intro, outro: next.outro } };
}

/**
 * Puts new bookends onto an assembled timeline that the user may have edited: every clip and
 * marker moves by the change of the intro, the old bookend clips go, the new ones come, and the
 * first and last clips of the main video get the joint (or their fade back).
 */
export function shiftForBookends(project: Project, next: Bookends, fades: { in: number; out: number }): Timeline {
  const old = bookendsOf(project);
  const delta = (next.intro?.duration_us ?? 0) - (old.intro?.duration_us ?? 0);
  const timeline = project.timeline;
  const mainIndex = timeline.tracks.findIndex((t) => t.kind === "main_video");
  const tracks = timeline.tracks.map((track, index) => {
    let clips = track.clips.filter((c) => !(index === mainIndex && bookendOfClip(c))).map((c) => (delta ? { ...c, start_us: c.start_us + delta } : c));
    if (index !== mainIndex) return { ...track, clips };
    clips = [...clips].sort((a, b) => a.start_us - b.start_us);
    const first = clips[0];
    if (first && !!old.intro !== !!next.intro) {
      const sign = next.intro ? 1 : -1;
      const source = Math.round(BOOKEND_JOINT_US * first.speed);
      const isVideo = mediaAsset(project, first.asset_id)?.kind === "video";
      const moved: Clip = { ...first, start_us: first.start_us - sign * BOOKEND_JOINT_US };
      // Pictures keep in_us at 0; a video starts a little earlier or later in its source.
      if (isVideo && (sign < 0 || first.in_us >= source)) moved.in_us = first.in_us - sign * source;
      else moved.out_us = Math.max(1, first.out_us + sign * source);
      moved.transition_in = next.intro ? { type: toClipType("fade"), duration_us: BOOKEND_JOINT_US } : null;
      moved.fade_in_us = next.intro ? 0 : fades.in;
      clips[0] = moved;
    }
    if (clips.length && !!old.outro !== !!next.outro) {
      const lastIndex = clips.reduce((best, c, i) => (clipEnd(c) > clipEnd(clips[best]!) ? i : best), 0);
      clips[lastIndex] = { ...clips[lastIndex]!, fade_out_us: next.outro ? 0 : fades.out };
    }
    const bodyEnd = Math.max(0, ...clips.map(clipEnd));
    if (next.intro) clips.unshift(bookendClip(project, "intro", next.intro, 0));
    if (next.outro) clips.push(bookendClip(project, "outro", next.outro, Math.max(0, bodyEnd - BOOKEND_JOINT_US)));
    return { ...track, clips };
  });
  const markers = timeline.markers.map((m) => (delta ? { ...m, at_us: Math.max(0, m.at_us + delta) } : m));
  const outroClip = tracks[mainIndex]?.clips.find((c) => bookendOfClip(c) === "outro");
  const oldOutro = timeline.tracks[mainIndex]?.clips.find((c) => bookendOfClip(c) === "outro");
  // Without an outro the video ends where the old one began.
  const end = outroClip
    ? clipEnd(outroClip)
    : oldOutro
      ? oldOutro.start_us + (oldOutro.transition_in?.duration_us ?? 0) + delta
      : timeline.duration_us + delta;
  const longest = Math.max(0, ...tracks.flatMap((t) => t.clips.map(clipEnd)));
  return { duration_us: Math.max(end, longest), tracks, markers };
}
