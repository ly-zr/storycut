// Graphics clips on the timeline (ADR 0018): which template and theme a clip uses, at which
// template frame a timeline time falls, and drawing a clip over a frame. The preview, the web
// export and the frames baked for the desktop render all draw through `drawGraphic`, so the
// three show the same picture.

import type { Clip, Timeline, Track } from "../engine/types";
import { clipsAt, fadeAt, sourceTime } from "../lib/compositor";
import { loadMapData, mapData } from "./map/data";
import { forgetFailedBorders, onBordersChange, settleBorders } from "./map/history";
import { DESIGN_H, DESIGN_W, drawScene, type Ctx2D, type Scene } from "./scene";
import { armyCompare } from "./templates/armies";
import { battleScheme } from "./templates/battle";
import { detailOutline, documentFrame, magnifier, pointer } from "./templates/accents";
import { barChart, lineChart, numberCompare, pieChart, statCounter } from "./templates/data";
import { timelineEvents, yearCounter, yearsLater } from "./templates/dates";
import { bulletList, versus } from "./templates/lists";
import { mapBorders, mapPlaces, mapRegion, mapRoute, mapZoom } from "./templates/maps";
import { causeEffect, familyTree, hierarchy } from "./templates/schemes";
import { bigDate, chapterTitle, keyTerm, lowerThird, placeCaption, quote } from "./templates/text";
import { analytic } from "./themes/analytic";
import { cinematic } from "./themes/cinematic";
import { legend } from "./themes/legend";
import { noir } from "./themes/noir";
import { science } from "./themes/science";
import { staff } from "./themes/staff";
import type { Template, TemplateParams, Theme, ThemeId } from "./types";

export const TEMPLATES: Record<string, Template> = Object.fromEntries(
  [
    chapterTitle,
    bigDate,
    placeCaption,
    yearsLater,
    yearCounter,
    timelineEvents,
    quote,
    keyTerm,
    lowerThird,
    bulletList,
    versus,
    barChart,
    lineChart,
    pieChart,
    numberCompare,
    armyCompare,
    statCounter,
    familyTree,
    hierarchy,
    causeEffect,
    detailOutline,
    magnifier,
    pointer,
    documentFrame,
    mapRegion,
    mapPlaces,
    mapZoom,
    mapBorders,
    mapRoute,
    battleScheme,
  ].map((tpl) => [tpl.id, tpl]),
);
export const TEMPLATE_IDS = Object.keys(TEMPLATES);

export const THEMES: Record<ThemeId, Theme> = { cinematic, staff, analytic, noir, science, legend };
export const THEME_IDS = Object.keys(THEMES) as ThemeId[];
export const DEFAULT_THEME: ThemeId = "cinematic";

export const graphicsTrack = (timeline: Timeline): Track | undefined => timeline.tracks.find((t) => t.kind === "graphics");

/** The theme of the project: kept in the graphics track's params (like the subtitle style). */
export function themeOf(timeline: Timeline): Theme {
  const id = graphicsTrack(timeline)?.params?.theme;
  return typeof id === "string" && id in THEMES ? THEMES[id as ThemeId] : THEMES[DEFAULT_THEME];
}

export const isGraphic = (clip: Clip): boolean => !!clip.template_id && clip.template_id in TEMPLATES;

/** The text parameters of a clip, as the template reads them. */
export function paramsOf(clip: Clip): TemplateParams {
  const out: Record<string, string> = {};
  const tpl = TEMPLATES[clip.template_id ?? ""];
  for (const spec of tpl?.params ?? []) {
    const value = clip.params?.[spec.key];
    out[spec.key] = typeof value === "string" ? value.slice(0, spec.max) : "";
  }
  return out;
}

// -- template frames ---------------------------------------------------------------------------

/**
 * Template frames of a clip: frame n shows template time n / fps. The clip's source time is
 * rounded to the nearest frame, so a baked clip does not depend on where it lies on the
 * timeline, and the preview shows exactly the baked frame.
 */
