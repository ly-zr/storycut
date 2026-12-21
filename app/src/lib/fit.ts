// "Picture on a blurred background" (ADR 0088): a Short cut from a long video shows its 16:9
// pictures whole, across the width of the 9:16 frame, over a blurred and darkened copy of the
// same picture that fills the frame. A clip asks for it with `params.fit = "blur"`.
//
// The clip frame is made first — background, then the picture in its box — and from there on
// the clip goes through the usual steps (filters, fade, placement, transitions) as if that
// frame were its source. The WebGL and canvas previews and the Python render
// (render/compositor.py) build it with the same numbers from here.

import type { Clip } from "../engine/types";
import type { Rect } from "./kenBurns";
import { clipWindow } from "./transform";

export const FIT_BLUR = "blur";
/** The shape the picture keeps: the long video's frame, so Ken Burns shows what it showed there. */
export const FIT_ASPECT = 16 / 9;
/** The background is blurred at this fraction of the frame's size (cheap, and smooth when scaled up). */
export const FIT_BG_SCALE = 1 / 8;
/** Blur of the background: sigma as a fraction of the frame's height. */
export const FIT_BG_SIGMA = 0.02;
/** The background is darkened to this share of its brightness. */
export const FIT_BG_DIM = 0.55;

export const isBlurFit = (clip: Clip): boolean => clip.params?.fit === FIT_BLUR;

/** Where the picture lands in a w × h frame: as wide as the frame, centred. */
export function fitBox(w: number, h: number): Rect {
  const bh = Math.min(h, w / FIT_ASPECT);
  const bw = Math.min(w, bh * FIT_ASPECT);
  return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh };
}

/** The window of the picture shown in the box at `t` (crop and Ken Burns in the long frame's shape). */
export const fitWindow = (clip: Clip, t: number, source: { width: number; height: number }): Rect => clipWindow(clip, t, source, FIT_ASPECT);

/** The window of the background: the still, centred cover of the frame. */
export const fitBackgroundWindow = (clip: Clip, source: { width: number; height: number }, aspect: number): Rect =>
  clipWindow({ ...clip, motion: null }, clip.start_us, source, aspect);

/** Size of the small background canvas for a w × h frame. */
export const fitBackgroundSize = (w: number, h: number): [number, number] => [Math.max(1, Math.round(w * FIT_BG_SCALE)), Math.max(1, Math.round(h * FIT_BG_SCALE))];

/** The clip as it is drawn from its ready fit frame: the frame is the whole source, no motion or crop. */
export const flatClip = (clip: Clip): Clip => ({
  ...clip,
  motion: null,
  transform: { ...clip.transform, crop: [0, 0, 0, 0] },
});
