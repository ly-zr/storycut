// Templates and themes of motion graphics (ADR 0018, docs/motion-design.md). A template knows
// *what* to show and *when*; a theme decides *how it looks*: palette, fonts, textures, the
// shape of every element and the character of motion. No element shape repeats across themes.

import type { Silhouette } from "./army/silhouettes";
import type { AtmosphereKind } from "./templates/atmosphere";
import type { Key } from "./keys";
import type { View } from "./map/geo";
import type { Ctx2D, FrameEnv, Scene, TextStyle } from "./scene";

export type ThemeId = "cinematic" | "staff" | "analytic" | "noir" | "science" | "legend";

/**
 * How a title line appears; every theme has its own (motion differs between themes too):
 * type — letter by letter; stamp — slammed down whole; wipe — uncovered from the left behind a
 * bar; cut — word by word with hard cuts; decode — letters run through random glyphs and
 * settle; sweep — uncovered by a soft edge, like ink soaking in.
 */
export type TitleReveal = "type" | "stamp" | "wipe" | "cut" | "decode" | "sweep";

/** A font file a theme draws with (OFL, with Cyrillic). */
export interface ThemeFont {
  family: string;
  url: string;
  weight: string;
  style?: string;
}

/** A rectangle in design units. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How the theme brings an element in and takes it out. */
export interface ThemeMotion {
  /** Seconds an element takes to appear and to leave. */
  in: number;
  out: number;
  /** Delay between elements that appear one after another. */
  stagger: number;
  /** Offset an element travels while it appears (design px, + = from below). */
  rise: number;
  /** Opacity keys of an element shown from `start` to `end`. */
  opacity(start: number, end: number): Key[];
  /** Offset keys (y) of an element shown from `start` to `end`. */
  offset(start: number, end: number): Key[];
  /** Offset keys (x) of an element, for themes whose elements slide in sideways. */
  shift?(start: number, end: number): Key[];
  /** How a title line appears. */
  titleReveal: TitleReveal;
}

/** A point of a line chart, in design units. */
export type ChartPoint = readonly [number, number];

/**
 * The shapes of charts in a theme (ADR 0021): bars, pie sectors, legend keys, the plotted line
 * and grid lines. Like every element shape, none of them repeats in another theme.
 */
export interface ThemeChart {
  /** Colours of sectors and series, in order; the first is the theme's accent. */
  colors: string[];
  /**
   * A bar in its own frame: it grows along +x from 0 to `len`, `thick` across, centred on y = 0
   * (the template turns the frame for upright bars). `emphasis` marks the bar that stands out.
   */
  bar(ctx: Ctx2D, len: number, thick: number, i: number, emphasis: boolean): void;
  /** Sector `i` of a pie centred at (cx, cy), radius r, from angle a0 to a1 (radians, clockwise). */
  sector(ctx: Ctx2D, cx: number, cy: number, r: number, a0: number, a1: number, i: number): void;
  /** The key of sector `i` in a legend, centred at (x, y); `reveal` 0..1. */
  swatch(ctx: Ctx2D, x: number, y: number, i: number, reveal: number): void;
  /**
   * The plotted line through `pts`, drawn up to `share` 0..1 of its length, with the points it
   * has passed; `baseY` is the bottom of the plot.
   */
  line(ctx: Ctx2D, pts: readonly ChartPoint[], share: number, baseY: number): void;
  /** A grid line from (x, y), `w` long; `base` is the axis itself. `vertical` turns it down. */
  grid(ctx: Ctx2D, x: number, y: number, w: number, reveal: number, base: boolean, vertical?: boolean): void;
}

/**
 * The shapes of schemes in a theme (ADR 0022): the card of a node and the link between nodes
 * with its arrowhead. Like every element shape, none of them repeats in another theme.
 */
export interface ThemeScheme {
  /**
   * The card of a node filling `box` (its text is drawn over it in the plate styles `label` and
   * `caption`); `emphasis` marks the main node; `reveal` 0..1 brings it in the theme's way.
   */
  node(ctx: Ctx2D, box: Box, reveal: number, emphasis: boolean): void;
  /**
   * A link along `pts` (a straight line or an elbow), drawn up to `share` 0..1 of its length;
   * `arrow` puts the theme's arrowhead at its leading end.
   */
  link(ctx: Ctx2D, pts: readonly ChartPoint[], share: number, arrow: boolean): void;
}

/**
 * The shapes of accents in a theme (ADR 0023): what marks a detail of the picture under the
 * graphics. Like every element shape, none of them repeats in another theme.
 */
