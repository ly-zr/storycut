// Photo restoration: a picture clip is swapped for a copy the engine makes, larger with
// Real-ESRGAN (ADR 0054) or in color with DDColor (ADR 0055). The copy has the picture's shape,
// so the clip keeps its motion, transform, fades and filters; it remembers the original to go
// back.

import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { isKenBurns } from "./kenBurns";

export type RestoreStep = "upscaled" | "colorized";

/** What a restored clip keeps in `params.restore`. */
export interface RestoreMark {
  /** The original picture. */
  source: string;
  /** Its size before. */
  from: [number, number];
  upscaled?: boolean;
  colorized?: boolean;
}

/** Result of an image.colorize job. */
export interface ColorizeResult {
  needed: boolean;
  from: [number, number];
  /** How many hues the picture has: above 5 it is in color already. */
  spread: number;
  path?: string;
  width?: number;
  height?: number;
  model: string;
}

/** Result of an image.upscale job. */
export interface UpscaleResult {
  needed: boolean;
  from: [number, number];
  factor: number;
  path?: string;
  width?: number;
  height?: number;
  model: string;
}

export function restoreOf(clip: Clip): RestoreMark | null {
  const mark = clip.params?.restore as RestoreMark | undefined;
  if (!mark || typeof mark.source !== "string") return null;
  // Marks from before colorization only knew upscaling.
  return mark.upscaled === undefined && mark.colorized === undefined ? { ...mark, upscaled: true } : mark;
}

/** How far the clip zooms into its picture at most: Ken Burns zoom times its own scale. */
export function clipZoom(clip: Clip): number {
  const motion = isKenBurns(clip.motion) ? clip.motion : null;
  const kenBurns = motion ? Math.max(motion.from.zoom, motion.to.zoom, 1) : 1;
  return Math.min(4, kenBurns * Math.max(1, clip.transform.scale));
}

/** How many times larger the picture must be to fill the frame at the clip's zoom. */
export function wantedFactor(asset: MediaAsset, resolution: [number, number], zoom: number): number {
  if (!asset.width || !asset.height) return 1;
  return Math.max(resolution[0] / asset.width, resolution[1] / asset.height) * zoom;
}

/** Parameters of the image.upscale job for a picture clip. */
export function upscaleParams(project: Project, directory: string, clip: Clip): Record<string, unknown> | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || asset.kind !== "image") return null;
  const [width, height] = project.settings.resolution;
  return { directory, path: asset.path, width, height, zoom: clipZoom(clip) };
}

/** Parameters of the image.colorize job for a picture clip. */
export function colorizeParams(project: Project, directory: string, clip: Clip): Record<string, unknown> | null {
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!asset || asset.kind !== "image") return null;
  return { directory, path: asset.path };
}

/** The new picture (larger or in color): the original's source, author and license stay. */
export function restoredAsset(id: string, picture: MediaAsset, result: UpscaleResult | ColorizeResult): MediaAsset | null {
  if (!result.needed || !result.path || !result.width || !result.height) return null;
  return {
    id,
    kind: "image",
    path: result.path,
    proxy_path: null,
    width: result.width,
    height: result.height,
    duration_us: null,
    origin: { ...picture.origin },
  };
}

const findClip = (timeline: Timeline, clipId: string) => {
  const track = timeline.tracks.find((t) => t.clips.some((c) => c.id === clipId));
  return track ? { track, clip: track.clips.find((c) => c.id === clipId)! } : null;
};

export const upscaledAsset = restoredAsset;

/** The clip shows the new picture; everything else about it stays. */
export function applyRestore(timeline: Timeline, clipId: string, pictureId: string, made: MediaAsset, from: [number, number], step: RestoreStep): Timeline | null {
  const found = findClip(timeline, clipId);
  if (!found || found.track.locked || found.clip.asset_id !== pictureId || pictureId === made.id) return null;
  // Restored twice, the clip still goes back to the very first picture.
  const mark: RestoreMark = { ...(restoreOf(found.clip) ?? { source: pictureId, from }), [step]: true };
  return withClip(timeline, clipId, (c) => ({ ...c, asset_id: made.id, params: { ...c.params, restore: mark } }));
}

export const applyUpscale = (timeline: Timeline, clipId: string, pictureId: string, larger: MediaAsset, from: [number, number]) =>
  applyRestore(timeline, clipId, pictureId, larger, from, "upscaled");

export const applyColorize = (timeline: Timeline, clipId: string, pictureId: string, colored: MediaAsset, from: [number, number]) =>
  applyRestore(timeline, clipId, pictureId, colored, from, "colorized");

/** Back to the original picture. */
export function removeRestore(timeline: Timeline, clipId: string, assets: Project["assets"]): Timeline | null {
  const found = findClip(timeline, clipId);
  const mark = found ? restoreOf(found.clip) : null;
  if (!found || found.track.locked || !mark || !assets[mark.source]) return null;
  return withClip(timeline, clipId, (c) => {
    const params = { ...c.params };
    delete params.restore;
    return { ...c, asset_id: mark.source, params };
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
