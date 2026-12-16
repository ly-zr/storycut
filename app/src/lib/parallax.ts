// 2.5D parallax (ADR 0053): a picture clip becomes a video the engine renders from the
// picture's depth layers. The clip remembers its picture and Ken Burns motion, so the parallax
// can be taken back; preview and render both play the same video.

import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { isKenBurns, type KenBurnsMotion, type KenBurnsPattern } from "./kenBurns";
import { replaceClipAsset } from "./library";

export const PARALLAX_STRENGTHS = ["low", "medium", "high"] as const;
export type ParallaxStrength = (typeof PARALLAX_STRENGTHS)[number];

/** What a parallax clip keeps in `params.parallax`. */
export interface ParallaxMark {
  /** The picture the video was made from. */
  source: string;
  /** The clip's motion before, put back with the picture. */
  motion: Clip["motion"];
  pattern: KenBurnsPattern;
  strength: ParallaxStrength;
}

/** Result of an image.parallax job. */
export interface ParallaxResult {
  path: string;
  width: number;
  height: number;
  duration_us: number;
  model: string;
}

export function parallaxOf(clip: Clip): ParallaxMark | null {
  const mark = clip.params?.parallax as ParallaxMark | undefined;
  return mark && typeof mark.source === "string" ? mark : null;
}

const sourceSpan = (clip: Clip): number => clip.out_us - clip.in_us;

/** Parameters of the image.parallax job for a picture clip: its length, motion and centre. */
/** The engine's parallax knows the basic patterns; the newer ones map to the closest. */
export function parallaxPattern(motion: KenBurnsMotion | null): KenBurnsPattern {
  if (!motion) return "drift";
  const dx = motion.to.cx - motion.from.cx;
  const dy = motion.to.cy - motion.from.cy;
  switch (motion.pattern) {
    case "pan_zoom":
      return "zoom_in";
    case "diagonal":
    case "custom":
      if (motion.pattern === "custom" && Math.abs(motion.to.zoom - motion.from.zoom) > Math.max(Math.abs(dx), Math.abs(dy)))
        return motion.to.zoom > motion.from.zoom ? "zoom_in" : "zoom_out";
      if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) return dx < 0 ? "pan_left" : "pan_right";
      if (dy !== 0) return dy < 0 ? "pan_up" : "pan_down";
      return "drift";
    default:
      return motion.pattern;
  }
}

export function parallaxParams(
  project: Project,
  directory: string,
  clip: Clip,
  strength: ParallaxStrength,
): Record<string, unknown> | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || asset.kind !== "image") return null;
  const [width, height] = project.settings.resolution;
  const motion = isKenBurns(clip.motion) ? clip.motion : null;
  const pattern = parallaxPattern(motion);
  // The Ken Burns window travels between two centres; the parallax keeps the middle one.
  const center = motion ? [(motion.from.cx + motion.to.cx) / 2, (motion.from.cy + motion.to.cy) / 2] : [0.5, 0.5];
  return {
    directory,
    path: asset.path,
    duration_us: sourceSpan(clip),
    width,
    height,
    fps: project.settings.fps,
    pattern,
    strength,
    center,
  };
}

/** The video asset made from a picture: the picture's source, author and license stay. */
export function parallaxAsset(id: string, picture: MediaAsset, result: ParallaxResult): MediaAsset {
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

/** The clip shows the parallax video; its picture and motion are kept to go back. */
export function applyParallax(
  timeline: Timeline,
  clipId: string,
  video: MediaAsset,
  resolution: [number, number],
  strength: ParallaxStrength,
): Timeline | null {
  const old = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!old?.asset_id || parallaxOf(old)) return null;
  const next = replaceClipAsset(timeline, clipId, video, resolution);
  if (!next) return null;
  const motion = isKenBurns(old.motion) ? old.motion : null;
  const mark: ParallaxMark = { source: old.asset_id, motion: old.motion, pattern: motion?.pattern ?? "drift", strength };
  // The video covers the whole clip (rounded up to a frame): the clip keeps its length and fades.
  return withClip(next, clipId, (c) => ({
    ...c,
    out_us: c.in_us + sourceSpan(old),
    fade_in_us: old.fade_in_us,
    fade_out_us: old.fade_out_us,
    params: { ...c.params, parallax: mark },
  }));
}

/** Back to the picture with the motion it had. */
export function removeParallax(
  timeline: Timeline,
  clipId: string,
  assets: Project["assets"],
  resolution: [number, number],
): Timeline | null {
  const clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const mark = clip ? parallaxOf(clip) : null;
  const picture = mark ? (assets[mark.source] as MediaAsset | undefined) : undefined;
  if (!clip || !mark || !picture) return null;
  const next = replaceClipAsset(timeline, clipId, picture, resolution);
  if (!next) return null;
  return withClip(next, clipId, (c) => {
    const params = { ...c.params };
    delete params.parallax;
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