export interface ThemeAccent {
  /** Encircles the detail inside `box`; `reveal` 0..1 draws it in the theme's way. */
  ring(ctx: Ctx2D, box: Box, reveal: number): void;
  /** The rim of a lens of radius `r` centred at (cx, cy); `reveal` 0..1. */
  lens(ctx: Ctx2D, cx: number, cy: number, r: number, reveal: number): void;
  /** The frame laid round a document of the picture filling `box`; `reveal` 0..1. */
  frame(ctx: Ctx2D, box: Box, reveal: number): void;
  /** What dims the picture outside a lens or a document: colour "r,g,b" and its full opacity. */
  dim: { color: string; alpha: number };
}

/**
 * One frame of a map, as a theme draws it (ADR 0024). Shapes are paths in map units (see
 * map/geo.ts); `inMap` lays them on the frame, and lines drawn there are `1 / k` thick per
 * design pixel.
 */
export interface MapFrame {
  view: View;
  /** Design pixels per map unit. */
  k: number;
  /** How close the view is: 0 for the whole world, 1 for a city (rivers and grids fade by it). */
  detail: number;
  /** Kilometres per design pixel at the middle of the frame (scale bars). */
  km: number;
  /** Language of the project (units written on the map). */
  lang: string;
  land: Path2D;
  coast: Path2D;
  borders: Path2D;
  /** Historical borders (ADR 0025): drawn on the land only. */
  historic?: boolean;
  /** Borders of the next date, while the map changes to them; `borderMix` 0..1 goes there. */
  bordersTo?: Path2D;
  borderMix?: number;
  lakes: Path2D;
  rivers: Path2D;
  /** Meridians and parallels at a step that suits the view. */
  graticule: Path2D;
  /** Runs `draw` with the context in map units. */
  inMap(ctx: Ctx2D, draw: () => void): void;
  /** Clips the context to a path in map units, leaving it in design units (inside save/restore). */
  clip(ctx: Ctx2D, path: Path2D): void;
  /**
   * Lays the terrain relief over the land (ADR 0090): hills lit and shaded in the land's own
   * colour ("soft-light"); `strength` 0..1. Fades in close views, where it would blur.
   */
  relief(ctx: Ctx2D, strength: number): void;
}

/**
 * How a theme draws maps (ADR 0024): its sea, land, coasts, borders, water and grid, and the
 * look of a highlighted region. Like every element shape, none of them repeats in another theme.
 */
export interface ThemeMap {
  /** The whole map under everything else: covers the frame. */
  base(ctx: Ctx2D, m: MapFrame): void;
  /** A highlighted region: its fill and outer edge (map units); `reveal` 0..1; `i` its order. */
  region(ctx: Ctx2D, m: MapFrame, fill: Path2D, outline: Path2D, reveal: number, i: number): void;
  /** Names of countries and regions written over the map. */
  regionLabel: TextStyle;
  /** Names of places next to their markers (with a halo or shadow that keeps them readable). */
  placeLabel: TextStyle;
  /**
   * A route along `pts` (design px), drawn up to `share` 0..1 of its length and ending in the
   * theme's head (ADR 0026); `i` picks its colour among `chart.colors`. Also the key of a
   * route in a legend.
   */
  route(ctx: Ctx2D, pts: readonly ChartPoint[], share: number, i: number, style?: RouteStyle): void;
}

/** How a route is drawn when not in its own colour or not with its own head. */
export interface RouteStyle {
  /** Its colour instead of `chart.colors[i]` (a "#rrggbb"). */
  color?: string;
  /** No head: a unit sign goes there instead (the line stops short of the tip). */
  bare?: boolean;
}

/** How one unit sign is drawn (ThemeArmy.unit). */
export interface UnitStyle {
  /** The colour of its side (a "#rrggbb"). */
  color: string;
  /** The other side (some themes draw it in their own way, not only in its colour). */
  enemy: boolean;
  /** Faces left. */
  flip: boolean;
  /** Seconds of the clip (pulses, scan lines). */
  t: number;
  /** A number of its own, for the small differences between signs of one kind. */
  seed: number;
  /** 0..1: picked up off the map (Staff map: moved by hand). */
  lift: number;
}

/**
 * Unit signs of a theme (docs/motion-design.md#обозначения-армий): the silhouette of an arm of
 * the event's era in the theme's own form of sign, and the theme's gait along a route. Like
 * every element shape, no form repeats in another theme.
 */
export interface ThemeArmy {
  /** Colours of the two sides: ours, then theirs. */
  sides: readonly [string, string];
  /** A sign of the outline `sil` centred at (x, y), `size` design px across. */
  unit(ctx: Ctx2D, sil: Silhouette, x: number, y: number, size: number, style: UnitStyle): void;
  /** How far along its way (0..1) a unit is at `u` 0..1 of its time: the theme's gait. */
  travel(u: number): number;
  /** How high a unit is picked up at `u` 0..1 of its time (0 when it is never lifted). */
  lift(u: number): number;
}

