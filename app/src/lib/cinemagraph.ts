// Animated photos by mask (ADR 0105): the engine moves clouds, water or fire of a picture in a
// seamless loop and returns a video. Like a parallax clip, the clip keeps its picture and motion
// so the animation can be taken back; preview and render both play the same video.

import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { isKenBurns } from "./kenBurns";
import { replaceClipAsset } from "./library";

export const CINEMAGRAPH_KINDS = ["clouds", "water", "fire"] as const;
export type CinemagraphKind = (typeof CINEMAGRAPH_KINDS)[number];
export const CINEMAGRAPH_STRENGTHS = ["low", "medium", "high"] as const;
export type CinemagraphStrength = (typeof CINEMAGRAPH_STRENGTHS)[number];
export const CINEMAGRAPH_AREAS = ["auto", "top", "bottom", "left", "right"] as const;
export type CinemagraphArea = (typeof CINEMAGRAPH_AREAS)[number];

/** Part of the frame the movement stays in: left, top, right, bottom (fractions). */
const AREA_BOXES: Record<CinemagraphArea, [number, number, number, number] | null> = {
  auto: null,
  top: [0, 0, 1, 0.55],
  bottom: [0, 0.45, 1, 1],
  left: [0, 0, 0.55, 1],
  right: [0.45, 0, 1, 1],
};

export interface CinemagraphMark {
  source: string;
  motion: Clip["motion"];
  kind: CinemagraphKind;
  strength: CinemagraphStrength;
}

export interface CinemagraphResult {
  path: string;
  width: number;
  height: number;
  duration_us: number;
}

export function cinemagraphOf(clip: Clip): CinemagraphMark | null {
  const mark = clip.params?.cinemagraph as CinemagraphMark | undefined;
  return mark && typeof mark.source === "string" ? mark : null;
}

const sourceSpan = (clip: Clip): number => clip.out_us - clip.in_us;

/** Parameters of the image.cinemagraph job for a picture clip. */
export function cinemagraphParams(
  project: Project,
  directory: string,
  clip: Clip,
  kind: CinemagraphKind,
  strength: CinemagraphStrength,
  area: CinemagraphArea = "auto",
): Record<string, unknown> | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || asset.kind !== "image") return null;
  const [width, height] = project.settings.resolution;
  const motion = isKenBurns(clip.motion) ? clip.motion : null;
  const center = motion ? [(motion.from.cx + motion.to.cx) / 2, (motion.from.cy + motion.to.cy) / 2] : [0.5, 0.5];
  return {
    directory,
    path: asset.path,
    duration_us: sourceSpan(clip),
    width,
    height,
    fps: project.settings.fps,
    kind,
    strength,
    center,
    area: AREA_BOXES[area],
  };
}

/** The video asset made from a picture keeps the picture's source, author and license. */
export function cinemagraphAsset(id: string, picture: MediaAsset, result: CinemagraphResult): MediaAsset {
  return {
    id,
    kind: "video",
    path: result.path,
    proxy_path: null,
    width: result.width,
    height: result.height,
    duration_us: result.duration_us,
    origin: { ...picture.origin },
  };
}

export function applyCinemagraph(
  timeline: Timeline,
  clipId: string,
  video: MediaAsset,
  resolution: [number, number],
  kind: CinemagraphKind,
  strength: CinemagraphStrength,
): Timeline | null {
  const old = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!old?.asset_id || cinemagraphOf(old) || old.params?.parallax) return null;
  const next = replaceClipAsset(timeline, clipId, video, resolution);
  if (!next) return null;
  const mark: CinemagraphMark = { source: old.asset_id, motion: old.motion, kind, strength };
  return withClip(next, clipId, (c) => ({
    ...c,
    out_us: c.in_us + sourceSpan(old),
    fade_in_us: old.fade_in_us,
    fade_out_us: old.fade_out_us,
    params: { ...c.params, cinemagraph: mark },
  }));
}

export function removeCinemagraph(
  timeline: Timeline,
  clipId: string,
  assets: Project["assets"],
  resolution: [number, number],
): Timeline | null {
  const clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const mark = clip ? cinemagraphOf(clip) : null;
  const picture = mark ? (assets[mark.source] as MediaAsset | undefined) : undefined;
  if (!clip || !mark || !picture) return null;
  const next = replaceClipAsset(timeline, clipId, picture, resolution);
  if (!next) return null;
  return withClip(next, clipId, (c) => {
    const params = { ...c.params };
    delete params.cinemagraph;
    return { ...c, motion: mark.motion ?? c.motion, params };
  });
}

function withClip(timeline: Timeline, clipId: string, change: (clip: Clip) => Clip): Timeline {
  return {
    ...timeline,
    tracks: timeline.tracks.map((t) =>
      t.clips.some((c) => c.id === clipId) ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? change(c) : c)) } : t,
    ),
  };
}
