// Canvas preview of the main video track: Ken Burns motion, fades and transitions, drawn with
// the same formulas the FFmpeg render uses (kenBurns.ts, transitions.ts). Stage 2 replaces it
// with the WebGL preview of the editor; until then this is what the wizard and editor show.

import type { Clip } from "../engine/types";
import { isKenBurns, motionRect, viewRect } from "./kenBurns";
import { fromClipType, maskShape, mixAt, slideOffsets, type TransitionType } from "./transitions";

/** A decoded picture or a video element positioned at the right time. */
export interface FrameSource {
  image: CanvasImageSource;
  width: number;
  height: number;
}

export const clipLength = (clip: Clip): number => Math.round((clip.out_us - clip.in_us) / clip.speed);
export const clipEnd = (clip: Clip): number => clip.start_us + clipLength(clip);

/** Clips on screen at `t` (sorted by start); binary search keeps 700-clip tracks fast. */
export function clipsAt(clips: Clip[], t: number): Clip[] {
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clips[mid]!.start_us <= t) lo = mid + 1;
    else hi = mid;
  }
  // Clips overlap only during transitions, so looking two back is enough.
  const out: Clip[] = [];
  for (let i = Math.max(0, lo - 3); i < lo; i++) {
    const clip = clips[i]!;
    if (clip.start_us <= t && t < clipEnd(clip)) out.push(clip);
  }
  return out;
}

/** Where a clip's source is at timeline time `t`, in microseconds of the source. */
export const sourceTime = (clip: Clip, t: number): number => clip.in_us + (t - clip.start_us) * clip.speed;

/** Opacity of a clip's fade in and out at `t` (over black). */
export function fadeAt(clip: Clip, t: number): number {
  const local = t - clip.start_us;
  const length = clipLength(clip);
  let alpha = 1;
  if (clip.fade_in_us > 0) alpha = Math.min(alpha, local / clip.fade_in_us);
  if (clip.fade_out_us > 0) alpha = Math.min(alpha, (length - local) / clip.fade_out_us);
  return Math.max(0, Math.min(1, alpha));
}

type Ctx = CanvasRenderingContext2D;

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

const STOPS = 32;

export class Compositor {
  private layers: [HTMLCanvasElement, HTMLCanvasElement] | null = null;

  constructor(private readonly ctx: Ctx) {}

  private get w() {
    return this.ctx.canvas.width;
  }
  private get h() {
    return this.ctx.canvas.height;
  }

  private layer(i: 0 | 1): Ctx {
    if (!this.layers || this.layers[0].width !== this.w || this.layers[0].height !== this.h) {
      this.layers = [makeCanvas(this.w, this.h), makeCanvas(this.w, this.h)];
    }
    return this.layers[i].getContext("2d")!;
  }

  /** One clip at `t` on black: motion, then its fade. */
  private drawClip(ctx: Ctx, clip: Clip, t: number, source: FrameSource | null): void {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.w, this.h);
    if (!source) return;
    const aspect = this.w / this.h;
    const u = (t - clip.start_us) / Math.max(1, clipLength(clip));
    const rect = isKenBurns(clip.motion)
      ? motionRect(clip.motion, u, source.width, source.height, aspect)
      : viewRect({ zoom: 1, cx: 0.5, cy: 0.5 }, source.width, source.height, aspect);
    ctx.globalAlpha = fadeAt(clip, t);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source.image, rect.x, rect.y, rect.w, rect.h, 0, 0, this.w, this.h);
    ctx.globalAlpha = 1;
  }

  /** Draws the frame at `t` from the clips of the main video track. */
  draw(clips: Clip[], t: number, sourceOf: (clip: Clip) => FrameSource | null): void {
    const ctx = this.ctx;
    const active = clipsAt(clips, t);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    if (!active.length) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, this.w, this.h);
      return;
    }
    const b = active[active.length - 1]!;
    const a = active.length > 1 ? active[active.length - 2]! : null;
    const type = fromClipType(b.transition_in?.type);
    const duration = b.transition_in?.duration_us ?? 0;
    if (!a || !type || duration <= 0 || t >= b.start_us + duration) {
      this.drawClip(ctx, b, t, sourceOf(b));
      return;
    }
    const la = this.layer(0);
    const lb = this.layer(1);
    this.drawClip(la, a, t, sourceOf(a));
    this.drawClip(lb, b, t, sourceOf(b));
    this.mix(type, (t - b.start_us) / duration, la.canvas, lb.canvas);
  }

  private mix(type: TransitionType, p: number, A: HTMLCanvasElement, B: HTMLCanvasElement): void {
    const ctx = this.ctx;
    const { w, h } = this;
    const shape = maskShape(type);
    if (shape === "slide") {
      const off = slideOffsets(type as "slideleft" | "slideright", p);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(A, off.a * w, 0);
      ctx.drawImage(B, off.b * w, 0);
      return;
    }
    if (shape === "none") {
      // a·A + b·B + c, added up over a plain colour.
      const m = mixAt(type, p, 0, 0, w, h);
      const level = Math.round(m.c * 255);
      ctx.fillStyle = `rgb(${level},${level},${level})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = m.a;
      ctx.drawImage(A, 0, 0);
      ctx.globalAlpha = m.b;
      ctx.drawImage(B, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      return;
    }
    // A, then B through a mask holding B's weight at every pixel.
    ctx.drawImage(A, 0, 0);
    const bctx = B.getContext("2d")!;
    if (type === "wipeleft" || type === "wiperight") {
      // Hard edge: B shows right of w·(1−p) (wipeleft) or left of w·p (wiperight).
      if (type === "wipeleft") bctx.clearRect(0, 0, Math.round(w * (1 - p)), h);
      else bctx.clearRect(Math.round(w * p), 0, w, h);
    } else {
      bctx.globalCompositeOperation = "destination-in";
      const gradient =
        shape === "horizontal"
          ? bctx.createLinearGradient(0, 0, w, 0)
          : bctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w / 2, h / 2));
      for (let i = 0; i <= STOPS; i++) {
        const k = i / STOPS;
        const weight =
          shape === "horizontal"
            ? mixAt(type, p, k * (w - 1), 0, w, h).b
            : mixAt(type, p, w / 2 + k * Math.hypot(w / 2, h / 2), h / 2, w, h).b;
        gradient.addColorStop(k, `rgba(0,0,0,${weight.toFixed(4)})`);
      }
      bctx.fillStyle = gradient;
      bctx.fillRect(0, 0, w, h);
    }
    bctx.globalCompositeOperation = "source-over";
    ctx.drawImage(B, 0, 0);
  }
}