export interface Theme {
  id: ThemeId;
  /** Bump when the drawing changes, so baked frames are drawn again. */
  version: number;
  fonts: ThemeFont[];
  palette: {
    text: string;
    muted: string;
    accent: string;
    ally: string;
    enemy: string;
    land: string;
    sea: string;
  };
  text: {
    /** Huge words: chapter titles, years. */
    display: TextStyle;
    /** Small line above a title ("Chapter 2"). */
    kicker: TextStyle;
    /** Dates and numbers. */
    number: TextStyle;
    /** Second line under a title or date. */
    caption: TextStyle;
    /** Names of places, labels. */
    label: TextStyle;
    /** Running text over the backdrop: quotes, notes of a timeline. */
    quote: TextStyle;
  };
  motion: ThemeMotion;

  // -- element shapes -----------------------------------------------------------------------
  /** Darkens the frame behind a full-frame title (`amount` 0..1). */
  backdrop(ctx: Ctx2D, amount: number): void;
  /** Accent line from (x, y), `w` long; `reveal` 0..1 draws it. `vertical` turns it down. */
  rule(ctx: Ctx2D, x: number, y: number, w: number, reveal: number, vertical?: boolean): void;
  /** Ground under a caption (may be nothing but a soft shade); `reveal` 0..1. */
  plate(ctx: Ctx2D, box: Box, reveal: number): void;
  /** Place marker (dot, square...) at a point; `reveal` 0..1. */
  marker(ctx: Ctx2D, x: number, y: number, reveal: number): void;
  /**
   * The frame of a quote around the box of its text (drawn over the backdrop): quote marks,
   * margin lines, flourishes — every theme its own; `reveal` 0..1.
   */
  quote(ctx: Ctx2D, box: Box, reveal: number): void;
  /** Shapes of charts and diagrams. */
  chart: ThemeChart;
  /** Shapes of schemes: nodes, links and arrows. */
  scheme: ThemeScheme;
  /** Shapes of accents: rings, lenses, document frames (pointers use `scheme.link`). */
  accent: ThemeAccent;
  /** How maps look. */
  map: ThemeMap;
  /** Unit signs and how they move. */
  army: ThemeArmy;
  /** Texture over full-frame graphics (grain, vignette, paper); per frame. */
  finish(ctx: Ctx2D, env: FrameEnv): void;
  /** A theme's own layout of a template, where the shared one does not suit it. */
  overrides?: Partial<Record<string, Template["build"]>>;
}

export type TemplateCategory = "dates" | "text" | "maps" | "data" | "schemes" | "accents" | "atmosphere";

/**
 * text and multiline are texts; point is a place on the frame, "x y" in per cent of its width
 * and height; area is a box on the frame, "x y w h" in per cent. place is a place on the map
 * (a name or "lat, lon"), places a list of them, one a line ("Name — lookup or lat, lon");
 * regions a list of countries by name or code; routes a list of routes, one a line ("Name: Stop >
 * Stop ~ Stop", ADR 0026); battle a list of units, one a line ("Side | arm | name | x y > x y",
 * ADR 0029); choice one of `options` (the first is the default); range a number in `range` (a
 * slider, ADR 0091).
 */
export type ParamKind = "text" | "multiline" | "point" | "area" | "place" | "places" | "regions" | "routes" | "battle" | "choice" | "range" | "picture";

export interface ParamSpec {
  key: string;
  kind: ParamKind;
  /** Longest text accepted. */
  max: number;
  /** Values of a choice; the first is the default. */
  options?: readonly string[];
  /** Lowest and highest value of a range (the default is the lowest). */
  range?: readonly [number, number];
}

export type TemplateParams = Readonly<Record<string, string>>;

export interface BuildEnv {
  theme: Theme;
  /** Language of the project (upper case and wrapping follow it). */
  lang: string;
  /** Length of the template, seconds. */
  duration: number;
  /** A context for measuring text (its state is not kept). */
  ctx: Ctx2D;
  /** A library card: nothing is fetched (maps keep present-day borders). */
  thumbnail?: boolean;
  /** Built in the tall layout of a Short (1080×1920). */
  tall?: boolean;
}

export interface Template {
  id: string;
  /** Bump when the drawing changes, so baked frames are drawn again. */
  version: number;
  category: TemplateCategory;
  /** Length of a new clip, microseconds. */
  durationUs: number;
  params: ParamSpec[];
  /** Covers the whole frame (the theme's texture is drawn over it). */
  fullFrame?: boolean;
  /** Has a layout of its own for a tall frame (a Short): built in 1080×1920 there (ADR 0089). */
  tall?: boolean;
  /**
   * An atmosphere layer (ADR 0103): drawn straight into the frame as a seamless loop, on the
   * atmosphere track under the other graphics.
   */
  atmosphere?: AtmosphereKind;
  /** Template time shown on the library card (default 2.6 s). */
  thumbAt?: number;
  /** Values of a new clip; texts come from i18n (`motion.defaults.<id>.<key>`). */
  build(params: TemplateParams, env: BuildEnv): Scene;
}
