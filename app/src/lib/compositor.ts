// Canvas preview of the main video track: crop, Ken Burns motion, filters, fades, placement
// and transitions, drawn with the same formulas the render uses (kenBurns.ts, transform.ts,
// filters.ts, transitions.ts). The
// preview and the web export draw with glCompositor.ts (WebGL 2) and fall back to this one.

import type { Clip } from "../engine/types";
import { FIT_BG_DIM, FIT_BG_SCALE, FIT_BG_SIGMA, fitBackgroundSize, fitBackgroundWindow, fitBox, fitWindow, flatClip, isBlurFit } from "./fit";
import { applyToImageData, blurSigma, grainFrame, isPointwiseIdentity, lookOf, type Lut } from "./filters";
import { clipWindow, forwardPlacement, isPlacementIdentity, normalizeTransform } from "./transform";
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

  private pad: HTMLCanvasElement | null = null;

  /** A scratch canvas of the size, for blurring with extended edges. */
  private padded(w: number, h: number): Ctx {
    if (!this.pad || this.pad.width !== w || this.pad.height !== h) this.pad = makeCanvas(w, h);
    return this.pad.getContext("2d")!;
  }

  private fitLayers: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] | null = null;

  /**
   * The clip frame of a picture on a blurred background (fit.ts, ADR 0088): the background
   * blurred small and scaled up, darkened, then the picture across the width.
   */
  private fitFrame(clip: Clip, t: number, source: FrameSource): FrameSource {
    const { w, h } = this;
    const [sw, sh] = fitBackgroundSize(w, h);
    const sigma = FIT_BG_SIGMA * h * FIT_BG_SCALE;
    const m = Math.ceil(sigma * 3);
    if (!this.fitLayers || this.fitLayers[0].width !== w || this.fitLayers[0].height !== h || this.fitLayers[2].width !== sw) {
      this.fitLayers = [makeCanvas(w, h), makeCanvas(sw + 2 * m, sh + 2 * m), makeCanvas(sw, sh)];
    }
    const [frameCanvas, padCanvas, blurCanvas] = this.fitLayers;
    // The background small, its edges repeated outward so the blur does not fade them to black.
    const pad = padCanvas.getContext("2d")!;
    pad.imageSmoothingQuality = "high";
    pad.fillStyle = "#000";
    pad.fillRect(0, 0, padCanvas.width, padCanvas.height);
    const bg = fitBackgroundWindow(clip, source, w / h);
    pad.drawImage(source.image, bg.x, bg.y, bg.w, bg.h, m, m, sw, sh);
    if (m > 0) {
      pad.drawImage(padCanvas, m, m, 1, sh, 0, m, m, sh);
      pad.drawImage(padCanvas, m + sw - 1, m, 1, sh, m + sw, m, m, sh);
      pad.drawImage(padCanvas, 0, m, sw + 2 * m, 1, 0, 0, sw + 2 * m, m);
      pad.drawImage(padCanvas, 0, m + sh - 1, sw + 2 * m, 1, 0, m + sh, sw + 2 * m, m);
    }
    const blurred = blurCanvas.getContext("2d")!;
    blurred.filter = `blur(${sigma.toFixed(2)}px)`;
    blurred.drawImage(padCanvas, -m, -m);
    blurred.filter = "none";
    const ctx = frameCanvas.getContext("2d")!;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(blurCanvas, 0, 0, sw, sh, 0, 0, w, h);
    ctx.fillStyle = `rgba(0,0,0,${(1 - FIT_BG_DIM).toFixed(4)})`;
    ctx.fillRect(0, 0, w, h);
    const win = fitWindow(clip, t, source);
    const box = fitBox(w, h);
    ctx.drawImage(source.image, win.x, win.y, win.w, win.h, box.x, box.y, box.w, box.h);
    return { image: frameCanvas, width: w, height: h };
  }

  /** One clip at `t` on black: motion, filters (blur by the canvas, the rest per pixel), then its fade. */
  private drawClip(ctx: Ctx, clip: Clip, t: number, source: FrameSource | null, lutOf?: (path: string) => Lut | null): void {
    if (source && isBlurFit(clip)) {
      source = this.fitFrame(clip, t, source);
      clip = flatClip(clip);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.w, this.h);
    if (!source) return;
    const rect = clipWindow(clip, t, source, this.w / this.h);
    const look = lookOf(clip.filters);
    const pointwise = !isPointwiseIdentity(look);
    const sigma = blurSigma(look, this.h);
    ctx.globalAlpha = pointwise ? 1 : fadeAt(clip, t);
    ctx.imageSmoothingQuality = "high";
    if (sigma > 0) {
      // The canvas blurs transparency in from outside the frame; the shader and the render
      // repeat the edge pixels instead, so the frame is drawn with its edges extended first.
      const m = Math.ceil(sigma * 3);
      const pad = this.padded(this.w + 2 * m, this.h + 2 * m);
      pad.imageSmoothingQuality = "high";
      pad.fillStyle = "#000";
      pad.fillRect(0, 0, pad.canvas.width, pad.canvas.height);
      pad.drawImage(source.image, rect.x, rect.y, rect.w, rect.h, m, m, this.w, this.h);
      pad.drawImage(pad.canvas, m, m, 1, this.h, 0, m, m, this.h);
      pad.drawImage(pad.canvas, m + this.w - 1, m, 1, this.h, m + this.w, m, m, this.h);
      pad.drawImage(pad.canvas, 0, m, this.w + 2 * m, 1, 0, 0, this.w + 2 * m, m);
      pad.drawImage(pad.canvas, 0, m + this.h - 1, this.w + 2 * m, 1, 0, m + this.h, this.w + 2 * m, m);
      ctx.filter = `blur(${sigma.toFixed(2)}px)`;
      ctx.drawImage(pad.canvas, -m, -m);
      ctx.filter = "none";
    } else {
      ctx.drawImage(source.image, rect.x, rect.y, rect.w, rect.h, 0, 0, this.w, this.h);
    }
    ctx.globalAlpha = 1;
    if (pointwise) {
      const image = ctx.getImageData(0, 0, this.w, this.h);
      const lut = look.lut && lutOf ? lutOf(look.lut.path) : null;
      applyToImageData(image.data, this.w, this.h, look, lut, grainFrame(t), fadeAt(clip, t));
      ctx.putImageData(image, 0, 0);
    }
  }

  private placeLayer: HTMLCanvasElement | null = null;

  /** A clip with its placement: drawn into a scratch canvas, then scaled, rotated and moved onto black. */
  private drawPlaced(ctx: Ctx, clip: Clip, t: number, source: FrameSource | null, lutOf?: (path: string) => Lut | null): void {
    const tr = normalizeTransform(clip.transform);
    if (isPlacementIdentity(tr) || !source) {
      this.drawClip(ctx, clip, t, source, lutOf);
      return;
    }
    if (!this.placeLayer || this.placeLayer.width !== this.w || this.placeLayer.height !== this.h) {
      this.placeLayer = makeCanvas(this.w, this.h);
    }
    const frame = this.placeLayer.getContext("2d")!;
    this.drawClip(frame, clip, t, source, lutOf);
    const m = forwardPlacement(tr, this.w, this.h);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.imageSmoothingQuality = "high";
    ctx.setTransform(m.xx, m.yx, m.xy, m.yy, m.x0, m.y0);
    ctx.drawImage(this.placeLayer, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Draws the frame at `t` from the clips of the main video track. */
  draw(clips: Clip[], t: number, sourceOf: (clip: Clip) => FrameSource | null, lutOf?: (path: string) => Lut | null): void {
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
      this.drawPlaced(ctx, b, t, sourceOf(b), lutOf);
      return;
    }
    const la = this.layer(0);
    const lb = this.layer(1);
    this.drawPlaced(la, a, t, sourceOf(a), lutOf);
    this.drawPlaced(lb, b, t, sourceOf(b), lutOf);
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
