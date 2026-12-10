// Image-to-video (ADR 0061, experimental): a picture clip becomes a short video a video model
// (Wan 2.2 in ComfyUI) makes from the picture. Like the parallax (ADR 0053), the clip remembers
// its picture and motion, so it can go back; preview and render both play the same video.

import type { Clip, MediaAsset, Project, Scene, Timeline } from "../engine/types";
import { bookendOfClip } from "./bookends";
import { isKenBurns } from "./kenBurns";
import { clipScenes, replaceClipAsset } from "./library";
import { parallaxOf } from "./parallax";

export const ANIMATE_SIZES = ["hd", "draft"] as const;
export type AnimateSize = (typeof ANIMATE_SIZES)[number];
/** The model makes at most 5 s; the engine slows it down at most twice (engine: MAX_DURATION_US). */
export const MAX_ANIMATE_US = 10_083_333;
/** Forward, then back: twice as long from one generation (engine: MAX_BOOMERANG_US). */
export const MAX_BOOMERANG_US = 20_083_333;
/** Wan makes 4n+1 frames at 24 fps, at most 121 (engine: providers/video/wan.py). */
const MODEL_FPS = 24;
const MODEL_MAX_FRAMES = 121;
/**
 * Rough minutes of a full 5 s clip on the reference laptop (RTX 4050, 6 GB), until real
 * measurements replace them. A shorter clip asks for fewer frames and takes less.
 */
export const MINUTES_PER_CLIP: Record<AnimateSize, number> = { hd: 35, draft: 12 };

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
  /** Played forward, then back. */
  boomerang?: boolean;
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
  /** A clip from a paid service (ADR 0071): what it cost, in USD. */
  cost_usd?: number | null;
  provider?: string;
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
  return sourceSpan(clip) > MAX_BOOMERANG_US ? "tooLong" : null;
}

/** A clip longer than the model's video slowed down twice can only play forward and back. */
export const needsBoomerang = (clip: Clip): boolean => sourceSpan(clip) > MAX_ANIMATE_US;

/** Frames the model makes for a clip (as the engine's frames_for). */
export function modelFrames(durationUs: number, boomerang: boolean): number {
  const needed = Math.ceil(((boomerang ? durationUs / 2 : durationUs) * MODEL_FPS) / 1e6 - 1e-6);
  const frames = 4 * Math.ceil(Math.max(0, needed - 1) / 4) + 1;
  return Math.max(17, Math.min(MODEL_MAX_FRAMES, frames));
}

/** Rough minutes the model takes for a clip; 480p is the draft. */
export function animateMinutes(durationUs: number, size: AnimateSize, boomerang: boolean): number {
  return Math.max(1, Math.round((MINUTES_PER_CLIP[size] * modelFrames(durationUs, boomerang)) / MODEL_MAX_FRAMES));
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
  boomerang = false,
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
    // A clip too long for slow motion alone always plays forward and back.
    boomerang: boomerang || needsBoomerang(clip),
  };
}

