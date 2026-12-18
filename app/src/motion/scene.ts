// Scenes of motion graphics (ADR 0018). A template builds a scene once per clip: layers with
// animated properties (keys.ts). Drawing a frame evaluates the properties at the template's
// time and lets each layer draw itself with the theme's shapes. Coordinates are in design
// units of a 1920×1080 frame (1080×1920 for the tall layout of a Short, ADR 0089); the caller
// scales the context to the output size.

import { valueAt, type Prop } from "./keys";
import type { PropSound } from "./sound/props";

/**
 * The design space a scene is built and drawn in. Live bindings: `withDesign` sets them while a
 * tall scene is built or drawn, so the templates read the size of the layout they are in.
 */
export let DESIGN_W = 1920;
export let DESIGN_H = 1080;

export const WIDE_DESIGN: readonly [number, number] = [1920, 1080];
export const TALL_DESIGN: readonly [number, number] = [1080, 1920];

/** Runs `fn` with the design space w×h (restored after, even on a throw). */
export function withDesign<T>(w: number, h: number, fn: () => T): T {
  const before = [DESIGN_W, DESIGN_H] as const;
  DESIGN_W = w;
  DESIGN_H = h;
  try {
    return fn();
  } finally {
    DESIGN_W = before[0];
    DESIGN_H = before[1];
  }
}

/** True while a tall layout (a Short's, 1080×1920) is built or drawn. */
export const isTallDesign = (): boolean => DESIGN_H > DESIGN_W;

/**
 * The part of the frame a Short leaves to graphics (ADR 0089): below YouTube's top bar, above
 * the captions (27% from the bottom) and the title YouTube writes over the video.
 */
export const safeTop = (): number => (isTallDesign() ? 230 : 0);
export const safeBottom = (): number => (isTallDesign() ? 1300 : DESIGN_H);

/** The middle of the part of the frame graphics use. */
export const middleY = (): number => (safeTop() + safeBottom()) / 2;

/** A width a wide layout gives: the same in a tall one, but within its margins. */
export const roomFor = (w: number, margin = 70): number => Math.min(w, DESIGN_W - 2 * margin);

/** A size `k` times larger in a tall layout: a phone shows a Short's frame small. */
export const tallPx = (px: number, k = 1.5): number => (isTallDesign() ? Math.round(px * k) : px);

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** What a layer knows while it draws a frame. */
export interface FrameEnv {
  /** Template time, seconds. */
  t: number;
  /** Frame number of the template (for grain and other per-frame textures). */
  frame: number;
  /** Length of the template, seconds. */
  duration: number;
}

/**
 * The moments a graphic sounds at (ADR 0030): an element appears, a line is drawn, something
 * lands, a full-frame graphic opens, the graphic leaves. Each theme voices them its own way.
 */
export type CueKind = "appear" | "draw" | "hit" | "swell" | "out" | PropSound;

export interface Layer {
  /** Template time the layer exists in (default: the whole template). */
  from?: number;
  to?: number;
  /**
   * Animated properties. `opacity` (0..1), `x` and `y` (offset) are applied by the scene;
   * every property also reaches `draw`, evaluated at the frame's time.
   */
  props?: Record<string, Prop>;
  draw(ctx: Ctx2D, p: Readonly<Record<string, number>>, env: FrameEnv): void;
  /**
   * How the layer sounds when it comes in (sound/cues.ts guesses from its keys when not said);
   * "none" keeps it silent.
   */
  sound?: CueKind | "none";
  /** Seconds a lasting prop sound (pen, typewriter…) goes on, when no animated property shows it. */
  soundFor?: number;
}

export interface Scene {
  layers: Layer[];
  /** Border snapshots the scene asked for (map/history.ts); it is built again when they arrive. */
  borders?: string[];
}

/** Draws a scene at template time `t` on a context already scaled to design units. */
export function drawScene(ctx: Ctx2D, scene: Scene, env: FrameEnv): void {
  const t = env.t;
  for (const layer of scene.layers) {
    if (layer.from !== undefined && t < layer.from) continue;
    if (layer.to !== undefined && t >= layer.to) continue;
    const p: Record<string, number> = {};
    for (const [name, prop] of Object.entries(layer.props ?? {})) p[name] = valueAt(prop, t);
    const opacity = p.opacity ?? 1;
    if (opacity <= 0.001) continue;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, opacity);
    if (p.x || p.y) ctx.translate(p.x ?? 0, p.y ?? 0);
    layer.draw(ctx, p, env);
    ctx.restore();
  }
}

// -- text ------------------------------------------------------------------------------------

/** A text look of a theme: everything but the size. */
export interface TextStyle {
  family: string;
  weight: number;
  italic?: boolean;
  color: string;
  /** Letter spacing, as a share of the font size. */
  tracking: number;
  uppercase: boolean;
  shadow?: { color: string; blur: number; y?: number };
  /** Outline around letters (a halo that keeps text readable over pictures). */
  halo?: { color: string; width: number };
}

