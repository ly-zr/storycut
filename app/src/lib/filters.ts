// Colour filters of picture clips (docs/timeline.md#фильтры-набор-этапа-2, ADR 0013).
// One description, four implementations that must give the same frames: the WebGL shader
// (glCompositor.ts), the canvas fallback and web export (`applyToImageData` here), and the
// Python render (engine/storycut_engine/render/filters.py). The formulas are plain maths on
// sRGB values 0..1, so every implementation repeats them exactly; renderParity.test.ts writes
// what this file computes into a fixture the engine's tests check.
//
// Order is fixed, whatever the order of `clip.filters`: blur (on the scaled picture), LUT,
// eq, colour balance, vignette, area highlight, grain, then the clip's fade.

import type { Clip } from "../engine/types";

export type Filter = Clip["filters"][number];
export type FilterType = "blur" | "lut" | "eq" | "color" | "vignette" | "area" | "grain";

/** Every type once, in the order it is applied. */
export const FILTER_TYPES: FilterType[] = ["blur", "lut", "eq", "color", "vignette", "area", "grain"];

interface ParamSpec {
  min: number;
  max: number;
  step: number;
  default: number;
}

/** Numeric parameters, their ranges and the values that change nothing. */
export const FILTER_PARAMS = {
  blur: { amount: { min: 0, max: 1, step: 0.05, default: 0 } },
  lut: { intensity: { min: 0, max: 1, step: 0.05, default: 1 } },
  eq: {
    brightness: { min: -1, max: 1, step: 0.01, default: 0 },
    contrast: { min: 0, max: 2, step: 0.01, default: 1 },
    saturation: { min: 0, max: 2, step: 0.01, default: 1 },
    gamma: { min: 0.2, max: 5, step: 0.01, default: 1 },
  },
  color: {
    temperature: { min: -1, max: 1, step: 0.01, default: 0 },
    tint: { min: -1, max: 1, step: 0.01, default: 0 },
  },
  vignette: {
    amount: { min: 0, max: 1, step: 0.01, default: 0 },
    size: { min: 0, max: 0.95, step: 0.01, default: 0.5 },
    /** Centre of the light, 0..1 of the frame: off-centre it focuses a detail (ADR 0102). */
    x: { min: 0, max: 1, step: 0.01, default: 0.5 },
    y: { min: 0, max: 1, step: 0.01, default: 0.5 },
  },
  /**
   * Area highlight (ADR 0115): a rectangle centred at x, y, w by h shares of the frame, stays
   * as it is; the rest darkens by `amount`, with a soft edge `soft` shares of the frame height.
   */
  area: {
    amount: { min: 0, max: 1, step: 0.01, default: 0 },
    x: { min: 0, max: 1, step: 0.01, default: 0.5 },
    y: { min: 0, max: 1, step: 0.01, default: 0.5 },
    w: { min: 0.02, max: 1, step: 0.01, default: 0.4 },
    h: { min: 0.02, max: 1, step: 0.01, default: 0.4 },
    soft: { min: 0.005, max: 0.3, step: 0.005, default: 0.06 },
  },
  grain: { amount: { min: 0, max: 1, step: 0.01, default: 0 } },
} satisfies Record<FilterType, Record<string, ParamSpec>>;

/** Blur sigma at amount 1, as a share of the frame height (1 % ≈ 11 px at 1080p). */
export const BLUR_SIGMA = 0.01;
/** Gains of the colour balance at ±1. */
export const COLOR_GAIN = 0.3;
/** Grain at amount 1 adds noise of ±GRAIN_SPREAD/2. */
export const GRAIN_SPREAD = 0.25;
/** The grain pattern changes 24 times a second, whatever the frame rate. */
export const GRAIN_RATE = 24;
/** Rec. 709 luma weights (saturation). */
export const LUMA: [number, number, number] = [0.2126, 0.7152, 0.0722];

/** Filter parameters in a form ready to draw: clamped, defaults filled in. */
export interface Look {
  blur: number;
  lut: { path: string; intensity: number } | null;
  eq: { brightness: number; contrast: number; saturation: number; gamma: number };
  color: { temperature: number; tint: number };
  vignette: { amount: number; size: number; x: number; y: number };
  area: { amount: number; x: number; y: number; w: number; h: number; soft: number };
  grain: number;
}