/** The video asset made from a picture: the picture's source, author and license stay. */
export function animateAsset(id: string, picture: MediaAsset, result: AnimateResult): MediaAsset {
  // The picture's own price is not the clip's: a paid clip carries what it cost (ADR 0071).
  const { cost_usd: _pictureCost, ...origin } = picture.origin;
  return {
    id,
    kind: "video",
    path: result.path,
    proxy_path: null,
    width: result.width,
    height: result.height,
    duration_us: result.duration_us,
    origin: result.cost_usd ? { ...origin, cost_usd: result.cost_usd } : origin,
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
  boomerang = false,
): Timeline | null {
  const old = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!old?.asset_id || animateOf(old) || parallaxOf(old)) return null;
  const next = replaceClipAsset(timeline, clipId, video, resolution);
  if (!next) return null;
  const mark: AnimateMark = { source: old.asset_id, motion: old.motion, prompt: result.prompt, seed: result.seed, model: result.model, size };
  if (boomerang || needsBoomerang(old)) mark.boomerang = true;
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

// -- choosing the scenes worth animating -----------------------------------------------------

export type AnimateReason = "opening" | "chapter" | "motion";

export interface AnimatePick {
  clip_id: string;
  start_us: number;
  duration_us: number;
  /** The words of the clip's first scene, to recognise it. */
  text: string;
  prompt: string;
  reasons: AnimateReason[];
  score: number;
  boomerang: boolean;
}

/**
 * Things that look alive when they move: water, fire, sky, crowds, flags, machines. Matched in
 * the storyboard's English image prompt.
 */
const MOTION_WORDS = [
  "sea", "ocean", "wave", "river", "waterfall", "water", "lake", "rain", "snow", "storm",
  "fire", "flame", "smoke", "steam", "fog", "mist", "cloud", "sky", "wind", "sunset", "sunrise",
  "crowd", "army", "troops", "soldiers", "battle", "march", "parade", "people",
  "flag", "banner", "sail", "ship", "boat", "train", "locomotive", "horse", "cavalry", "bird",
  "explosion", "candle", "torch", "forest", "field", "grass", "factory", "chimney",
];
const MOTION_RE = new RegExp(`\\b(${MOTION_WORDS.join("|")})s?\\b`, "gi");

/** How many words of motion the prompt has (each word once). */
export function motionHits(prompt: string): number {
  return new Set((prompt.toLowerCase().match(MOTION_RE) ?? []).map((w) => w.replace(/s$/, ""))).size;
}

/** A default number of clips to animate: about one every two minutes, 3 to 20. */
export const defaultAnimateCount = (durationUs: number): number => Math.max(3, Math.min(20, Math.round(durationUs / 120e6)));

/**
 * The picture clips of the main video most worth animating, in time order: the opening, the
 * start of each chapter and scenes with things that move. Picks keep apart (at least a fifth
 * of the even spacing) so the animated moments spread over the video.
 */
export function pickScenesToAnimate(project: Project, count: number): AnimatePick[] {
  const track = project.timeline.tracks.find((t) => t.kind === "main_video");
  if (!track || track.locked || count <= 0) return [];
  const clips = [...track.clips].filter((c) => !bookendOfClip(c)).sort((a, b) => a.start_us - b.start_us);
  const candidates: AnimatePick[] = [];
  let previousChapter: string | null = null;
  let first = true;
  for (const clip of clips) {
    const scenes: Scene[] = clipScenes(project, clip);
    const chapter: string | null = scenes[0]?.chapter_id ?? previousChapter;
    const chapterStart = chapter !== null && previousChapter !== null && chapter !== previousChapter;
    previousChapter = scenes[scenes.length - 1]?.chapter_id ?? chapter;
    const opening = first;
    first = false;
    if (animateBlocker(project, clip)) continue;
    const prompt = defaultMotionPrompt(project, clip);
    const hits = motionHits(prompt);
    const reasons: AnimateReason[] = [];
    if (opening) reasons.push("opening");
    if (chapterStart) reasons.push("chapter");
    if (hits) reasons.push("motion");
    const score = (opening ? 6 : 0) + (chapterStart ? 3 : 0) + Math.min(3, hits) * 1.5;
    candidates.push({
      clip_id: clip.id,
      start_us: clip.start_us,
      duration_us: sourceSpan(clip),
      text: scenes[0]?.text ?? "",
      prompt,
      reasons,
      score,
      boomerang: needsBoomerang(clip),
    });
  }
  const total = clips.length ? Math.max(...clips.map((c) => c.start_us + sourceSpan(c) / (c.speed || 1))) : 0;
  const gap = total / Math.max(1, count) / 5;
  const chosen: AnimatePick[] = [];
  const ranked = [...candidates].sort((a, b) => b.score - a.score || a.start_us - b.start_us);
  for (const strict of [true, false]) {
    for (const pick of ranked) {
      if (chosen.length >= count) break;
      if (chosen.includes(pick)) continue;
      if (strict && chosen.some((c) => Math.abs(c.start_us - pick.start_us) < gap)) continue;
      chosen.push(pick);
    }
  }
  return chosen.sort((a, b) => a.start_us - b.start_us);
}