export function frameRange(clip: Clip, fps: number): { first: number; last: number } {
  const first = Math.round((clip.in_us * fps) / 1e6);
  const last = Math.max(first, Math.ceil((clip.out_us * fps) / 1e6) - 1);
  return { first, last };
}

export function templateFrame(clip: Clip, t: number, fps: number): number {
  const { first, last } = frameRange(clip, fps);
  const n = Math.round((sourceTime(clip, t) * fps) / 1e6);
  return Math.min(last, Math.max(first, n));
}

/** Length of the template of a clip, seconds: the end of its source. */
export const templateDuration = (clip: Clip): number => clip.out_us / 1e6;

// -- scenes -------------------------------------------------------------------------------------

const SCENES = new Map<string, Scene>();
const MAX_SCENES = 48;

export function sceneKey(clip: Clip, theme: Theme, lang: string, thumbnail = false): string {
  const tpl = TEMPLATES[clip.template_id ?? ""]!;
  return JSON.stringify([tpl.id, tpl.version, theme.id, theme.version, lang, templateDuration(clip), paramsOf(clip), thumbnail]);
}

/** The scene of a clip (built once and kept while it is drawn). */
export function sceneOf(clip: Clip, theme: Theme, lang: string, ctx: Ctx2D, thumbnail = false): Scene | null {
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl) return null;
  const key = sceneKey(clip, theme, lang, thumbnail);
  let scene = SCENES.get(key);
  if (scene) {
    SCENES.delete(key);
    SCENES.set(key, scene);
    return scene;
  }
  ctx.save();
  const build = theme.overrides?.[tpl.id] ?? tpl.build;
  scene = build(paramsOf(clip), { theme, lang, duration: templateDuration(clip), ctx, thumbnail });
  ctx.restore();
  SCENES.set(key, scene);
  while (SCENES.size > MAX_SCENES) SCENES.delete(SCENES.keys().next().value!);
  return scene;
}

/** Forgets built scenes (after the fonts arrive, text has to be measured again). */
export const clearScenes = (): void => SCENES.clear();

// Historical borders arrive later than the scene that asked for them.
onBordersChange(clearScenes);

/**
 * Draws template frame `frame` of a clip on a transparent W×H context (cleared by the caller),
 * at full strength: the clip's fade and opacity are applied when it is laid over the picture.
 */
