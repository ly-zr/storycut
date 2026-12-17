// Frames of graphics clips for the desktop render (ADR 0018). The Python render cannot run the
// templates, so the interface draws every template frame with the same code as the preview
// and hands it to the engine's cache: one PNG per distinct frame (with alpha, cropped to what
// it covers) and a manifest. A clip's cache key covers everything its frames depend on, but
// not where it lies on the timeline: moving or fading a clip never draws it again.

import type { EngineApi } from "../engine/api";
import type { Clip, Project } from "../engine/types";
import { drawTemplateFrame, frameRange, graphicClips, loadGraphicsAssets, paramsOf, tallIn, TEMPLATES, themeOf } from "./graphics";
import { loopFrames } from "./templates/atmosphere";
import type { Ctx2D } from "./scene";

/** Bump when baking itself changes (manifest, cropping). */
export const BAKE_VERSION = 1;

export interface GraphicsManifest {
  version: number;
  size: [number, number];
  fps: number;
  /** Template frame of `frames[0]`. */
  first: number;
  /** For every template frame from `first`: its picture in `pictures`, or -1 when empty. */
  frames: number[];
  /** Where each picture lies in the frame: x, y, width, height. */
  pictures: [number, number, number, number][];
  /**
   * A seamless loop of this many frames (atmosphere, ADR 0103): template frame n shows
   * `frames[n % loop]`, whatever the clip's length.
   */
  loop?: number;
}

/** Clip id → cache key of its frames; the render job reads the frames by these keys. */
export type GraphicsKeys = Record<string, string>;

async function sha(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

/** Template frames a clip's bake draws: its own range, or one loop of an atmosphere layer. */
export function bakeRange(clip: Clip, fps: number): { first: number; last: number; loop?: number } {
  if (TEMPLATES[clip.template_id ?? ""]?.atmosphere) {
    const loop = loopFrames(fps);
    return { first: 0, last: loop - 1, loop };
  }
  return frameRange(clip, fps);
}

/** What the frames of a clip depend on. */
export function bakeDescription(clip: Clip, project: Project, size: [number, number]): unknown {
  const tpl = TEMPLATES[clip.template_id ?? ""]!;
  const theme = themeOf(project.timeline);
  const fps = project.settings.fps;
  // An atmosphere loop depends on neither the clip's length, the theme nor the language: one
  // bake serves every clip of the same kind and amount.
  if (tpl.atmosphere) return { bake: BAKE_VERSION, template: [tpl.id, tpl.version], params: paramsOf(clip), loop: loopFrames(fps), fps, size };
  return {
    bake: BAKE_VERSION,
    template: [tpl.id, tpl.version],
    theme: [theme.id, theme.version],
    lang: project.language,
    params: paramsOf(clip),
    out_us: clip.out_us,
    range: frameRange(clip, fps),
    fps,
    size,
    // A Short's own tall layout (ADR 0089) draws other frames than the fitted wide one.
    ...(tallIn(tpl, size[0], size[1]) ? { tall: true } : {}),
  };
}

export const bakeKey = (clip: Clip, project: Project, size: [number, number]): Promise<string> =>
  sha(JSON.stringify(bakeDescription(clip, project, size)));

/** Two 32-bit FNV-1a hashes of the pixels and the box of what is not transparent. */
export function scanPixels(data: Uint8ClampedArray, w: number, h: number): { hash: string; box: [number, number, number, number] | null } {
  const px = new Uint32Array(data.buffer, data.byteOffset, w * h);
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let rowMin = -1;
    let rowMax = -1;
    for (let x = 0; x < w; x++) {
      const v = px[row + x]!;
      if (v >>> 24 === 0) continue; // alpha is the high byte (little-endian RGBA)
      if (rowMin < 0) rowMin = x;
      rowMax = x;
      a = Math.imul(a ^ v, 0x01000193) >>> 0;
      b = Math.imul(b ^ (v + row + x), 0x01000193) >>> 0;
    }
    if (rowMin >= 0) {
      if (rowMin < x0) x0 = rowMin;
      if (rowMax > x1) x1 = rowMax;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return { hash: "empty", box: null };
  return { hash: `${a.toString(16)}${b.toString(16)}:${x0},${y0},${x1},${y1}`, box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] };
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

function canvasOf(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function toPng(canvas: AnyCanvas): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type: "image/png" });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"));
}

export interface BakeProgress {
  done: number;
  total: number;
}

/**
 * Makes sure the engine has the frames of every visible graphics clip at `size`; draws and
 * uploads the ones it lacks. Returns the keys to pass to the render job.
 */
export async function bakeGraphics(
  api: EngineApi,
  directory: string,
  project: Project,
  size: [number, number],
  onProgress: (p: BakeProgress) => void = () => undefined,
  signal?: AbortSignal,
  only?: (clip: Clip) => boolean,
): Promise<GraphicsKeys> {
  const clips = graphicClips(project.timeline).filter((c) => !only || only(c));
  const keys: GraphicsKeys = {};
  // Engines without a graphics cache (web) draw the templates themselves.
  if (!clips.length || !api.graphicsMissing || !api.putGraphicsFrame || !api.commitGraphics) return keys;
  const byKey = new Map<string, Clip>();
  for (const clip of clips) {
    const key = await bakeKey(clip, project, size);
    keys[clip.id] = key;
    if (!byKey.has(key)) byKey.set(key, clip);
  }
  const missing = new Set(await api.graphicsMissing(directory, [...byKey.keys()]));
  const todo = [...byKey].filter(([key]) => missing.has(key));
  const fps = project.settings.fps;
  const total = todo.reduce((n, [, c]) => n + bakeRange(c, fps).last - bakeRange(c, fps).first + 1, 0);
  let done = 0;
  onProgress({ done, total });
  if (!todo.length) return keys;

  const theme = themeOf(project.timeline);
  await loadGraphicsAssets(
    theme,
    todo.map(([, c]) => c),
    project.language,
  );
  const [W, H] = size;
  const canvas = canvasOf(W, H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as Ctx2D;
  for (const [key, clip] of todo) {
    const { first, last, loop } = bakeRange(clip, fps);
    const manifest: GraphicsManifest = { version: BAKE_VERSION, size, fps, first, frames: [], pictures: [], ...(loop ? { loop } : {}) };
    const seen = new Map<string, number>();
    const uploads: Promise<void>[] = [];
    for (let n = first; n <= last; n++) {
      if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
      ctx.clearRect(0, 0, W, H);
      drawTemplateFrame(ctx, clip, theme, project.language, n, fps, W, H);
      const { hash, box } = scanPixels(ctx.getImageData(0, 0, W, H).data, W, H);
      let index = box ? seen.get(hash) : -1;
      if (index === undefined && box) {
        index = manifest.pictures.length;
        manifest.pictures.push(box);
        seen.set(hash, index);
        const crop = canvasOf(box[2], box[3]);
        (crop.getContext("2d") as Ctx2D).drawImage(canvas, box[0], box[1], box[2], box[3], 0, 0, box[2], box[3]);
        const picture = index;
        uploads.push(toPng(crop).then((png) => api.putGraphicsFrame!(directory, key, picture, png)));
        // Keep a few uploads in flight while the next frames are drawn.
        if (uploads.length >= 6) await Promise.all(uploads.splice(0));
      }
      manifest.frames.push(index ?? -1);
      done++;
      if (done % 4 === 0) {
        onProgress({ done, total });
        await new Promise((r) => setTimeout(r, 0)); // let the interface breathe
      }
    }
    await Promise.all(uploads);
    await api.commitGraphics(directory, key, manifest);
  }
  onProgress({ done: total, total });
  return keys;
}
