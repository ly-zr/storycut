// Drawing of the YouTube thumbnails on a canvas (ADR 0066): the frame fills 1280x720, a shade
// of the layout darkens the side the text stands on, the theme's accent bar marks it, and the
// text is set in the theme's display face in white with a dark outline. The background behind
// the text is measured before the text is drawn, for the readability check.

import type { EngineApi } from "../engine/api";
import { loadThemeFonts } from "../motion/graphics";
import type { Theme } from "../motion/types";
import {
  fitText,
  LINE_HEIGHT,
  meanLuminance,
  textBox,
  THUMB_H,
  THUMB_W,
  thumbnailFont,
  thumbProblems,
  type FittedText,
  type ThumbFrame,
  type Thumbnail,
  type ThumbProblem,
} from "./thumbnail";

type Ctx = CanvasRenderingContext2D;

export interface DrawnThumbnail {
  fitted: FittedText;
  problems: ThumbProblem[];
}

/** A video frame: the browser decodes the file and seeks to the moment. */
async function videoFrame(blob: Blob, atUs: number): Promise<ImageBitmap> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("cannot decode the video"));
    });
    const at = Math.min(Math.max(0, atUs / 1e6), Math.max(0, (video.duration || 0) - 0.05));
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("cannot decode the video"));
      video.currentTime = at;
    });
    return await createImageBitmap(video);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** The picture of a frame at full size; the lighter copy when the original cannot be read. */
export async function loadFrame(client: EngineApi, directory: string, frame: ThumbFrame): Promise<ImageBitmap> {
  if (!client.readMedia) throw new Error("no media in this engine");
  const read = async (path: string) => {
    const blob = await client.readMedia!(directory, path);
    return frame.kind === "video" ? videoFrame(blob, frame.at_us) : createImageBitmap(blob);
  };
  try {
    return await read(frame.path);
  } catch (e) {
    if (frame.proxy_path && frame.proxy_path !== frame.path) return read(frame.proxy_path);
    throw e;
  }
}

/** The picture fills the frame (cropped to 16:9 around its middle). */
function drawCover(ctx: Ctx, picture: CanvasImageSource & { width: number; height: number }): void {
  const scale = Math.max(THUMB_W / picture.width, THUMB_H / picture.height);
  const w = picture.width * scale;
  const h = picture.height * scale;
  ctx.drawImage(picture, (THUMB_W - w) / 2, (THUMB_H - h) / 2, w, h);
}

