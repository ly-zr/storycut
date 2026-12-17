// Graphics clips on the timeline (ADR 0018): which template and theme a clip uses, at which
// template frame a timeline time falls, and drawing a clip over a frame. The preview, the web
// export and the frames baked for the desktop render all draw through `drawGraphic`, so the
// three show the same picture.

import type { Clip, Timeline, Track } from "../engine/types";
import { clipsAt, fadeAt, sourceTime } from "../lib/compositor";
import { loadMapData, mapData } from "./map/data";
import { forgetFailedBorders, onBordersChange, settleBorders } from "./map/history";
import { DESIGN_H, DESIGN_W, drawScene, TALL_DESIGN, withDesign, type Ctx2D, type Scene } from "./scene";
import { armyCompare } from "./templates/armies";
import { atmosphereTemplates, drawAtmosphere } from "./templates/atmosphere";
import { battleScheme } from "./templates/battle";
import { detailOutline, documentFrame, magnifier, pointer } from "./templates/accents";
import { barChart, lineChart, numberCompare, pieChart, statCounter } from "./templates/data";
import { timelineEvents, yearCounter, yearsLater } from "./templates/dates";
import { bulletList, versus } from "./templates/lists";
import { mapBorders, mapPlaces, mapRegion, mapRoute, mapZoom } from "./templates/maps";
import { insertTemplates } from "./templates/inserts";
import { insertTemplates2 } from "./templates/inserts2";
import { insertTemplates3 } from "./templates/inserts3";
import { insertTemplates4 } from "./templates/inserts4";
import { settlePictures } from "./pictures";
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
    ...insertTemplates,
    ...insertTemplates2,
    ...insertTemplates3,
    ...insertTemplates4,
    ...atmosphereTemplates,
  ].map((tpl) => [tpl.id, tpl]),
);
export const TEMPLATE_IDS = Object.keys(TEMPLATES);

export const THEMES: Record<ThemeId, Theme> = { cinematic, staff, analytic, noir, science, legend };
export const THEME_IDS = Object.keys(THEMES) as ThemeId[];
export const DEFAULT_THEME: ThemeId = "cinematic";

/** The graphics track of atmosphere layers (ADR 0103): `params.atmosphere` is true. */
export const isAtmosphereTrack = (track: Pick<Track, "kind" | "params">): boolean => track.kind === "graphics" && track.params?.atmosphere === true;

/** The graphics track of templates (texts, maps, charts): the first one that is not atmosphere. */
export const graphicsTrack = (timeline: Timeline): Track | undefined => timeline.tracks.find((t) => t.kind === "graphics" && !isAtmosphereTrack(t));

export const atmosphereTrackOf = (timeline: Timeline): Track | undefined => timeline.tracks.find(isAtmosphereTrack);

/** The timeline with an atmosphere track: a new one goes right under the graphics track. */
export function withAtmosphereTrack(timeline: Timeline): Timeline {
  if (atmosphereTrackOf(timeline)) return timeline;
  const track: Track = { id: "track_atmosphere", kind: "graphics", name: "", muted: false, locked: false, hidden: false, volume_db: 0, params: { atmosphere: true }, clips: [] };
  const tracks = [...timeline.tracks];
  const graphics = graphicsTrack(timeline);
  tracks.splice(graphics ? tracks.indexOf(graphics) + 1 : 0, 0, track);
  return { ...timeline, tracks };
}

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

export function sceneKey(clip: Clip, theme: Theme, lang: string, thumbnail = false, tall = false): string {
  const tpl = TEMPLATES[clip.template_id ?? ""]!;
  return JSON.stringify([tpl.id, tpl.version, theme.id, theme.version, lang, templateDuration(clip), paramsOf(clip), thumbnail, tall]);
}

/** True when a template is laid out tall in a W×H frame (a Short's, ADR 0089). */
export const tallIn = (tpl: Template | undefined, W: number, H: number): boolean => !!tpl?.tall && H > W;