const num = (value: unknown, spec: ParamSpec): number => {
  const v = typeof value === "number" && Number.isFinite(value) ? value : spec.default;
  return Math.min(spec.max, Math.max(spec.min, v));
};

/** The look of a clip's filters. Unknown types are ignored; when a type repeats, the last wins. */
export function lookOf(filters: readonly Filter[] | undefined): Look {
  const by = new Map<string, Record<string, unknown>>();
  for (const f of filters ?? []) by.set(f.type, f.params ?? {});
  const p = (type: FilterType) => by.get(type) ?? {};
  const P = FILTER_PARAMS;
  const lut = p("lut");
  const lutPath = typeof lut.path === "string" && lut.path ? lut.path : null;
  return {
    blur: num(p("blur").amount, P.blur.amount),
    lut: lutPath ? { path: lutPath, intensity: num(lut.intensity, P.lut.intensity) } : null,
    eq: {
      brightness: num(p("eq").brightness, P.eq.brightness),
      contrast: num(p("eq").contrast, P.eq.contrast),
      saturation: num(p("eq").saturation, P.eq.saturation),
      gamma: num(p("eq").gamma, P.eq.gamma),
    },
    color: { temperature: num(p("color").temperature, P.color.temperature), tint: num(p("color").tint, P.color.tint) },
    vignette: {
      amount: num(p("vignette").amount, P.vignette.amount),
      size: num(p("vignette").size, P.vignette.size),
      x: num(p("vignette").x, P.vignette.x),
      y: num(p("vignette").y, P.vignette.y),
    },
    area: {
      amount: num(p("area").amount, P.area.amount),
      x: num(p("area").x, P.area.x),
      y: num(p("area").y, P.area.y),
      w: num(p("area").w, P.area.w),
      h: num(p("area").h, P.area.h),
      soft: num(p("area").soft, P.area.soft),
    },
    grain: num(p("grain").amount, P.grain.amount),
  };
}

/** True when the pointwise part (everything but blur) changes nothing. */
export function isPointwiseIdentity(look: Look): boolean {
  const { eq, color } = look;
  return (
    (!look.lut || look.lut.intensity === 0) &&
    eq.brightness === 0 &&
    eq.contrast === 1 &&
    eq.saturation === 1 &&
    eq.gamma === 1 &&
    color.temperature === 0 &&
    color.tint === 0 &&
    look.vignette.amount === 0 &&
    look.area.amount === 0 &&
    look.grain === 0
  );
}

export const isIdentity = (look: Look): boolean => look.blur === 0 && isPointwiseIdentity(look);

/** Blur sigma in pixels of a frame `height` px tall. */
export const blurSigma = (look: Look, height: number): number => look.blur * BLUR_SIGMA * height;

/** Which grain pattern is shown at timeline time `t` (µs). */
export const grainFrame = (t: number): number => Math.floor((t * GRAIN_RATE) / 1_000_000);

// -- editing ---------------------------------------------------------------------------------

const isDefault = (type: FilterType, params: Record<string, unknown>): boolean => {
  if (type === "lut") return typeof params.path !== "string" || !params.path;
  const specs = FILTER_PARAMS[type] as Record<string, ParamSpec>;
  return Object.entries(specs).every(([name, spec]) => num(params[name], spec) === spec.default);
};

/** Filters in the fixed order without the ones that change nothing (so a reset leaves `[]`). */
export function normalizeFilters(filters: readonly Filter[]): Filter[] {
  const by = new Map<string, Filter>();
  for (const f of filters) by.set(f.type, f);
  const out: Filter[] = [];
  for (const type of FILTER_TYPES) {
    const f = by.get(type);
    if (f && !isDefault(type, f.params)) out.push({ type, params: { ...f.params } });
  }
  // Types this version does not know are kept, after its own.
  for (const f of filters) if (!(FILTER_TYPES as string[]).includes(f.type)) out.push(f);
  return out;
}

/** The filters with one parameter changed. */
export function withParam(filters: readonly Filter[], type: FilterType, name: string, value: unknown): Filter[] {
  const found = filters.find((f) => f.type === type);
  const params = { ...(found?.params ?? {}), [name]: value };
  if (value === null) delete params[name];
  const rest = filters.filter((f) => f.type !== type);
  return normalizeFilters([...rest, { type, params }]);
}