export function drawTemplateFrame(
  ctx: Ctx2D,
  clip: Clip,
  theme: Theme,
  lang: string,
  frame: number,
  fps: number,
  W: number,
  H: number,
  thumbnail = false,
): void {
  const scene = sceneOf(clip, theme, lang, ctx, thumbnail);
  if (!scene) return;
  const tpl = TEMPLATES[clip.template_id!]!;
  ctx.save();
  ctx.scale(W / DESIGN_W, H / DESIGN_H);
  const env = { t: frame / fps, frame, duration: templateDuration(clip) };
  drawScene(ctx, scene, env);
  if (tpl.fullFrame) theme.finish(ctx, env);
  ctx.restore();
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
let scratch: AnyCanvas | null = null;

function scratchOf(W: number, H: number): { canvas: AnyCanvas; ctx: Ctx2D } {
  if (!scratch || scratch.width !== W || scratch.height !== H) {
    if (typeof OffscreenCanvas !== "undefined") scratch = new OffscreenCanvas(W, H);
    else {
      scratch = document.createElement("canvas");
      scratch.width = W;
      scratch.height = H;
    }
  }
  return { canvas: scratch, ctx: scratch.getContext("2d") as Ctx2D };
}

let measuring: Ctx2D | null = null;

/** A small context for building scenes without drawing them (text is measured on it). */
export function measureContext(): Ctx2D {
  if (!measuring) {
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(8, 8) : document.createElement("canvas");
    measuring = canvas.getContext("2d") as Ctx2D;
  }
  return measuring;
}

/** Lays one clip at timeline time `t` over a W×H context: template frame, then fade and opacity. */
export function drawGraphic(ctx: Ctx2D, clip: Clip, theme: Theme, lang: string, t: number, fps: number, W: number, H: number): void {
  const alpha = fadeAt(clip, t) * clip.opacity;
  if (alpha <= 0) return;
  const { canvas, ctx: g } = scratchOf(W, H);
  g.clearRect(0, 0, W, H);
  drawTemplateFrame(g, clip, theme, lang, templateFrame(clip, t, fps), fps, W, H);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(canvas, 0, 0, W, H);
  ctx.restore();
}

/** The visible graphics clips of a timeline. */
export function graphicClips(timeline: Timeline): Clip[] {
  const track = graphicsTrack(timeline);
  return track && !track.hidden ? track.clips.filter(isGraphic) : [];
}

export const hasGraphics = (timeline: Timeline): boolean => graphicClips(timeline).length > 0;

/** All graphics at timeline time `t` over a W×H context, in track order. */
export function drawGraphics(ctx: Ctx2D, timeline: Timeline, lang: string, t: number, fps: number, W: number, H: number): void {
  const clips = graphicClips(timeline);
  if (!clips.length) return;
  const theme = themeOf(timeline);
  for (const clip of clipsAt(clips, t)) drawGraphic(ctx, clip, theme, lang, t, fps, W, H);
}

// -- fonts --------------------------------------------------------------------------------------

const fontLoads = new Map<string, Promise<void>>();

/** Loads a theme's fonts; resolves when they can be drawn (or failed: a fallback draws). */
export function loadThemeFonts(theme: Theme): Promise<void> {
  let loading = fontLoads.get(theme.id);
  if (!loading) {
    loading =
      typeof FontFace === "undefined" || typeof document === "undefined"
        ? Promise.resolve()
        : Promise.all(
            theme.fonts.map(async (font) => {
              const face = new FontFace(font.family, `url(${font.url})`, { weight: font.weight, style: font.style ?? "normal" });
              document.fonts.add(await face.load());
            }),
          ).then(
            () => clearScenes(),
            () => clearScenes(),
          );
    fontLoads.set(theme.id, loading);
  }
  return loading;
}

/** Clips whose template draws a map (they need the map data). */
export const usesMaps = (clips: readonly Clip[]): boolean => clips.some((c) => TEMPLATES[c.template_id ?? ""]?.category === "maps");

let mapLoad: Promise<void> | null = null;

/** Loads the map data once; built scenes are dropped when it arrives, so maps draw again. */
export function loadMaps(): Promise<void> {
  mapLoad ??= loadMapData().then(() => {
    clearScenes();
    if (!mapData()) mapLoad = null; // failed: the next draw asks again
  });
  return mapLoad;
}

/**
 * Everything graphics clips need before they are rendered: the theme's fonts and, for maps, the
 * map data. A render must not go on without the map data (its frames are cached), so that fails.
 */
export async function loadGraphicsAssets(theme: Theme, clips: readonly Clip[], lang: string): Promise<void> {
  const maps = usesMaps(clips);
  await Promise.all([loadThemeFonts(theme), maps ? loadMaps() : null]);
  if (maps && !mapData()) throw new Error("The map data did not load");
  if (!maps) return;
  // Maps with a date need their historical borders: the scenes ask for them (again, after a
  // failure), the render waits.
  forgetFailedBorders();
  clearScenes();
  const { ctx } = scratchOf(8, 8);
  const paths = new Set<string>();
  for (const clip of clips) if (usesMaps([clip])) for (const p of sceneOf(clip, theme, lang, ctx)?.borders ?? []) paths.add(p);
  const failed = await settleBorders([...paths]);
  if (failed.length) throw new Error(`Historical borders did not load: ${failed[0]}`);
  clearScenes();
}