/** The scene of a clip (built once and kept while it is drawn); `tall` builds its Short's layout. */
export function sceneOf(clip: Clip, theme: Theme, lang: string, ctx: Ctx2D, thumbnail = false, tall = false): Scene | null {
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl) return null;
  if (tall && !tpl.tall) tall = false;
  const key = sceneKey(clip, theme, lang, thumbnail, tall);
  let scene = SCENES.get(key);
  if (scene) {
    SCENES.delete(key);
    SCENES.set(key, scene);
    return scene;
  }
  ctx.save();
  const build = theme.overrides?.[tpl.id] ?? tpl.build;
  const env = { theme, lang, duration: templateDuration(clip), ctx, thumbnail, tall };
  scene = tall ? withDesign(TALL_DESIGN[0], TALL_DESIGN[1], () => build(paramsOf(clip), env)) : build(paramsOf(clip), env);
  ctx.restore();
  SCENES.set(key, scene);
  while (SCENES.size > MAX_SCENES) SCENES.delete(SCENES.keys().next().value!);
  return scene;
}

/** Forgets built scenes (after the fonts arrive, text has to be measured again). */
export const clearScenes = (): void => SCENES.clear();

// Historical borders arrive later than the scene that asked for them.
onBordersChange(clearScenes);

/** Where the 16:9 design lies in the band of a tall frame: its centre this far down (ADR 0087). */
export const BAND_CENTER = 0.42;

/** A part of the design space (design pixels). */
export interface DesignRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Where the design space (DESIGN_W×DESIGN_H) lies in a W×H frame: stretched over a 16:9 frame.
 * In a tall frame (a Short) the part the graphic covers (`content`, the whole design when not
 * known) is fitted to the width, never larger than in a long video, centred a little above the
 * middle, clear of the captions below.
 */
export function designBox(W: number, H: number, content?: DesignRect | null): { x: number; y: number; sx: number; sy: number } {
  if (H <= W) return { x: 0, y: 0, sx: W / DESIGN_W, sy: H / DESIGN_H };
  const c = content ?? { x0: 0, y0: 0, x1: DESIGN_W, y1: DESIGN_H };
  const cw = Math.max(1, c.x1 - c.x0);
  const ch = Math.max(1, c.y1 - c.y0);
  // At most the size of a long video's 1080p (one design pixel per pixel of a 1080-wide frame).
  const s = content ? Math.min(W / 1080, (W * 0.9) / cw, (H * 0.4) / ch) : W / DESIGN_W;
  const x = Math.round(W / 2 - ((c.x0 + c.x1) / 2) * s);
  const y = Math.round(H * BAND_CENTER - ((c.y0 + c.y1) / 2) * s);
  return { x, y, sx: s, sy: s };
}

const CONTENT = new WeakMap<Scene, DesignRect | null>();
/** Scale of the canvas the covered part is measured on. */
const PROBE = 0.25;
let probe: OffscreenCanvas | null = null;

/**
 * The part of the design a graphic covers over its clip (sampled at a few moments, with a
 * margin), or null when it cannot be measured here. Measured once per scene, so the preview
 * and the baked frames of the render lay it out alike.
 */