/** Value of a parameter as the inspector shows it. */
export function paramOf(filters: readonly Filter[], type: FilterType, name: string): number {
  const spec = (FILTER_PARAMS[type] as Record<string, ParamSpec>)[name]!;
  return num(filters.find((f) => f.type === type)?.params?.[name], spec);
}

// -- presets -----------------------------------------------------------------------------------

export const PRESET_IDS = ["archive", "sepia", "cold_drama", "warm_past", "cinema"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

/** Built-in looks (docs/timeline.md): plain filters, so they need no files. */
export const PRESETS: Record<PresetId, Filter[]> = {
  archive: [
    { type: "eq", params: { brightness: -0.02, contrast: 1.15, saturation: 0.15 } },
    { type: "color", params: { temperature: 0.15 } },
    { type: "vignette", params: { amount: 0.45, size: 0.45 } },
    { type: "grain", params: { amount: 0.35 } },
  ],
  sepia: [
    { type: "eq", params: { contrast: 1.05, saturation: 0 } },
    { type: "color", params: { temperature: 0.7, tint: -0.1 } },
    { type: "vignette", params: { amount: 0.3, size: 0.5 } },
    { type: "grain", params: { amount: 0.2 } },
  ],
  cold_drama: [
    { type: "eq", params: { brightness: -0.03, contrast: 1.2, saturation: 0.75 } },
    { type: "color", params: { temperature: -0.45, tint: 0.05 } },
    { type: "vignette", params: { amount: 0.35, size: 0.5 } },
  ],
  warm_past: [
    { type: "eq", params: { contrast: 1.05, saturation: 0.85, gamma: 1.05 } },
    { type: "color", params: { temperature: 0.35 } },
    { type: "vignette", params: { amount: 0.25, size: 0.55 } },
    { type: "grain", params: { amount: 0.15 } },
  ],
  cinema: [
    { type: "eq", params: { brightness: -0.02, contrast: 1.12, saturation: 1.1 } },
    { type: "color", params: { temperature: -0.1, tint: -0.05 } },
    { type: "vignette", params: { amount: 0.3, size: 0.55 } },
    { type: "grain", params: { amount: 0.1 } },
  ],
};

/** A preset replaces the colour filters and keeps the clip's LUT and blur. */
export function applyPreset(filters: readonly Filter[], preset: PresetId | null): Filter[] {
  const kept = filters.filter((f) => f.type === "lut" || f.type === "blur" || !(FILTER_TYPES as string[]).includes(f.type));
  return normalizeFilters([...kept, ...(preset ? PRESETS[preset] : [])]);
}

/** The preset the filters match exactly, if any. */
export function presetOf(filters: readonly Filter[]): PresetId | null {
  const colour = (fs: readonly Filter[]) => JSON.stringify(normalizeFilters(fs.filter((f) => f.type !== "lut" && f.type !== "blur")));
  const own = colour(filters);
  return PRESET_IDS.find((id) => colour(PRESETS[id]) === own) ?? null;
}

// -- LUT -------------------------------------------------------------------------------------

/** A 3D LUT: `size`³ RGB entries, red changing fastest (the .cube order). */
export interface Lut {
  size: number;
  data: Float32Array;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

export const MAX_LUT_SIZE = 65;

/** Reads an Adobe/Resolve .cube file with a 3D table. */
export function parseCube(text: string): Lut {
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0]!.toUpperCase();
    if (key === "TITLE") continue;
    if (key === "LUT_1D_SIZE") throw new Error("1D LUTs are not supported, use a 3D .cube");
    if (key === "LUT_3D_SIZE") {
      size = Number(parts[1]);
      if (!Number.isInteger(size) || size < 2 || size > MAX_LUT_SIZE) throw new Error(`bad LUT_3D_SIZE: ${parts[1]}`);
      continue;
    }
    if (key === "DOMAIN_MIN" || key === "DOMAIN_MAX") {
      const v = parts.slice(1, 4).map(Number) as [number, number, number];
      if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error(`bad ${key}`);
      if (key === "DOMAIN_MIN") domainMin = v;
      else domainMax = v;
      continue;
    }
    if (/^[A-Z_]+$/.test(key)) continue; // other keywords (LUT_3D_INPUT_RANGE...) are not needed
    if (parts.length < 3) throw new Error(`bad line: ${line.slice(0, 40)}`);
    for (let i = 0; i < 3; i++) {
      const v = Number(parts[i]);
      if (!Number.isFinite(v)) throw new Error(`bad line: ${line.slice(0, 40)}`);
      values.push(v);
    }
  }
  if (!size) throw new Error("no LUT_3D_SIZE: not a 3D .cube file");
  if (values.length !== size * size * size * 3) throw new Error(`expected ${size ** 3} entries, found ${values.length / 3}`);
  if (domainMax.some((v, i) => v <= domainMin[i]!)) throw new Error("bad DOMAIN_MIN/DOMAIN_MAX");
  return { size, data: Float32Array.from(values), domainMin, domainMax };
}

