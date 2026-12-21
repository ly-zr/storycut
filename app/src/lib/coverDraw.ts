// Drawing a Short's cover (ADR 0089) and choosing its best frame on a canvas. The frame fills
// 1080×1920; a wide picture lies across the width over a blurred copy of itself, as in the
// Short. The title is set like the YouTube thumbnails (ADR 0066): the theme's display face,
// capitals, white with a dark outline, on a shade at the top.

import type { EngineApi } from "../engine/api";
import { loadThemeFonts } from "../motion/graphics";
import type { Theme } from "../motion/types";
import { bestIndex, COVER_BOX, COVER_H, COVER_W, coverCandidates, coverCrop, coverText, frameScore, frameStats, PROBE_H, PROBE_W } from "./cover";
import { fitText, LINE_HEIGHT, thumbnailFont, type ThumbFrame } from "./thumbnail";
import { cachedFrame, canvasPng, makeCanvas } from "./thumbnailDraw";

type Ctx = CanvasRenderingContext2D;
type Picture = CanvasImageSource & { width: number; height: number };

/** The picture over the whole cover: cut to it, or (when wide) across it on a blurred copy. */
function drawPicture(ctx: Ctx, picture: Picture, w: number, h: number): void {
  const crop = coverCrop(picture.width, picture.height);
  if (picture.width > picture.height) {
    ctx.save();
    ctx.filter = `blur(${Math.round(h * 0.02)}px) brightness(0.55)`;
    ctx.drawImage(picture, crop.sx, crop.sy, crop.sw, crop.sh, -w * 0.05, -h * 0.05, w * 1.1, h * 1.1);
    ctx.restore();
    const ph = (w * picture.height) / picture.width;
    ctx.drawImage(picture, 0, h * 0.55 - ph / 2, w, ph);
    return;
  }
  ctx.drawImage(picture, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
}

/** Draws a cover at 1080×1920: the picture (or a dark ground) and the title. */
export function drawCover(ctx: Ctx, picture: Picture | null, title: string, theme: Theme): void {
  ctx.save();
  ctx.fillStyle = "#11151c";
  ctx.fillRect(0, 0, COVER_W, COVER_H);
  if (picture && picture.width > 0 && picture.height > 0) drawPicture(ctx, picture, COVER_W, COVER_H);
  const text = coverText(title);
  if (text) {
    const shade = ctx.createLinearGradient(0, 0, 0, COVER_H * 0.55);
    shade.addColorStop(0, "rgba(0,0,0,0.75)");
    shade.addColorStop(0.6, "rgba(0,0,0,0.35)");
    shade.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, COVER_W, COVER_H * 0.55);
    const font = thumbnailFont(theme.fonts, theme.text.display.family);
    const fontAt = (size: number) => `${font.weight} ${size}px ${font.stack}`;
    const box = COVER_BOX;
    const fitted = fitText(text, box, (line, size) => {
      ctx.font = fontAt(size);
      return ctx.measureText(line).width;
    });
    const lineH = fitted.size * LINE_HEIGHT;
    const top = box.y + (box.h - fitted.lines.length * lineH) / 2;
    ctx.font = fontAt(fitted.size);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    fitted.lines.forEach((line, i) => {
      const y = top + i * lineH + fitted.size * 0.86;
      ctx.shadowColor = "rgba(0,0,0,0.6)";
      ctx.shadowBlur = fitted.size * 0.18;
      ctx.strokeStyle = "rgba(0,0,0,0.88)";
      ctx.lineWidth = Math.max(6, fitted.size * 0.1);
      ctx.strokeText(line, COVER_W / 2, y, box.w);
      ctx.shadowColor = "transparent";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, COVER_W / 2, y, box.w);
    });
    ctx.fillStyle = theme.palette.accent;
    ctx.fillRect(COVER_W / 2 - 90, top + fitted.lines.length * lineH + 26, 180, 12);
  }
  ctx.restore();
}

/** Scores the first frames of a Short on small copies; the best one, or null when none could be read. */
export async function bestCoverFrame(client: EngineApi, directory: string, frames: readonly ThumbFrame[]): Promise<ThumbFrame | null> {
  const candidates = coverCandidates(frames);
  const probe = makeCanvas(PROBE_W, PROBE_H);
  const ctx = probe.getContext("2d", { willReadFrequently: true })!;
  const scores: (number | null)[] = [];
  for (const [i, frame] of candidates.entries()) {
    try {
      const picture = await cachedFrame(client, directory, frame);
      ctx.clearRect(0, 0, PROBE_W, PROBE_H);
      const crop = coverCrop(picture.width, picture.height);
      ctx.drawImage(picture, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, PROBE_W, PROBE_H);
      const stats = frameStats(ctx.getImageData(0, 0, PROBE_W, PROBE_H).data, PROBE_W, PROBE_H);
      scores.push(frameScore(stats, i, candidates.length));
    } catch {
      scores.push(null);
    }
  }
  const best = bestIndex(scores);
  return best >= 0 ? candidates[best]! : null;
}

/** The cover as a PNG: fonts loaded, frame read, drawn at 1080×1920. */
export async function coverPng(client: EngineApi, directory: string, frame: ThumbFrame | null, title: string, theme: Theme): Promise<Blob> {
  await loadThemeFonts(theme);
  const picture = frame ? await cachedFrame(client, directory, frame).catch(() => null) : null;
  const canvas = makeCanvas(COVER_W, COVER_H);
  drawCover(canvas.getContext("2d")!, picture, title, theme);
  return canvasPng(canvas);
}