export const fontOf = (style: TextStyle, px: number): string =>
  `${style.italic ? "italic " : ""}${style.weight} ${Math.round(px * 100) / 100}px ${style.family}`;

/** Text as the style shows it: upper case follows the language's rules. */
export const shownText = (text: string, style: TextStyle, lang: string): string =>
  style.uppercase ? text.toLocaleUpperCase(lang) : text;

const hasLetterSpacing = (ctx: Ctx2D): boolean => "letterSpacing" in ctx;

function setFont(ctx: Ctx2D, style: TextStyle, px: number): void {
  ctx.font = fontOf(style, px);
  if (hasLetterSpacing(ctx)) (ctx as CanvasRenderingContext2D).letterSpacing = `${style.tracking * px}px`;
}

/** Width of a line in this style (letter spacing included, the trailing space excluded). */
export function measure(ctx: Ctx2D, text: string, style: TextStyle, px: number): number {
  setFont(ctx, style, px);
  const w = ctx.measureText(text).width;
  return hasLetterSpacing(ctx) && text ? w - style.tracking * px : w;
}

/** Splits text into lines no wider than `maxW` (words never break; explicit \n is kept). */
export function wrapLines(width: (s: string) => number, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && width(next) > maxW) {
        out.push(line);
        line = word;
      } else line = next;
    }
    if (line || !words.length) out.push(line);
  }
  return out.length ? out : [""];
}

/** Balances lines: the same number of lines, the longest one as short as possible. */
export function balanceLines(width: (s: string) => number, text: string, maxW: number): string[] {
  const greedy = wrapLines(width, text, maxW);
  if (greedy.length < 2 || text.includes("\n")) return greedy;
  let lo = maxW * 0.4;
  let hi = maxW;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (wrapLines(width, text, mid).length > greedy.length) lo = mid;
    else hi = mid;
  }
  return wrapLines(width, text, hi);
}

export interface FittedText {
  px: number;
  lines: string[];
  /** Width of each line. */
  widths: number[];
}

/**
 * The largest size from `maxPx` down to `minPx` at which the text fits `maxLines` lines of
 * `maxW`; at the smallest size the text is wrapped anyway, so nothing is ever cut.
 */
export function fitText(
  ctx: Ctx2D,
  text: string,
  style: TextStyle,
  lang: string,
  maxW: number,
  maxLines: number,
  maxPx: number,
  minPx: number,
): FittedText {
  const shown = shownText(text.trim(), style, lang);
  let px = maxPx;
  for (;;) {
    const width = (s: string) => measure(ctx, s, style, px);
    const lines = balanceLines(width, shown, maxW);
    const fits = lines.length <= maxLines && lines.every((l) => width(l) <= maxW);
    if (fits || px <= minPx) return { px, lines, widths: lines.map(width) };
    px = Math.max(minPx, px * 0.94);
  }
}

export interface TextOptions {
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  /** Share of the letters shown, 0..1 (typewriter reveal). */
  reveal?: number;
}

/** Draws one line in a style. */
export function drawText(ctx: Ctx2D, text: string, x: number, y: number, style: TextStyle, px: number, o: TextOptions = {}): void {
  const shownCount = o.reveal === undefined ? text.length : Math.round(text.length * Math.max(0, Math.min(1, o.reveal)));
  if (shownCount <= 0) return;
  const s = [...text].slice(0, shownCount).join("");
  ctx.save();
  setFont(ctx, style, px);
  ctx.textAlign = o.align ?? "left";
  ctx.textBaseline = o.baseline ?? "alphabetic";
  // Centred text with letter spacing: the spacing after the last letter would push it left.
  let dx = 0;
  if (hasLetterSpacing(ctx) && style.tracking) {
    if (ctx.textAlign === "center") dx = (style.tracking * px) / 2;
    else if (ctx.textAlign === "right" || ctx.textAlign === "end") dx = style.tracking * px;
  }
  // A partly revealed centred line keeps the place of the whole line.
  if (s.length < text.length && ctx.textAlign !== "left" && ctx.textAlign !== "start") {
    const full = ctx.measureText(text).width;
    const left = ctx.textAlign === "center" ? x - full / 2 : x - full;
    ctx.textAlign = "left";
    x = left;
    dx = 0;
  }
  if (style.halo) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = style.halo.color;
    ctx.lineWidth = style.halo.width * px;
    ctx.strokeText(s, x + dx, y);
  }
  if (style.shadow) {
    ctx.shadowColor = style.shadow.color;
    ctx.shadowBlur = style.shadow.blur;
    ctx.shadowOffsetY = style.shadow.y ?? 0;
  }
  ctx.fillStyle = style.color;
  ctx.fillText(s, x + dx, y);
  ctx.restore();
}