/** The LUT's colour for `rgb`, interpolated between the 8 nearest entries. */
export function sampleLut(lut: Lut, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const pos = (v: number, i: 0 | 1 | 2) => {
    const u = (v - lut.domainMin[i]) / (lut.domainMax[i] - lut.domainMin[i]);
    return Math.min(1, Math.max(0, u)) * (n - 1);
  };
  const fr = pos(r, 0);
  const fg = pos(g, 1);
  const fb = pos(b, 2);
  const r0 = Math.min(n - 2, Math.floor(fr));
  const g0 = Math.min(n - 2, Math.floor(fg));
  const b0 = Math.min(n - 2, Math.floor(fb));
  const dr = fr - r0;
  const dg = fg - g0;
  const db = fb - b0;
  const out: [number, number, number] = [0, 0, 0];
  const d = lut.data;
  for (let corner = 0; corner < 8; corner++) {
    const ir = corner & 1;
    const ig = (corner >> 1) & 1;
    const ib = (corner >> 2) & 1;
    const w = (ir ? dr : 1 - dr) * (ig ? dg : 1 - dg) * (ib ? db : 1 - db);
    if (w === 0) continue;
    const at = ((r0 + ir) + (g0 + ig) * n + (b0 + ib) * n * n) * 3;
    out[0] += w * d[at]!;
    out[1] += w * d[at + 1]!;
    out[2] += w * d[at + 2]!;
  }
  return out;
}

// -- per pixel -------------------------------------------------------------------------------