function drawShade(ctx: Ctx, layout: Thumbnail["layout"]): void {
  if (layout === "left") {
    const g = ctx.createLinearGradient(0, 0, THUMB_W, 0);
    g.addColorStop(0, "rgba(0,0,0,0.86)");
    g.addColorStop(0.45, "rgba(0,0,0,0.55)");
    g.addColorStop(0.75, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  } else if (layout === "bottom") {
    const g = ctx.createLinearGradient(0, THUMB_H, 0, 0);
    g.addColorStop(0, "rgba(0,0,0,0.9)");
    g.addColorStop(0.4, "rgba(0,0,0,0.55)");
    g.addColorStop(0.7, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  } else {
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
    const g = ctx.createRadialGradient(THUMB_W / 2, THUMB_H / 2, THUMB_H * 0.3, THUMB_W / 2, THUMB_H / 2, THUMB_W * 0.65);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,0.6)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  }
}

/** Draws one thumbnail at 1280x720 into `ctx`; `picture` null draws a plain dark ground. */
export function drawThumbnail(
  ctx: Ctx,
  picture: (CanvasImageSource & { width: number; height: number }) | null,
  thumb: Thumbnail,
  theme: Theme,
): DrawnThumbnail {
  ctx.save();
  ctx.fillStyle = "#11151c";
  ctx.fillRect(0, 0, THUMB_W, THUMB_H);
  if (picture && picture.width > 0 && picture.height > 0) drawCover(ctx, picture);
  drawShade(ctx, thumb.layout);

  const font = thumbnailFont(theme.fonts, theme.text.display.family);
  const fontAt = (size: number) => `${font.weight} ${size}px ${font.stack}`;
  const box = textBox(thumb.layout);
  const fitted = fitText(thumb.text, box, (text, size) => {
    ctx.font = fontAt(size);
    return ctx.measureText(text).width;
  });
  const lineH = fitted.size * LINE_HEIGHT;
  const blockH = fitted.lines.length * lineH;
  const top = box.valign === "bottom" ? box.y + box.h - blockH : box.y + (box.h - blockH) / 2;
  ctx.font = fontAt(fitted.size);
  const widest = Math.min(box.w, Math.max(0, ...fitted.lines.map((l) => ctx.measureText(l).width)));
  const left = box.align === "center" ? box.x + (box.w - widest) / 2 : box.x;

  // The background behind the letters, before they are drawn.
  let background = 0;
  if (fitted.lines.length && widest > 0) {
    const area = ctx.getImageData(Math.round(left), Math.round(top), Math.max(1, Math.round(widest)), Math.max(1, Math.round(blockH)));
    background = meanLuminance(area.data, 7);
  }

  // Accent bar: above the text, or under it when the text is centred.
  ctx.fillStyle = theme.palette.accent;
  if (fitted.lines.length) {
    if (box.align === "center") ctx.fillRect(THUMB_W / 2 - 80, top + blockH + 18, 160, 10);
    else ctx.fillRect(left, top - 34, 120, 12);
  }

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = box.align;
  ctx.lineJoin = "round";
  const anchor = box.align === "center" ? THUMB_W / 2 : box.x;
  fitted.lines.forEach((line, i) => {
    // The baseline sits about 0.82 of the size below the top of a line of capitals.
    const y = top + i * lineH + fitted.size * 0.86;
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = fitted.size * 0.18;
    ctx.shadowOffsetY = fitted.size * 0.04;
    ctx.strokeStyle = "rgba(0,0,0,0.88)";
    ctx.lineWidth = Math.max(6, fitted.size * 0.1);
    ctx.strokeText(line, anchor, y, box.w);
    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(line, anchor, y, box.w);
  });
  ctx.restore();
  return { fitted, problems: thumbProblems(thumb, fitted, background) };
}

/** A canvas of the given size (tests and workers have none: callers check first). */
export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

export const canvasPng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("cannot encode the picture"))), "image/png"));

const frameCache = new Map<string, Promise<ImageBitmap>>();
const FRAME_CACHE = 12;

/** loadFrame with a few recent pictures kept, so typing in the text does not read files again. */
export function cachedFrame(client: EngineApi, directory: string, frame: ThumbFrame): Promise<ImageBitmap> {
  const key = `${directory}|${frame.path}|${frame.at_us}`;
  let loading = frameCache.get(key);
  if (loading) {
    frameCache.delete(key);
  } else {
    loading = loadFrame(client, directory, frame);
    loading.catch(() => frameCache.delete(key));
  }
  frameCache.set(key, loading);
  while (frameCache.size > FRAME_CACHE) {
    const oldest = frameCache.keys().next().value!;
    void frameCache.get(oldest)?.then((b) => b.close(), () => undefined);
    frameCache.delete(oldest);
  }
  return loading;
}

/** One thumbnail as a PNG (for saving): fonts loaded, frame read, drawn at 1280x720. */
export async function thumbnailPng(client: EngineApi, directory: string, thumb: Thumbnail, theme: Theme): Promise<Blob> {
  await loadThemeFonts(theme);
  const picture = thumb.frame ? await cachedFrame(client, directory, thumb.frame).catch(() => null) : null;
  const canvas = makeCanvas(THUMB_W, THUMB_H);
  drawThumbnail(canvas.getContext("2d")!, picture, thumb, theme);
  return canvasPng(canvas);
}
