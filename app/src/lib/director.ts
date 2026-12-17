// The AI director's camera (ADR 0119): where the storyboard said the words point at a detail,
// the picture's motion heads for it and, rarely, the rest of the frame darkens. Scenes
// without directions keep the automatic motion.
import type { Scene } from "../engine/types";
import { buildMotion, type KenBurnsMotion, type KenBurnsPattern } from "./kenBurns";

export interface DirectorCamera {
  move?: KenBurnsPattern;
  focus?: string;
  highlight?: boolean;
}

const MOVES: KenBurnsPattern[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "pan_up", "pan_down", "diagonal", "pan_zoom"];

/** Where a detail named by a word sits in the picture, 0..1. */
export const FOCUS_POINTS: Record<string, { cx: number; cy: number }> = {
  center: { cx: 0.5, cy: 0.45 },
  left: { cx: 0.25, cy: 0.45 },
  right: { cx: 0.75, cy: 0.45 },
  top: { cx: 0.5, cy: 0.25 },
  bottom: { cx: 0.5, cy: 0.75 },
  top_left: { cx: 0.25, cy: 0.25 },
  top_right: { cx: 0.75, cy: 0.25 },
  bottom_left: { cx: 0.25, cy: 0.75 },
  bottom_right: { cx: 0.75, cy: 0.75 },
};

/** The director's camera of a scene, or null where it gave none. */
export function directorCamera(scene: Scene | undefined): DirectorCamera | null {
  const raw = (scene?.motion.params as Record<string, unknown> | undefined)?.director;
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: DirectorCamera = {};
  if (MOVES.includes(r.move as KenBurnsPattern)) out.move = r.move as KenBurnsPattern;
  if (typeof r.focus === "string" && FOCUS_POINTS[r.focus]) out.focus = r.focus;
  if (r.highlight === true && out.focus) out.highlight = true;
  return out.move || out.focus ? out : null;
}

/** The motion the director asked for; a highlighted detail is always zoomed into. */
export function directorMotion(
  camera: DirectorCamera,
  durationUs: number,
  srcW: number,
  srcH: number,
  outAspect: number,
  random: () => number,
  lively = false,
): KenBurnsMotion {
  const focus = camera.focus ? FOCUS_POINTS[camera.focus] : undefined;
  const pattern: KenBurnsPattern = camera.highlight ? "zoom_in" : (camera.move ?? "zoom_in");
  return buildMotion({ pattern, lively, easing: "ease", ...(focus ? { focus } : {}) }, durationUs, srcW, srcH, outAspect, random);
}

/** The darkening around a highlighted detail: the zoom ends on it, so it sits mid-frame. */
export function directorArea(camera: DirectorCamera): { type: string; params: Record<string, unknown> } | null {
  if (!camera.highlight) return null;
  return { type: "area", params: { x: 0.5, y: 0.5, w: 0.45, h: 0.6, amount: 0.5, soft: 0.1 } };
}