/** A hash of a pixel and a grain frame, uniform in [0, 1) (lowbias32 by C. Wellons). */
export function grainNoise(x: number, y: number, frame: number): number {
  let h = (Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(frame, 0xcb1ab31f)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Gain of the area highlight at pixel (x, y) of a w×h frame: 1 inside the rectangle, falling
 * to 1 - amount over `soft` (shares of the frame height) outside it.
 */
export function areaGain(area: Look["area"], x: number, y: number, w: number, h: number): number {
  const dx = Math.max(Math.abs(x - area.x * w) - (area.w * w) / 2, 0) / h;
  const dy = Math.max(Math.abs(y - area.y * h) - (area.h * h) / 2, 0) / h;
  return 1 - area.amount * smoothstep(0, area.soft, Math.hypot(dx, dy));
}

/**
 * One pixel through the pointwise filters: (x, y) counts from the top-left of a w×h frame,
 * values are 0..1. The reference for the shader and the Python render.
 */
export function applyPixel(
  look: Look,
  lut: Lut | null,
  rgb: readonly [number, number, number],
  x: number,
  y: number,
  w: number,
  h: number,
  frame: number,
): [number, number, number] {
  let [r, g, b] = rgb;
  if (look.lut && lut && look.lut.intensity > 0) {
    const [lr, lg, lb] = sampleLut(lut, r, g, b);
    const k = look.lut.intensity;
    r += (clamp01(lr) - r) * k;
    g += (clamp01(lg) - g) * k;
    b += (clamp01(lb) - b) * k;
  }
  const { brightness, contrast, saturation, gamma } = look.eq;
  r = clamp01((r - 0.5) * contrast + 0.5 + brightness);
  g = clamp01((g - 0.5) * contrast + 0.5 + brightness);
  b = clamp01((b - 0.5) * contrast + 0.5 + brightness);
  const luma = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
  r = clamp01(luma + (r - luma) * saturation);
  g = clamp01(luma + (g - luma) * saturation);
  b = clamp01(luma + (b - luma) * saturation);
  if (gamma !== 1) {
    r = r ** (1 / gamma);
    g = g ** (1 / gamma);
    b = b ** (1 / gamma);
  }
  const { temperature, tint } = look.color;
  r = clamp01(r * (1 + COLOR_GAIN * temperature));
  g = clamp01(g * (1 - COLOR_GAIN * tint));
  b = clamp01(b * (1 - COLOR_GAIN * temperature));
  if (look.vignette.amount > 0) {
    const d = Math.hypot(x - look.vignette.x * w, y - look.vignette.y * h) / Math.hypot(w / 2, h / 2);
    const f = 1 - look.vignette.amount * smoothstep(look.vignette.size, 1, d);
    r *= f;
    g *= f;
    b *= f;
  }
  if (look.area.amount > 0) {
    const f = areaGain(look.area, x, y, w, h);
    r *= f;
    g *= f;
    b *= f;
  }
  if (look.grain > 0) {
    const n = (grainNoise(x, y, frame) - 0.5) * GRAIN_SPREAD * look.grain;
    r = clamp01(r + n);
    g = clamp01(g + n);
    b = clamp01(b + n);
  }
  return [r, g, b];
}

/**
 * Applies the pointwise filters and then `alpha` (the clip's fade over black) to RGBA pixels
 * of a w×h frame in place. Used by the canvas compositor and the web export without WebGL.
 */
export function applyToImageData(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  look: Look,
  lut: Lut | null,
  frame: number,
  alpha: number,
): void {
  const px: [number, number, number] = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[0] = data[i]! / 255;
      px[1] = data[i + 1]! / 255;
      px[2] = data[i + 2]! / 255;
      const [r, g, b] = applyPixel(look, lut, px, x, y, w, h, frame);
      data[i] = Math.round(r * alpha * 255);
      data[i + 1] = Math.round(g * alpha * 255);
      data[i + 2] = Math.round(b * alpha * 255);
    }
  }
}

/** Paths of the LUT files the clips use. */
export function lutPaths(clips: readonly Clip[]): string[] {
  const out = new Set<string>();
  for (const clip of clips) {
    const path = lookOf(clip.filters).lut?.path;
    if (path) out.add(path);
  }
  return [...out];
}

/** Where a LUT file a user adds is kept in the project. */
export const LUT_DIR = "luts";

/** LUT files of a project, read and parsed once; `get` is synchronous for the compositors. */
export class LutCache {
  private entries = new Map<string, Lut | null>();
  private failures = new Map<string, string>();

  constructor(
    private readonly load: (path: string) => Promise<Blob>,
    private readonly onReady: () => void = () => {},
  ) {}

  /** The LUT, or null while it loads (the clip is drawn without it) or when it is broken. */
  get(path: string): Lut | null {
    if (this.entries.has(path)) return this.entries.get(path)!;
    this.entries.set(path, null);
    void this.fetch(path).then(() => this.onReady());
    return null;
  }

  /** Loads every LUT the clips use (the export waits for this before drawing). */
  async preload(paths: readonly string[]): Promise<void> {
    await Promise.all(paths.filter((p) => !this.entries.get(p)).map((p) => this.fetch(p)));
  }

  /** Why a LUT could not be used, for the inspector. */
  error(path: string): string | null {
    return this.failures.get(path) ?? null;
  }

  private async fetch(path: string): Promise<void> {
    try {
      const lut = parseCube(await (await this.load(path)).text());
      this.entries.set(path, lut);
      this.failures.delete(path);
    } catch (error) {
      this.entries.set(path, null);
      this.failures.set(path, error instanceof Error ? error.message : String(error));
    }
  }
}

/** A safe, free file name for a LUT: the original stem, then -2, -3... (as the Python engine). */
export function lutFileName(name: string, taken: ReadonlySet<string>): string {
  const base = name.replace(/^.*[/\\]/, "").replace(/\.[^.]*$/, "");
  const stem =
    [...base]
      .map((ch) => (/[\p{L}\p{N}_-]/u.test(ch) ? ch : "_"))
      .join("")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "lut";
  let candidate = `${stem}.cube`;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++) candidate = `${stem}-${index}.cube`;
  return candidate;
}