export function contentOf(scene: Scene, duration: number): DesignRect | null {
  if (CONTENT.has(scene)) return CONTENT.get(scene)!;
  let rect: DesignRect | null = null;
  const w = Math.round(DESIGN_W * PROBE);
  const h = Math.round(DESIGN_H * PROBE);
  if (typeof OffscreenCanvas !== "undefined") {
    probe ??= new OffscreenCanvas(w, h);
    const ctx = probe.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null;
    if (ctx && typeof ctx.getImageData === "function") {
      let [x0, y0, x1, y1] = [w, h, -1, -1];
      for (const share of [0.3, 0.5, 0.7, 0.85]) {
        ctx.clearRect(0, 0, w, h);
        ctx.save();
        ctx.scale(PROBE, PROBE);
        const t = duration * share;
        drawScene(ctx as unknown as Ctx2D, scene, { t, frame: Math.round(t * 30), duration });
        ctx.restore();
        const data = ctx.getImageData(0, 0, w, h).data;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            if (data[(y * w + x) * 4 + 3]! > 12) {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              if (y > y1) y1 = y;
            }
      }
      if (x1 >= x0) {
        const m = 24;
        rect = {
          x0: Math.max(0, x0 / PROBE - m),
          y0: Math.max(0, y0 / PROBE - m),
          x1: Math.min(DESIGN_W, (x1 + 1) / PROBE + m),
          y1: Math.min(DESIGN_H, (y1 + 1) / PROBE + m),
        };
      }
    }
  }
  CONTENT.set(scene, rect);
  return rect;
}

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
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (tpl?.atmosphere) {
    drawAtmosphere(ctx, tpl.atmosphere, paramsOf(clip), frame, fps, W, H);
    return;
  }
  const tall = tallIn(tpl, W, H);
  const scene = sceneOf(clip, theme, lang, ctx, thumbnail, tall);
  if (!scene || !tpl) return;
  const env = { t: frame / fps, frame, duration: templateDuration(clip) };
  if (tall) {
    // Its own tall layout fills the frame of a Short (ADR 0089).
    ctx.save();
    ctx.scale(W / TALL_DESIGN[0], H / TALL_DESIGN[1]);
    withDesign(TALL_DESIGN[0], TALL_DESIGN[1], () => {
      drawScene(ctx, scene, env);
      if (tpl.fullFrame) theme.finish(ctx, env);
    });
    ctx.restore();
    return;
  }
  ctx.save();
  // A tall frame shows the part a graphic covers as large as fits; a full-frame one (a map) whole.
  const box = designBox(W, H, H > W && !tpl.fullFrame ? contentOf(scene, templateDuration(clip)) : null);
  // In a tall frame (a Short) a full-frame graphic sits on a dark field, not on the picture.
  if (box.y > 0 && tpl.fullFrame) {
    ctx.fillStyle = "rgba(6, 8, 12, 0.92)";
    ctx.fillRect(0, 0, W, H);
  }
  ctx.translate(box.x, box.y);
  ctx.scale(box.sx, box.sy);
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

/**
 * The visible graphics clips of a timeline, by layer from the bottom: atmosphere under the
 * templates. Each layer is in start order.
 */
export function graphicLayers(timeline: Timeline): Clip[][] {
  const layers: Clip[][] = [];
  for (const track of [atmosphereTrackOf(timeline), graphicsTrack(timeline)]) {
    if (!track || track.hidden) continue;
    const clips = track.clips.filter(isGraphic).sort((a, b) => a.start_us - b.start_us);
    if (clips.length) layers.push(clips);
  }
  return layers;
}

/** The visible graphics clips of a timeline (atmosphere first). */
export const graphicClips = (timeline: Timeline): Clip[] => graphicLayers(timeline).flat();

export const hasGraphics = (timeline: Timeline): boolean => graphicClips(timeline).length > 0;

/** All graphics at timeline time `t` over a W×H context, in track order. */
export function drawGraphics(ctx: Ctx2D, timeline: Timeline, lang: string, t: number, fps: number, W: number, H: number): void {
  const layers = graphicLayers(timeline);
  if (!layers.length) return;
  const theme = themeOf(timeline);
  for (const clips of layers) for (const clip of clipsAt(clips, t)) drawGraphic(ctx, clip, theme, lang, t, fps, W, H);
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

/** Library pictures the clips' templates draw (ADR 0110). */
export function picturesOf(clips: readonly Clip[]): string[] {
  const out: string[] = [];
  for (const clip of clips) {
    const tpl = TEMPLATES[clip.template_id ?? ""];
    if (!tpl) continue;
    const values = paramsOf(clip);
    for (const spec of tpl.params) if (spec.kind === "picture" && values[spec.key]?.trim()) out.push(values[spec.key]!.trim());
  }
  return out;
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
  const [, , failedPictures] = await Promise.all([loadThemeFonts(theme), maps ? loadMaps() : null, settlePictures(picturesOf(clips))]);
  if (failedPictures.length) throw new Error(`A picture of a graphics clip did not load: ${failedPictures[0]}`);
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
