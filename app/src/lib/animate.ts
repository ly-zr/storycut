// Image-to-video (ADR 0061, experimental): a picture clip becomes a short video a video model
// (Wan 2.2 in ComfyUI) makes from the picture. Like the parallax (ADR 0053), the clip remembers
// its picture and motion, so it can go back; preview and render both play the same video.

import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { isKenBurns } from "./kenBurns";
import { clipScenes, replaceClipAsset } from "./library";
import { parallaxOf } from "./parallax";

export const ANIMATE_SIZES = ["hd", "draft"] as const;
export type AnimateSize = (typeof ANIMATE_SIZES)[number];
/** The model makes at most 5 s; the engine slows it down at most twice (engine: MAX_DURATION_US). */
export const MAX_ANIMATE_US = 10_083_333;

/** What an animated clip keeps in `params.animate`. */
export interface AnimateMark {
  /** The picture the video was made from. */
  source: string;
  /** The clip's motion before, put back with the picture. */
  motion: Clip["motion"];
  prompt: string;
  seed: number;
  model: string;
  size: AnimateSize;
}

/** Result of an image.animate job. */
export interface AnimateResult {
  path: string;
  width: number;
  height: number;
  duration_us: number;
  model: string;
  seed: number;
  prompt: string;
}

export function animateOf(clip: Clip): AnimateMark | null {
  const mark = clip.params?.animate as AnimateMark | undefined;
  return mark && typeof mark.source === "string" ? mark : null;
}

const sourceSpan = (clip: Clip): number => clip.out_us - clip.in_us;

/** Whether a clip can be animated: a picture, not a parallax, not longer than the model allows. */
export function animateBlocker(project: Project, clip: Clip): "notPicture" | "tooLong" | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || asset.kind !== "image" || parallaxOf(clip) || animateOf(clip)) return "notPicture";
  return sourceSpan(clip) > MAX_ANIMATE_US ? "tooLong" : null;
}

/** What should move: the storyboard's prompt of the clip's scene, or the picture's own prompt. */
export function defaultMotionPrompt(project: Project, clip: Clip): string {
  const scene = clipScenes(project, clip).find((s) => s.image_prompt.trim());
  if (scene) return scene.image_prompt.trim();
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  return asset?.origin.prompt?.trim() ?? "";
}

/** Parameters of the image.animate job for a picture clip: its length, size and centre. */
export function animateParams(
  project: Project,
  directory: string,
  clip: Clip,
  prompt: string,
  size: AnimateSize,
  seed: number | null = null,
): Record<string, unknown> | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || animateBlocker(project, clip)) return null;
  const [width, height] = project.settings.resolution;
  const motion = isKenBurns(clip.motion) ? clip.motion : null;
  // The Ken Burns window travels between two centres; the model starts from the middle one.
  const center = motion ? [(motion.from.cx + motion.to.cx) / 2, (motion.from.cy + motion.to.cy) / 2] : [0.5, 0.5];
  return {
    directory,
    path: asset.path,
    duration_us: sourceSpan(clip),
    width,
    height,
    fps: project.settings.fps,
    prompt: prompt.trim(),
    seed,
    size,
    center,
  };
}

/** The video asset made from a picture: the picture's source, author and license stay. */
export function animateAsset(id: string, picture: MediaAsset, result: AnimateResult): MediaAsset {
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

/** The clip shows the generated video; its picture and motion are kept to go back. */
export function applyAnimate(
  timeline: Timeline,
  clipId: string,
  video: MediaAsset,
  resolution: [number, number],
  result: AnimateResult,
  size: AnimateSize,
): Timeline | null {
  const old = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!old?.asset_id || animateOf(old) || parallaxOf(old)) return null;
  const next = replaceClipAsset(timeline, clipId, video, resolution);
  if (!next) return null;
  const mark: AnimateMark = { source: old.asset_id, motion: old.motion, prompt: result.prompt, seed: result.seed, model: result.model, size };
  // The video covers the whole clip (rounded up to a frame): the clip keeps its length and fades.
  return withClip(next, clipId, (c) => ({
    ...c,
    out_us: c.in_us + sourceSpan(old),
    fade_in_us: old.fade_in_us,
    fade_out_us: old.fade_out_us,
    params: { ...c.params, animate: mark },
  }));
}

/** Back to the picture with the motion it had. */
export function removeAnimate(
  timeline: Timeline,
  clipId: string,
  assets: Project["assets"],
  resolution: [number, number],
): Timeline | null {
  const clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const mark = clip ? animateOf(clip) : null;
  const picture = mark ? (assets[mark.source] as MediaAsset | undefined) : undefined;
  if (!clip || !mark || !picture) return null;
  const next = replaceClipAsset(timeline, clipId, picture, resolution);
  if (!next) return null;
  return withClip(next, clipId, (c) => {
    const params = { ...c.params };
    delete params.animate;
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
