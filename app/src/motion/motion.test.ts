import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../i18n/en.json";
import ru from "../i18n/ru.json";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { bakeDescription, scanPixels } from "./bake";
import { defaultParams } from "./defaults";
import { freeSlot, insertGraphic, setGraphicParams, setTheme } from "./edit";
import { drawTemplateFrame, frameRange, graphicClips, paramsOf, sceneKey, templateFrame, TEMPLATE_IDS, TEMPLATES, THEME_IDS, THEMES, themeOf } from "./graphics";
import { eased, inOut, rng, tween, valueAt, type Ease } from "./keys";
import { lineStarts, revealSpan } from "./reveal";
import { DESIGN_H, DESIGN_W, drawScene, fitText, withDesign, wrapLines, type Ctx2D, type Scene } from "./scene";
import { axisNumber, formatQuantity, formatShare, niceTicks, parseItems, parseQuantity, stepDecimals } from "./templates/data";
import { parseEvents, yearOf } from "./templates/dates";
import { parseEntry, parseOutline, parseSteps, placeTree } from "./templates/schemes";
import { boxExit, formatPosition, parseArea, parsePoint, pointerLayout, positionValues } from "./templates/accents";
import { polylineShare } from "./themes/shared";
import { scaleBarKm } from "./themes/maps";
import coarse from "../assets/maps/world-coarse.json";
import fine from "../assets/maps/world-fine.json";
import gazetteer from "../assets/maps/gazetteer.json";
import areaTopology from "../assets/maps/areas.json";
import { foundOnMap } from "./autoplace";
import { countryFrame, decodeMapData, findCountry, findPlace, findTerritory, installMapData, isAreaRef, territoryFrame, mapData, parseCoords, parsePlaceLine, unknownLines, type Gazetteer, type Topology } from "./map/data";
import { fitView, latOf, mercY, toScreen, unwrapLongitudes, viewBounds, zoomBetween } from "./map/geo";
import { clearScenes, loadGraphicsAssets } from "./graphics";
import { setBordersSource, type BordersSnapshot } from "./map/history";
import { bowed, landGrid, MAX_ROUTES, parseRoutes, pointAt, routeLength, routeShapes, seaWay, smoothCurve, unknownStops } from "./map/route";
import { givenTimes, routeWindows, spokenWindows } from "./templates/maps";
import { signsOf, signWorth } from "./templates/armies";
import { silhouette } from "./army/silhouettes";
import { taper } from "./themes/shared";
import { readFileSync } from "node:fs";

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c1",
  asset_id: null,
  template_id: "big_date",
  start_us: 0,
  in_us: 0,
  out_us: 6_000_000,
  speed: 1,
  transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
  motion: null,
  opacity: 1,
  fade_in_us: 0,
  fade_out_us: 0,
  filters: [],
  transition_in: null,
  audio: null,
  params: { date: "1453", caption: "x" },
  ...over,
});

const track = (kind: TrackKind, clips: Clip[] = [], extra: Partial<Track> = {}): Track => ({
  id: `track_${kind}`,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const timeline = (graphics: Clip[] = [], extra: Partial<Track> = {}): Timeline => ({
  duration_us: 0,
  tracks: [track("graphics", graphics, extra), track("main_video")],
  markers: [],
});

/** A context that measures every letter as half the font size wide. */
function fakeCtx(): Ctx2D {
  const state = { font: "10px x" };
  return {
    get font() {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    measureText: (s: string) => ({ width: s.length * 0.5 * Number(/([\d.]+)px/.exec(state.font)![1]) }),
    save() {},
    restore() {},
    translate() {},
  } as unknown as Ctx2D;
}

describe("keys", () => {
  it("eases from 0 to 1", () => {
    for (const e of ["linear", "in", "out", "inOut", "expoOut", "expoInOut", "backOut"] as Ease[]) {
      expect(eased(e, 0)).toBeCloseTo(0, 6);
      expect(eased(e, 1)).toBeCloseTo(1, 6);
    }
    expect(eased("hold", 0.99)).toBe(0);
    expect(eased("linear", 2)).toBe(1);
  });

  it("interpolates and holds outside the keys", () => {
    const k = tween(1, 3, 10, 20, "linear");
    expect(valueAt(k, 0)).toBe(10);
    expect(valueAt(k, 2)).toBe(15);
    expect(valueAt(k, 5)).toBe(20);
    expect(valueAt(7, 5)).toBe(7);
  });

  it("rises, holds and comes back", () => {
    const k = inOut(0, 4, 1, 1, 0, 1, "linear", "linear");
    expect(valueAt(k, 0.5)).toBeCloseTo(0.5);
    expect(valueAt(k, 2)).toBe(1);
    expect(valueAt(k, 3.5)).toBeCloseTo(0.5);
    // A clip shorter than in + out still rises and falls.
    const short = inOut(0, 1, 1, 1, 0, 1);
    expect(valueAt(short, 0.5)).toBe(1);
  });

  it("repeats random numbers for the same seed", () => {
    const a = rng(5);
    const b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("scenes and text", () => {
  it("draws layers only in their time, with their evaluated properties", () => {
    const seen: number[] = [];
    const scene: Scene = {
      layers: [
        { from: 1, to: 2, props: { v: tween(1, 2, 0, 10, "linear") }, draw: (_c: Ctx2D, p: Readonly<Record<string, number>>) => seen.push(p.v!) },
        { props: { opacity: 0 }, draw: () => seen.push(-1) },
      ],
    };
    const ctx = { ...fakeCtx(), globalAlpha: 1 } as unknown as Ctx2D;
    for (const t of [0.5, 1.5, 2]) drawScene(ctx, scene, { t, frame: 0, duration: 3 });
    expect(seen).toEqual([5]);
  });

  it("wraps on words and keeps explicit lines", () => {
    const width = (s: string) => s.length;
    expect(wrapLines(width, "aa bb cc", 5)).toEqual(["aa bb", "cc"]);
    expect(wrapLines(width, "a\nb", 50)).toEqual(["a", "b"]);
    expect(wrapLines(width, "averyverylongword x", 5)).toEqual(["averyverylongword", "x"]);
  });

  it("shrinks a title to fit, upper-casing it in the project's language", () => {
    const style = { family: "x", weight: 500, color: "#fff", tracking: 0, uppercase: true };
    const fit = fitText(fakeCtx(), "istanbul", style, "tr", 200, 1, 100, 20);
    expect(fit.lines).toEqual(["İSTANBUL"]);
    expect(fit.px).toBeLessThan(100);
    expect(fit.widths[0]).toBeLessThanOrEqual(200);
    const two = fitText(fakeCtx(), "one two three four", style, "en", 200, 2, 40, 20);
    expect(two.lines.length).toBe(2);
  });
});

describe("graphics clips", () => {
  it("knows its templates, with defaults in every content language", () => {
    expect(TEMPLATE_IDS).toEqual([
      "chapter_title",
      "big_date",
      "place_caption",
      "years_later",
      "year_counter",
      "timeline_events",
      "quote",
      "key_term",
      "lower_third",
      "bullet_list",
      "versus",
      "bar_chart",
      "line_chart",
      "pie_chart",
      "number_compare",
      "army_compare",
      "stat_counter",
      "family_tree",
      "hierarchy",
      "cause_effect",
      "detail_outline",
      "magnifier",
      "pointer",
      "document_frame",
      "map_region",
      "map_places",
      "map_zoom",
      "map_borders",
      "map_route",
      "battle_scheme",
      "old_letter",
      "newspaper",
      "dossier",
      "artifact_card",
      "key_phrase",
      "countdown",
      "calendar_flip",
      "era_scale",
      "people_field",
      "chronicle",
      "fill_vessel",
      "globe_place",
      "portrait_quote",
      "battle_front",
      "picture_magnifier",
      "then_now",
      "portrait_alive",
      "atmo_dust",
      "atmo_embers",
      "atmo_smoke",
      "atmo_glints",
      "atmo_fog",
      "atmo_snow",
      "atmo_night",
    ]);
    for (const id of TEMPLATE_IDS) {
      for (const dict of [en, ru]) {
        expect(dict.motion.templates[id as keyof typeof dict.motion.templates], id).toBeTruthy();
        expect(dict.motion.categories[TEMPLATES[id]!.category]).toBeTruthy();
        for (const p of TEMPLATES[id]!.params) {
          expect(dict.motion.params[p.key as keyof typeof dict.motion.params], p.key).toBeTruthy();
          // Every value of a choice is named in the interface.
          const names = (dict.motion.choices as Record<string, Record<string, string>>)[p.key];
          for (const o of p.options ?? []) expect(names?.[o], `${p.key}.${o}`).toBeTruthy();
        }
      }
      for (const lang of ["en", "ru", "es", "de"] as const) {
        const params = defaultParams(id, lang);
        expect(Object.keys(params)).toEqual(TEMPLATES[id]!.params.map((p) => p.key));
        // A map's date is optional (empty means present-day borders); empty item times spread the items evenly;
        // a picture is the user's own choice (empty: a placeholder, ADR 0110).
        const pictures = new Set(TEMPLATES[id]!.params.filter((p) => p.kind === "picture").map((p) => p.key));
        expect(Object.entries(params).every(([k, v]) => v.length > 0 || k === "map_date" || k === "times" || pictures.has(k))).toBe(true);
      }
    }
  });

  it("rounds timeline time to template frames, whatever the clip's place", () => {
    const c = clip({ start_us: 10_000_000, in_us: 1_000_000, out_us: 3_000_000 });
    expect(frameRange(c, 30)).toEqual({ first: 30, last: 89 });
    expect(templateFrame(c, 10_000_000, 30)).toBe(30);
    expect(templateFrame(c, 10_020_000, 30)).toBe(31); // 1.02 s → frame 30.6 → 31
    expect(templateFrame(c, 12_999_999, 30)).toBe(89);
    // Moving the clip does not change which template frames it shows.
    const moved = { ...c, start_us: 4_321_000 };
    expect(templateFrame(moved, 4_321_000 + 500_000, 30)).toBe(templateFrame(c, 10_500_000, 30));
  });

  it("keeps only the template's texts, cut to their limits", () => {
    const c = clip({ params: { date: "x".repeat(100), caption: "y", other: 1 } });
    expect(paramsOf(c)).toEqual({ date: "x".repeat(60), caption: "y" });
  });

  it("bakes by what the frames show, not by where the clip lies or how it fades", () => {
    const project = { language: "ru", settings: { fps: 30 }, timeline: timeline() } as never;
    const a = bakeDescription(clip(), project, [1920, 1080]);
    expect(bakeDescription(clip({ start_us: 9_000_000, fade_in_us: 500_000, opacity: 0.5 }), project, [1920, 1080])).toEqual(a);
    expect(bakeDescription(clip({ params: { date: "1454", caption: "x" } }), project, [1920, 1080])).not.toEqual(a);
    expect(bakeDescription(clip(), project, [1280, 720])).not.toEqual(a);
  });

  it("finds pixels and their box, the same hash for the same picture", () => {
    const w = 4;
    const h = 3;
    const data = new Uint8ClampedArray(w * h * 4);
    expect(scanPixels(data, w, h)).toEqual({ hash: "empty", box: null });
    data.set([255, 0, 0, 128], (1 * w + 2) * 4);
    data.set([0, 255, 0, 255], (2 * w + 1) * 4);
    const a = scanPixels(data, w, h);
    expect(a.box).toEqual([1, 1, 2, 2]);
    expect(scanPixels(data.slice(), w, h).hash).toBe(a.hash);
    data[(2 * w + 1) * 4] = 1;
    expect(scanPixels(data, w, h).hash).not.toBe(a.hash);
  });
});

describe("editing graphics", () => {
  it("puts a new clip in the first free place", () => {
    const busy = [clip({ id: "a", start_us: 0, out_us: 5_000_000 }), clip({ id: "b", start_us: 6_000_000, out_us: 2_000_000 })];
    expect(freeSlot(busy, 0, 1_000_000)).toBe(5_000_000);
    expect(freeSlot(busy, 0, 2_000_000)).toBe(8_000_000);
    expect(freeSlot(busy, 9_000_000, 2_000_000)).toBe(9_000_000);
  });

  it("inserts, edits texts and chooses the theme", () => {
    const inserted = insertGraphic(timeline(), "chapter_title", 2_000_000, { kicker: "K", title: "T", junk: "z" }, "g1")!;
    expect(inserted.clipId).toBe("g1");
    const added = inserted.timeline.tracks[0]!.clips[0]!;
    expect(added).toMatchObject({ template_id: "chapter_title", start_us: 2_000_000, in_us: 0, out_us: 5_000_000, params: { kicker: "K", title: "T" } });
    expect(inserted.timeline.duration_us).toBe(7_000_000);
    expect(graphicClips(inserted.timeline)).toHaveLength(1);

    const edited = setGraphicParams(inserted.timeline, "g1", { title: "New", other: "x" })!;
    expect(edited.tracks[0]!.clips[0]!.params).toEqual({ kicker: "K", title: "New" });
    expect(setGraphicParams(inserted.timeline, "nope", { title: "x" })).toBeNull();

    expect(themeOf(edited).id).toBe("cinematic");
    expect(setTheme(edited, "cinematic")!.tracks[0]!.params).toEqual({ theme: "cinematic" });
    expect(setTheme(edited, "nope" as never)).toBeNull();
    expect(insertGraphic(timeline([], { locked: true }), "big_date", 0, {}, "x")).toBeNull();
    expect(insertGraphic(timeline(), "nope", 0, {}, "x")).toBeNull();
  });

  it("draws nothing from a hidden graphics track", () => {
    expect(graphicClips(timeline([clip()], { hidden: true }))).toEqual([]);
  });
});

/** A context that accepts every call and records the texts it fills. */
function anyCtx(texts: string[] = []): Ctx2D {
  const state: Record<string | symbol, unknown> = { font: "10px x", globalAlpha: 1 };
  const gradient = { addColorStop() {} };
  return new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 0.5 * Number(/([\d.]+)px/.exec(String(target.font))![1]) });
      if (key === "createRadialGradient" || key === "createLinearGradient") return () => gradient;
      if (key === "createPattern") return () => ({});
      if (key === "createImageData") return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
      if (key === "fillText") return (s: string) => texts.push(s);
      return () => undefined;
    },
    set(target, key, v) {
      target[key] = v;
      return true;
    },
    has: () => true,
  }) as unknown as Ctx2D;
}

describe("themes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are six, each with its own way of revealing titles, and named in the interface", () => {
    expect(THEME_IDS).toEqual(["cinematic", "staff", "analytic", "noir", "science", "legend"]);
    const reveals = THEME_IDS.map((id) => THEMES[id].motion.titleReveal);
    expect(new Set(reveals).size).toBe(THEME_IDS.length);
    for (const id of THEME_IDS) {
      expect(THEMES[id].id).toBe(id);
      expect(THEMES[id].fonts.length).toBeGreaterThan(0);
      for (const dict of [en, ru]) {
        expect(dict.motion.themes[id]).toBeTruthy();
        expect(dict.motion.themeHints[id]).toBeTruthy();
      }
    }
  });

  it("draw every template in every theme from start to end", () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    const fps = 10;
    for (const themeId of THEME_IDS) {
      const theme = THEMES[themeId];
      for (const id of TEMPLATE_IDS) {
        const c = clip({ id: `${themeId}_${id}`, template_id: id, out_us: TEMPLATES[id]!.durationUs, params: defaultParams(id, "ru") });
        const { first, last } = frameRange(c, fps);
        const shown = new Set<string>();
        for (let n = first; n <= last; n++) {
          const texts: string[] = [];
          drawTemplateFrame(anyCtx(texts), c, theme, "ru", n, fps, 1920, 1080);
          texts.forEach((t) => shown.add(t));
        }
        // Every text of the clip is shown in full at some point (places on the frame are not texts).
        const texts = TEMPLATES[id]!.params.filter((p) => p.kind === "text" || p.kind === "multiline");
        for (const value of texts.map((p) => defaultParams(id, "ru")[p.key]!)) {
          const words = value
            .toLocaleUpperCase("ru")
            .split(/\s+/)
            .filter((w) => /[\p{L}\p{N}]/u.test(w));
          const all = [...shown].join(" ").toLocaleUpperCase("ru");
          for (const w of words) expect(all, `${themeId}/${id}: ${w}`).toContain(w);
        }
      }
      const ctx = anyCtx();
      for (let frame = 0; frame < 3; frame++) theme.finish(ctx, { t: frame / fps, frame, duration: 1 });
      theme.rule(ctx, 0, 0, 100, 0.5, true);
      theme.chart.grid(ctx, 0, 0, 100, 0.5, false, true);
      for (const share of [0, 0.4, 1]) theme.chart.line(ctx, [[0, 0], [10, 10], [20, 0]], share, 50);
      for (const reveal of [0, 0.3, 1]) theme.quote(ctx, { x: 300, y: 300, w: 800, h: 200 }, reveal);
      for (const reveal of [0, 0.3, 1]) for (const emphasis of [false, true]) theme.scheme.node(ctx, { x: 300, y: 300, w: 300, h: 90 }, reveal, emphasis);
      for (const share of [0, 0.5, 1]) for (const arrow of [false, true]) theme.scheme.link(ctx, [[0, 0], [0, 40], [90, 40]], share, arrow);
      theme.scheme.link(ctx, [[5, 5], [5, 5]], 1, true);
      for (const reveal of [0, 0.3, 0.8, 1]) {
        theme.accent.ring(ctx, { x: 300, y: 300, w: 200, h: 120 }, reveal);
        theme.accent.lens(ctx, 900, 500, 150, reveal);
        theme.accent.frame(ctx, { x: 600, y: 100, w: 500, h: 700 }, reveal);
      }
      expect(theme.accent.dim.alpha).toBeGreaterThan(0);
    }
    // Draws every frame of every template in every theme: slow when the whole suite runs in parallel.
  }, 30_000);

  it("draw the tall layouts of a Short in every theme, all texts shown (ADR 0089)", () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    const fps = 10;
    const tall = TEMPLATE_IDS.filter((id) => TEMPLATES[id]!.tall);
    expect(tall).toEqual(expect.arrayContaining(["map_region", "map_route", "bullet_list", "versus", "bar_chart", "stat_counter", "big_date", "quote"]));
    for (const themeId of THEME_IDS) {
      const theme = THEMES[themeId];
      for (const id of tall) {
        const c = clip({ id: `tall_${themeId}_${id}`, template_id: id, out_us: TEMPLATES[id]!.durationUs, params: defaultParams(id, "ru") });
        const { first, last } = frameRange(c, fps);
        const shown = new Set<string>();
        for (let n = first; n <= last; n += 3) {
          const texts: string[] = [];
          drawTemplateFrame(anyCtx(texts), c, theme, "ru", n, fps, 1080, 1920);
          texts.forEach((t) => shown.add(t));
        }
        const all = [...shown].join(" ").toLocaleUpperCase("ru");
        expect(all.length, `${themeId}/${id}`).toBeGreaterThan(0);
        // The tall layout is built and drawn in its own design space, which is then put back.
        expect([DESIGN_W, DESIGN_H]).toEqual([1920, 1080]);
      }
    }
    // A wide frame keeps the wide layout: the scene keys differ.
    const c = clip({ template_id: "bullet_list", params: defaultParams("bullet_list", "ru") });
    expect(sceneKey(c, THEMES.cinematic, "ru", false, true)).not.toBe(sceneKey(c, THEMES.cinematic, "ru"));
  }, 30_000);

  it("puts the map's centre in the part of a tall frame graphics use (ADR 0089)", () => {
    const v = { x: 10, y: 20, w: 40 };
    expect(toScreen(v, 10, 20)).toEqual([960, 540]);
    const [x, y] = withDesign(1080, 1920, () => toScreen(v, 10, 20));
    expect(x).toBe(540);
    expect(y).toBeGreaterThan(230);
    expect(y).toBeLessThan(1300);
    // A box is fitted into that part, so it is narrower than in the wide frame.
    const box = { x0: 0, y0: 0, x1: 10, y1: 10 };
    expect(withDesign(1080, 1920, () => fitView(box)).w).toBeGreaterThan(0);
  });

  it("time title lines one after another", () => {
    const lines = ["ONE TWO", "THREE"];
    const stamp = lineStarts("stamp", lines, 1);
    expect(stamp[0]).toBe(1);
    expect(stamp[1]).toBeGreaterThan(1 + revealSpan("stamp", lines[0]!));
    const sweep = lineStarts("sweep", lines, 0);
    expect(sweep[1]).toBeLessThan(revealSpan("sweep", lines[0]!));
    expect(revealSpan("cut", "a b c")).toBeCloseTo(0.48);
  });
});

describe("date templates", () => {
  it("read events as date and text, one per line", () => {
    expect(parseEvents("1204 — Sack\n\n1261 - Restored\n29 May 1453: Falls\n1914–1918 — War\nonly a date")).toEqual([
      { when: "1204", what: "Sack" },
      { when: "1261", what: "Restored" },
      { when: "29 May 1453", what: "Falls" },
      { when: "1914–1918", what: "War" },
      { when: "only a date", what: "" },
    ]);
    expect(parseEvents("1\n2\n3\n4\n5\n6\n7")).toHaveLength(6);
  });

  it("count whole years only", () => {
    expect(yearOf(" 1453 ")).toBe(1453);
    expect(yearOf("-490")).toBe(-490);
    expect(yearOf("−44")).toBe(-44);
    expect(yearOf("1453 AD")).toBeNull();
  });

  it("show the first year, then count to the last", () => {
    const c = clip({ template_id: "year_counter", params: { from: "1000", to: "1100", caption: "" } });
    const seen: string[] = [];
    for (let n = 0; n < 60; n++) {
      const texts: string[] = [];
      drawTemplateFrame(anyCtx(texts), c, THEMES.cinematic, "en", n, 10, 1920, 1080);
      seen.push(...texts);
    }
    const years = seen.map(Number).filter((v) => !Number.isNaN(v));
    expect(years[0]).toBe(1000);
    expect(years[years.length - 1]).toBe(1100);
    expect(years.every((v, i) => i === 0 || v >= years[i - 1]!)).toBe(true);
  });
});

describe("data templates", () => {
  it("read numbers as people write them", () => {
    expect(parseQuantity("12")).toEqual({ value: 12, prefix: "", suffix: "", decimals: 0 });
    expect(parseQuantity("1,6")).toMatchObject({ value: 1.6, decimals: 1 });
    expect(parseQuantity("1.6")).toMatchObject({ value: 1.6, decimals: 1 });
    expect(parseQuantity("1,600")).toMatchObject({ value: 1600, decimals: 0 });
    expect(parseQuantity("80 000")).toMatchObject({ value: 80000 });
    expect(parseQuantity("80 000")).toMatchObject({ value: 80000 });
    expect(parseQuantity("1.234.567,5")).toMatchObject({ value: 1234567.5, decimals: 1 });
    expect(parseQuantity("1,234,567.25")).toMatchObject({ value: 1234567.25, decimals: 2 });
    expect(parseQuantity("0,125")).toMatchObject({ value: 0.125, decimals: 3 });
    expect(parseQuantity("−5 %")).toEqual({ value: -5, prefix: "", suffix: " %", decimals: 0 });
    expect(parseQuantity("$1,200")).toMatchObject({ value: 1200, prefix: "$" });
    expect(parseQuantity("12,5 млн")).toMatchObject({ value: 12.5, suffix: " млн" });
    expect(parseQuantity("many")).toBeNull();
  });

  it("write numbers in the project's language, as the author wrote them", () => {
    const q = parseQuantity("1,6 млрд")!;
    expect(formatQuantity(q, 1.6, "ru")).toBe("1,6 млрд");
    expect(formatQuantity(q, 1.6, "en")).toBe("1.6 млрд");
    expect(formatQuantity(parseQuantity("$1,200")!, 1200, "en")).toBe("$1,200");
    expect(formatQuantity(parseQuantity("-5")!, -0.2, "en")).toBe("0");
    expect(formatShare(0.78, "en")).toBe("78%");
    expect(formatShare(0.012, "en")).toBe("1.2%");
  });

  it("read items of a chart, skipping lines without a number", () => {
    expect(parseItems("Russia — 12\nAustria-Hungary - 7,8\n\nItaly: 5.6\n1914 – 1918 — 9\nno number\n1900 — -5", 10)).toEqual([
      { label: "Russia", q: { value: 12, prefix: "", suffix: "", decimals: 0 } },
      { label: "Austria-Hungary", q: { value: 7.8, prefix: "", suffix: "", decimals: 1 } },
      { label: "Italy", q: { value: 5.6, prefix: "", suffix: "", decimals: 1 } },
      { label: "1914 – 1918", q: { value: 9, prefix: "", suffix: "", decimals: 0 } },
      { label: "1900", q: { value: -5, prefix: "", suffix: "", decimals: 0 } },
    ]);
    expect(parseItems("a — 1\nb — 2\nc — 3", 2)).toHaveLength(2);
    expect(axisNumber("1453")).toBe(1453);
    expect(axisNumber("1453 AD")).toBeNull();
  });

  it("choose round steps for an axis", () => {
    expect(niceTicks(0, 7.8)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0, 100)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(0.1, 0.9)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(5, 5)).toEqual([0, 2, 4, 6]);
    expect(stepDecimals(0.2)).toBe(1);
    expect(stepDecimals(2.5)).toBe(1);
    expect(stepDecimals(20)).toBe(0);
  });

  it("cut a line at a share of its length", () => {
    const pts = [
      [0, 0],
      [10, 0],
      [10, 10],
    ] as const;
    expect(polylineShare(pts, 0)).toEqual({ path: [[0, 0]], passed: 0 });
    expect(polylineShare(pts, 0.25)).toEqual({ path: [[0, 0], [5, 0]], passed: 1 });
    expect(polylineShare(pts, 0.5).passed).toBe(2);
    expect(polylineShare(pts, 1)).toEqual({ path: [[0, 0], [10, 0], [10, 10]], passed: 3 });
  });

  it("grow bars and count values up to what the author wrote", () => {
    const c = clip({ template_id: "bar_chart", out_us: 9_000_000, params: { title: "", items: "A — 10\nB — 40", unit: "" } });
    const seen: string[] = [];
    for (let n = 0; n < 90; n += 3) {
      const texts: string[] = [];
      drawTemplateFrame(anyCtx(texts), c, THEMES.analytic, "en", n, 10, 1920, 1080);
      seen.push(...texts.filter((t) => /^\d+$/.test(t)));
    }
    const forB = seen.map(Number);
    expect(Math.max(...forB)).toBe(40);
    expect(forB).toContain(10);
  });
});

describe("scheme templates", () => {
  it("read a node: the main mark, bullets and a note after a dash or in brackets", () => {
    expect(parseEntry("Constantine XI — 1405–1453")).toEqual({ text: "Constantine XI", note: "1405–1453", emphasis: false });
    expect(parseEntry("  * Ivan IV (1530–1584)")).toEqual({ text: "Ivan IV", note: "1530–1584", emphasis: true });
    expect(parseEntry("- Austria-Hungary - empire")).toEqual({ text: "Austria-Hungary", note: "empire", emphasis: false });
    expect(parseEntry("Fleet")).toEqual({ text: "Fleet", note: "", emphasis: false });
  });

  it("read an outline by its indents, within the limits", () => {
    const roots = parseOutline("A\n  B\n    C\n  D\n\tE\nF");
    expect(roots.map((r) => r.text)).toEqual(["A", "F"]);
    expect(roots[0]!.children.map((r) => r.text)).toEqual(["B", "D"]);
    expect(roots[0]!.children[0]!.children.map((r) => r.text)).toEqual(["C"]);
    // A tab is four spaces: deeper than "D".
    expect(roots[0]!.children[1]!.children.map((r) => r.text)).toEqual(["E"]);
    // Too deep: the fifth level and below are left out, the next shallower line is kept.
    const deep = parseOutline("1\n 2\n  3\n   4\n    5\n     6\n   7", 15, 4);
    expect(placeTree(deep).depths).toBe(4);
    expect(placeTree(deep).placed.map((p) => p.node.text)).toEqual(["1", "2", "3", "4", "7"]);
    expect(placeTree(parseOutline(Array.from({ length: 20 }, (_, i) => `n${i}`).join("\n"))).placed).toHaveLength(15);
  });

  it("place parents over the middle of their children", () => {
    const { placed, leaves, depths } = placeTree(parseOutline("A\n B\n  C\n  D\n E"));
    expect({ leaves, depths }).toEqual({ leaves: 3, depths: 3 });
    const pos = Object.fromEntries(placed.map((p) => [p.node.text, p.pos]));
    expect(pos).toEqual({ A: 1.25, B: 0.5, C: 0, D: 1, E: 2 });
    expect(placed.find((p) => p.node.text === "C")!.parent).toBe(1);
  });

  it("read a chain by lines or arrows, causes joined by a plus", () => {
    expect(parseSteps("Drought + War → Famine -> Revolt").map((s) => s.map((e) => e.text))).toEqual([["Drought", "War"], ["Famine"], ["Revolt"]]);
    expect(parseSteps("A\n\nB — note\nC").map((s) => s.map((e) => e.text))).toEqual([["A"], ["B"], ["C"]]);
    expect(parseSteps("1\n2\n3\n4\n5\n6")).toHaveLength(5);
    expect(parseSteps("a + b + c + d")[0]).toHaveLength(3);
  });

  it("bring every card of a tree in after the link that leads to it", () => {
    const c = clip({ template_id: "family_tree", out_us: 10_000_000, params: { title: "", people: "Parent\n  Child" } });
    const first = (name: string): number => {
      for (let n = 0; n < 100; n++) {
        const texts: string[] = [];
        drawTemplateFrame(anyCtx(texts), c, THEMES.analytic, "en", n, 10, 1920, 1080);
        if (texts.includes(name)) return n;
      }
      return -1;
    };
    expect(first("Parent")).toBeGreaterThanOrEqual(0);
    expect(first("Child")).toBeGreaterThan(first("Parent") + 5);
  });
});

describe("accent templates", () => {
  it("read places on the frame in per cent, kept inside it", () => {
    expect(parsePoint("25 50")).toEqual({ x: 480, y: 540 });
    expect(parsePoint("25,5%; 150")).toEqual({ x: 489.6, y: 1080 });
    expect(parsePoint("")).toEqual({ x: 960, y: 540 });
    expect(parseArea("10 20 30 40")).toEqual({ x: 192, y: 216, w: 576, h: 432 });
    // Off the edge: moved back in; too small: 2 %.
    expect(parseArea("90 90 30 0")).toEqual({ x: 1344, y: 972, w: 576, h: 21.6 });
    expect(parseArea("1 2")).toEqual({ x: 576, y: 324, w: 768, h: 432 });
    expect(formatPosition(positionValues("area", "90 90 30 0"))).toBe("70 90 30 2");
    expect(formatPosition(positionValues("point", "12.345 7"))).toBe("12.3 7");
  });

  it("put a pointer's label towards the middle, inside the frame", () => {
    for (const [x, y] of [
      [0, 0],
      [1920, 1080],
      [960, 540],
      [100, 900],
    ] as const) {
      const at = pointerLayout({ x, y }, 400, 90);
      expect(at.x).toBeGreaterThanOrEqual(56);
      expect(at.x + 400).toBeLessThanOrEqual(1920 - 56);
      expect(at.y).toBeGreaterThanOrEqual(56);
      expect(at.y + 90).toBeLessThanOrEqual(1080 - 56);
    }
    const left = pointerLayout({ x: 200, y: 540 }, 400, 90);
    expect(left.x + 200).toBeGreaterThan(200);
  });

  it("start an arrow on the edge of its label", () => {
    const box = { x: 100, y: 100, w: 200, h: 100 };
    expect(boxExit(box, 500, 150, 0)).toEqual([300, 150]);
    expect(boxExit(box, 200, 400, 10)).toEqual([200, 210]);
  });
});

describe("maps", () => {
  afterEach(() => {
    installMapData(null);
    clearScenes();
  });
  const load = () =>
    installMapData(decodeMapData(coarse as unknown as Topology, fine as unknown as Topology, gazetteer as unknown as Gazetteer, areaTopology as unknown as Topology));

  it("project latitudes and back", () => {
    expect(mercY(0)).toBeCloseTo(0, 9);
    expect(mercY(45)).toBeLessThan(0); // north is up
    for (const lat of [-60, -10, 0, 33, 71]) expect(latOf(mercY(lat))).toBeCloseTo(lat, 9);
    expect(mercY(90)).toBe(mercY(84));
  });

  it("fit a box with room around it and fly between views", () => {
    const v = fitView({ x0: 0, y0: -10, x1: 20, y1: 0 }, 0.1, 1);
    const b = viewBounds(v);
    expect(b.x0).toBeLessThan(0);
    expect(b.x1).toBeGreaterThan(20);
    expect(toScreen(v, v.x, v.y)).toEqual([960, 540]);
    const a = { x: 0, y: 0, w: 300 };
    const z = { x: 29, y: mercY(41), w: 7 };
    expect(zoomBetween(a, z, 0)).toMatchObject({ x: 0, y: 0 });
    expect(zoomBetween(a, z, 0).w).toBeCloseTo(300, 6);
    const end = zoomBetween(a, z, 1);
    expect(end.x).toBeCloseTo(29, 6);
    expect(end.w).toBeCloseTo(7, 6);
    expect(zoomBetween(a, z, 0.5).w).toBeLessThan(300);
  });

  it("keep places across the 180th meridian together", () => {
    expect(unwrapLongitudes([139.7, -157.9, -177.4, 121])).toEqual([139.7, 202.1, 182.6, 121]);
    expect(unwrapLongitudes([2.3, 13.4, -3.7])).toEqual([2.3, 13.4, -3.7]);
    expect(unwrapLongitudes([10])).toEqual([10]);
  });

  it("read coordinates and place lines", () => {
    expect(parseCoords("48.86, 2.35")).toEqual([48.86, 2.35]);
    expect(parseCoords("48,86 2,35")).toEqual([48.86, 2.35]);
    expect(parseCoords("33.9 S 18.4 E")).toEqual([-33.9, 18.4]);
    expect(parseCoords("40.4 N 3.7 W")).toEqual([40.4, -3.7]);
    expect(parseCoords("40,4 с. ш.")).toBeNull();
    expect(parseCoords("Paris")).toBeNull();
    expect(parsePlaceLine("Константинополь — Стамбул")).toEqual({ label: "Константинополь", query: "Стамбул" });
    expect(parsePlaceLine("Кан — 49.18, -0.37")).toEqual({ label: "Кан", query: "49.18, -0.37" });
    expect(parsePlaceLine("Saint-Lô")).toEqual({ label: "Saint-Lô", query: "Saint-Lô" });
    expect(parsePlaceLine("49.18 -0.37")).toEqual({ label: "", query: "49.18 -0.37" });
  });

  it("find states, islands, peninsulas, seas and historical names, with outlines (ADR 0091)", () => {
    load();
    const data = mapData()!;
    for (const name of ["Texas", "Бавария", "Sicily", "Камчатка", "Средиземное море", "Константинополь", "Пруссия", "Крым", "Scandinavia"])
      expect(findPlace(data, name), name).not.toBeNull();
    // California is the state, not the peninsula.
    expect(findPlace(data, "Калифорния")![0]).toBeLessThan(-115);
    const texas = findTerritory(data, "Texas")!;
    expect(isAreaRef(texas.ref)).toBe(true);
    expect(territoryFrame(data, texas.ref)).not.toBeNull();
    // A historical country is outlined as the present-day one.
    expect(findTerritory(data, "Персия")!.ref).toBe("IRN");
    // A sea has a place but no outline.
    expect(findTerritory(data, "Средиземное море")).toBeNull();
    expect(unknownLines("regions", "Техас\nСицилия")).toEqual([]);
  });

  it("find places and countries by their names in the content languages", () => {
    expect(unknownLines("places", "Paris")).toBeNull(); // no data yet
    load();
    const data = mapData()!;
    for (const name of ["Стамбул", "Istanbul", "Estambul", "ПАРИЖ", "Köln", "Cologne", "Кёльн"]) expect(findPlace(data, name), name).not.toBeNull();
    // A bigger place wins over a small one of the same name.
    expect(findPlace(data, "Paris")![0]).toBeCloseTo(2.33, 1);
    expect(findPlace(data, "48.86, 2.35")).toEqual([2.35, mercY(48.86)]);
    for (const name of ["Франция", "France", "Frankreich", "Francia", "FRA", "Германия", "Türkei"]) expect(findCountry(data, name), name).not.toBeNull();
    expect(unknownLines("regions", "Франция\nГиперборея")).toEqual(["Гиперборея"]);
    expect(unknownLines("places", "Рим\nКитеж — 56.9, 44.6\nКитеж")).toEqual(["Китеж"]);
    // France is framed without French Guiana.
    const france = countryFrame(data.coarse, "FRA")!;
    expect(france.x0).toBeGreaterThan(-10);
    expect(france.x1).toBeLessThan(12);
  });

  it("draw every map template in every theme with the data in place", () => {
    load();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    for (const themeId of THEME_IDS) {
      for (const id of ["map_region", "map_places", "map_zoom"]) {
        const c = clip({ id: `${themeId}_${id}`, template_id: id, out_us: TEMPLATES[id]!.durationUs, params: defaultParams(id, "ru") });
        const shown = new Set<string>();
        const { first, last } = frameRange(c, 10);
        for (let n = first; n <= last; n++) {
          const texts: string[] = [];
          drawTemplateFrame(anyCtx(texts), c, THEMES[themeId], "ru", n, 10, 1920, 1080);
          texts.forEach((t) => shown.add(t.toLocaleUpperCase("ru")));
        }
        const expected = { map_region: ["ГРЕЦИЯ", "БОЛГАРИЯ", "ТУРЦИЯ"], map_places: ["БУРСА", "ЭДИРНЕ", "КОНСТАНТИНОПОЛЬ"], map_zoom: ["КОНСТАНТИНОПОЛЬ", "1453"] }[id]!;
        for (const name of expected) expect(shown, `${themeId}/${id}: ${name}`).toContain(name);
      }
    }
    vi.unstubAllGlobals();
  });

  it("zoom to a place with a point, a circle or a territory outline, flat or tilted (ADR 0091)", () => {
    load();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    for (const [target, highlight, tilt] of [
      ["Texas", "outline", "0"],
      ["Sicily", "outline", "70"],
      ["Средиземное море", "outline", "30"],
      ["Paris", "circle", "100"],
    ] as const) {
      const params = { ...defaultParams("map_zoom", "ru"), target, label: target, highlight, tilt };
      const c = clip({ id: `zoom_${target}`, template_id: "map_zoom", out_us: TEMPLATES.map_zoom!.durationUs, params });
      const shown = new Set<string>();
      const { first, last } = frameRange(c, 10);
      for (let n = first; n <= last; n++) {
        const texts: string[] = [];
        drawTemplateFrame(anyCtx(texts), c, THEMES[THEME_IDS[0]!], "ru", n, 10, 1920, 1080);
        texts.forEach((t) => shown.add(t.toLocaleUpperCase("ru")));
      }
      expect(shown, target).toContain(target.toLocaleUpperCase("ru"));
    }
    vi.unstubAllGlobals();
  });

  it("leave out suggested maps whose places are not found (ADR 0091)", () => {
    expect(foundOnMap("map_zoom", { target: "Гиперборея" })).toEqual({ target: "Гиперборея" }); // no data yet
    load();
    expect(foundOnMap("map_zoom", { target: "Гиперборея" })).toBeNull();
    expect(foundOnMap("map_zoom", { target: "Texas" })).not.toBeNull();
    expect(foundOnMap("map_places", { places: "Рим\nГиперборея" })!.places).toBe("Рим");
    expect(foundOnMap("map_places", { places: "Гиперборея" })).toBeNull();
    expect(foundOnMap("map_region", { regions: "Гиперборея\nТехас" })!.regions).toBe("Техас");
    expect(foundOnMap("map_region", { regions: "Гиперборея", map_date: "1812" })).not.toBeNull();
    expect(foundOnMap("big_date", { date: "1453" })).not.toBeNull();
  });

  it("draw historical borders and their change in every theme", async () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    const snapshot = (JSON.parse(readFileSync(new URL("../../../engine/tests/fixtures/borders_parity.json", import.meta.url), "utf8")) as { snapshot: { expected: BordersSnapshot } }).snapshot.expected;
    load();
    const asked: string[] = [];
    setBordersSource(async (req) => {
      asked.push(req.path);
      return snapshot;
    });
    const params = { title: "Двое", date_before: "1805", date_after: "1812", regions: "Alpha Empire\nBeta" };
    const c = clip({ id: "borders", template_id: "map_borders", out_us: TEMPLATES.map_borders!.durationUs, params });
    const theme = THEMES.cinematic;
    // The first build asks for the snapshot; the render waits for it.
    await loadGraphicsAssets(theme, [c], "ru");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^maps\/borders_.*_1805-07-01_1812-07-01\.json$/);
    for (const themeId of THEME_IDS) {
      const shown = new Set<string>();
      const { first, last } = frameRange(c, 10);
      for (let n = first; n <= last; n++) {
        const texts: string[] = [];
        drawTemplateFrame(anyCtx(texts), c, THEMES[themeId], "ru", n, 10, 1920, 1080);
        texts.forEach((t) => shown.add(t.toLocaleUpperCase("ru")));
      }
      // Alpha is named in Russian; Beta has no Russian name and keeps the written one. Beta
      // only exists at the second date.
      for (const name of ["АЛЬФА", "BETA", "1805", "1812", "ДВОЕ"]) expect(shown, `${themeId}: ${name}`).toContain(name);
    }
    // A region map with a date asks for its own snapshot.
    const region = clip({ id: "region", template_id: "map_region", out_us: 7_000_000, params: { regions: "Альфа", map_date: "1812" } });
    await loadGraphicsAssets(theme, [region], "ru");
    expect(asked).toHaveLength(2);
    const texts: string[] = [];
    drawTemplateFrame(anyCtx(texts), region, theme, "ru", 40, 10, 1920, 1080);
    expect(texts.map((t) => t.toLocaleUpperCase("ru"))).toContain("АЛЬФА");
    // Library cards never fetch.
    setBordersSource(async () => Promise.reject(new Error("no")));
    drawTemplateFrame(anyCtx(), clip({ ...c, id: "card", params: { ...params, date_before: "1700" } }), theme, "ru", 30, 10, 192, 108, true);
    setBordersSource(null);
    vi.unstubAllGlobals();
  });

  it("read routes: names, stops, land and sea legs", () => {
    const [a, b] = parseRoutes("Великая армия: Ковно — Каунас > Вильно → Москва\n\n  Флот: Лондон ~ Лиссабон ≈ 36.1, -5.35 > Кадис");
    expect(a).toEqual({
      name: "Великая армия",
      stops: [
        { label: "Ковно", query: "Каунас", sea: false },
        { label: "Вильно", query: "Вильно", sea: false },
        { label: "Москва", query: "Москва", sea: false },
      ],
    });
    expect(b!.name).toBe("Флот");
    expect(b!.stops.map((s) => s.sea)).toEqual([false, true, true, false]);
    // Bare coordinates bend the route and are not written.
    expect(b!.stops[2]).toEqual({ label: "", query: "36.1, -5.35", sea: true });
    // A line without a name; a colon inside a stop is not a name.
    expect(parseRoutes("Paris > Lyon")[0]!.name).toBe("");
    expect(parseRoutes(Array.from({ length: 8 }, () => "A > B").join("\n"))).toHaveLength(MAX_ROUTES);
  });

  it("join stops with a smooth curve through every one of them", () => {
    const pts: [number, number][] = [
      [0, 0],
      [10, 5],
      [20, 0],
      [30, 8],
    ];
    const c = smoothCurve(pts, 0.5);
    expect(c.at).toHaveLength(4);
    c.at.forEach((i, k) => expect(c.pts[i]).toEqual(pts[k]));
    // It stays near the polyline (centripetal: no loops, no wild overshoot).
    for (const [, y] of c.pts) expect(Math.abs(y)).toBeLessThan(11);
    // Two stops bow to the left of the way: going east, the arc rises (north is -y).
    expect(bowed([0, 0], [10, 0])[1]).toBeLessThan(0);
  });

  it("taper an arrow along a path and stop its body short of the head", () => {
    const t = taper(
      [
        [0, 0],
        [100, 0],
      ],
      6,
      16,
      30,
    )!;
    expect(t.tip).toEqual([100, 0]);
    expect(t.base[0]).toBeCloseTo(70, 6);
    expect(t.left[0]![1] - t.right[0]![1]).toBeCloseTo(6, 6);
    expect(t.left.at(-1)![1] - t.right.at(-1)![1]).toBeCloseTo(16, 6);
    expect(taper([[0, 0]], 6, 16, 30)).toBeNull();
  });

  it("send a sea leg round the land", () => {
    load();
    const d = mapData()!;
    const venice = findPlace(d, "Venice")!;
    const istanbul = findPlace(d, "Istanbul")!;
    const grid = landGrid(d.coarse, { x0: 10, x1: 30, y0: mercY(47), y1: mercY(35) }, 0.25);
    // Italy is land, the Ionian Sea is not.
    const cellAt = (lon: number, lat: number) => grid.cells[Math.floor((mercY(lat) - grid.y0) / grid.cell) * grid.w + Math.floor((lon - grid.x0) / grid.cell)];
    expect(cellAt(13, 42.5)).toBe(2);
    expect(cellAt(18.5, 37)).toBe(0);
    const way = seaWay(d.coarse, venice, istanbul);
    expect(way.length).toBeGreaterThan(1);
    // Down the Adriatic and round the Peloponnese: the way passes south of 37.5° N.
    expect(Math.max(...way.map((p) => p[1]))).toBeGreaterThan(mercY(37.5));
    // Open sea needs no detour.
    expect(seaWay(d.coarse, [5, mercY(40)], [8, mercY(39)])).toEqual([]);
    // The curve keeps off the land up to the Dardanelles (narrower than a cell of the grid:
    // crossed over the least land there is); it may graze an island's corner.
    const [r] = routeShapes(d, parseRoutes("Venice ~ Istanbul"), d.coarse);
    const inland = r!.pts.filter((p, i) => i > 8 && p[0] < 25.5 && cellAt(p[0], latOf(p[1])) === 2);
    expect(inland.length).toBeLessThanOrEqual(4);
  });

  it("shape routes: colours by name, stops on the curve, points along it", () => {
    load();
    const d = mapData()!;
    const routes = routeShapes(d, parseRoutes("Army: Paris > Lyon\nArmy: Lyon > Turin\nFleet: Marseille ~ Genoa\nAtlantis > Paris"), d.coarse);
    // The last line has one stop that is found: no route.
    expect(routes.map((r) => r.color)).toEqual([0, 0, 1]);
    const [first] = routes;
    expect(first!.pts[first!.stops[1]!.index]).toEqual(findPlace(d, "Lyon"));
    expect(pointAt(first!, 0)).toEqual(findPlace(d, "Paris"));
    expect(pointAt(first!, 1)[0]).toBeCloseTo(findPlace(d, "Lyon")![0], 9);
    expect(routeLength(first!)).toBeGreaterThan(3);
    expect(unknownStops(d, "Paris > Atlantis > Китеж — 56.9, 44.6")).toEqual(["Atlantis"]);
    for (const lang of ["en", "ru", "es", "de"] as const) expect(unknownStops(d, defaultParams("map_route", lang).routes!), lang).toEqual([]);
  });

  it("time routes one after another or together", () => {
    const seq = routeWindows([10, 10, 30], 1, 9, false);
    expect(seq[0]!.start).toBe(1);
    expect(seq[2]!.dur).toBeGreaterThan(seq[0]!.dur);
    const last = seq[2]!;
    expect(last.start + last.dur).toBeCloseTo(9, 6);
    for (const w of routeWindows([10, 30], 1, 9, true)) expect(w).toEqual({ start: 1, dur: 8 });
  });

  it("start routes and places when the narrator names them", () => {
    const w = spokenWindows([10, 10], [1.5, 4], 8);
    expect(w[0]).toEqual({ start: 1.5, dur: 2.3 });
    expect(w[1]).toEqual({ start: 4, dur: 4 });
    expect(givenTimes({ times: "0.1, 3, 2" }, 3, 0.4, 6)).toEqual([0.4, 3, 3.25]);
    expect(givenTimes({ times: "9" }, 1, 0.4, 6)).toEqual([6]);
    expect(givenTimes({ times: "1,2" }, 3, 0.4, 6)).toBeNull();
    expect(givenTimes({ times: "" }, 1, 0.4, 6)).toBeNull();
  });

  it("draw the route template in every theme, with either camera", () => {
    load();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    for (const themeId of THEME_IDS) {
      for (const camera of ["whole", "follow"]) {
        const params = { ...defaultParams("map_route", "ru"), camera, routes: `${defaultParams("map_route", "ru").routes}\nОсманы: Эдирне > Константинополь — Стамбул` };
        const c = clip({ id: `${themeId}_route_${camera}`, template_id: "map_route", out_us: TEMPLATES.map_route!.durationUs, params });
        const shown = new Set<string>();
        const { first, last } = frameRange(c, 10);
        for (let n = first; n <= last; n++) {
          const texts: string[] = [];
          drawTemplateFrame(anyCtx(texts), c, THEMES[themeId], "ru", n, 10, 1920, 1080);
          texts.forEach((t) => shown.add(t.toLocaleUpperCase("ru")));
        }
        for (const name of ["ВЕНЕЦИЯ", "ЗАРА", "КОРФУ", "КОНСТАНТИНОПОЛЬ", "ЭДИРНЕ", "КРЕСТОНОСЦЫ", "ОСМАНЫ", "ЧЕТВЁРТЫЙ КРЕСТОВЫЙ ПОХОД"])
          expect(shown, `${themeId}/${camera}: ${name}`).toContain(name);
      }
    }
    vi.unstubAllGlobals();
  });

  it("lead routes with unit signs of the era, a fleet by sea", () => {
    load();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    const d = mapData()!;
    expect(routeShapes(d, parseRoutes("Venice ~ Corfu ~ Istanbul\nParis > Lyon ~ Genoa"), d.coarse).map((r) => r.bySea)).toEqual([true, false]);
    for (const themeId of THEME_IDS) {
      const theme = THEMES[themeId];
      const drawn: { sil: unknown; color: string; enemy: boolean }[] = [];
      const unit = vi.spyOn(theme.army, "unit").mockImplementation((_c, sil, _x, _y, _s, style) => void drawn.push({ sil, color: style.color, enemy: style.enemy }));
      const params = { ...defaultParams("map_route", "en"), unit: "infantry", era: "auto", routes: "French: Paris > Lyon > Turin\nBritish: Plymouth ~ Lisbon", caption: "1800" };
      const c = clip({ id: `${themeId}_units`, template_id: "map_route", out_us: TEMPLATES.map_route!.durationUs, params });
      const { first, last } = frameRange(c, 10);
      for (let n = first; n <= last; n++) drawTemplateFrame(anyCtx(), c, theme, "en", n, 10, 1920, 1080);
      unit.mockRestore();
      expect(drawn.length, themeId).toBeGreaterThan(0);
      const sils = new Set(drawn.map((u) => u.sil));
      expect(sils).toEqual(new Set([silhouette("infantry", "linear"), silhouette("fleet", "linear")]));
      expect(new Set(drawn.map((u) => u.color))).toEqual(new Set(theme.army.sides));
      expect(drawn.filter((u) => u.enemy).every((u) => u.color === theme.army.sides[1])).toBe(true);
    }
    vi.unstubAllGlobals();
  });

  it("count army strengths in signs of a round worth", () => {
    expect(signWorth(86_000, 24)).toBe(5_000);
    expect(signWorth(7, 24)).toBe(1);
    expect(signWorth(240, 24)).toBe(10);
    expect(signWorth(250, 24)).toBe(20);
    expect(signsOf(86_000, 5_000)).toEqual({ whole: 17, part: expect.closeTo(0.2, 6) });
    expect(signsOf(50_000, 5_000)).toEqual({ whole: 10, part: 0 });
    // A small side still shows a sliver; nobody shows nothing.
    expect(signsOf(100, 5_000)).toEqual({ whole: 0, part: 0.2 });
    expect(signsOf(0, 5_000)).toEqual({ whole: 0, part: 0 });
  });

  it("draw army strengths in every theme: the sides' signs of the era, the names and numbers", () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    for (const themeId of THEME_IDS) {
      const theme = THEMES[themeId];
      const drawn: { sil: unknown; color: string; enemy: boolean }[] = [];
      const unit = vi.spyOn(theme.army, "unit").mockImplementation((_c, sil, _x, _y, _s, style) => void drawn.push({ sil, color: style.color, enemy: style.enemy }));
      const c = clip({ id: `${themeId}_armies`, template_id: "army_compare", out_us: TEMPLATES.army_compare!.durationUs, params: defaultParams("army_compare", "ru") });
      const texts: string[] = [];
      drawTemplateFrame(anyCtx(texts), c, theme, "ru", 85, 10, 1920, 1080);
      unit.mockRestore();
      const shown = texts.map((t) => t.toLocaleUpperCase("ru").replace(/\s/g, " "));
      for (const s of ["РИМЛЯНЕ", "КАРФАГЕНЯНЕ", "86 000", "50 000", "= 5 000"]) expect(shown.some((t) => t.includes(s)), `${themeId}: ${s}`).toBe(true);
      // 17 whole Romans and a cut one (drawn twice: its ghost and itself), 10 Carthaginians, the key.
      expect(drawn.length, themeId).toBe(17 + 2 + 10 + 1);
      expect(new Set(drawn.map((u) => u.sil))).toEqual(new Set([silhouette("infantry", "ancient")]));
      expect(drawn.filter((u) => u.enemy).every((u) => u.color === theme.army.sides[1])).toBe(true);
      expect(drawn.filter((u) => u.enemy)).toHaveLength(10);
    }
    vi.unstubAllGlobals();
  });

  it("draw a battle scheme in every theme: units of both sides, attacks drawn behind them", () => {
    load();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return anyCtx();
        }
      },
    );
    for (const themeId of THEME_IDS) {
      const theme = THEMES[themeId];
      const drawn: { sil: unknown; color: string; enemy: boolean; x: number; y: number; seed: number }[] = [];
      const unit = vi
        .spyOn(theme.army, "unit")
        .mockImplementation((_c, sil, x, y, _s, style) => void drawn.push({ sil, color: style.color, enemy: style.enemy, x, y, seed: style.seed }));
      const routes: { bare?: boolean; color?: string }[] = [];
      const route = vi.spyOn(theme.map, "route").mockImplementation((_c, _pts, _share, _i, style) => void routes.push({ bare: style?.bare, color: style?.color }));
      const c = clip({ id: `${themeId}_battle`, template_id: "battle_scheme", out_us: TEMPLATES.battle_scheme!.durationUs, params: defaultParams("battle_scheme", "ru") });
      const texts: string[] = [];
      const at = (n: number) => {
        drawn.length = 0;
        drawTemplateFrame(anyCtx(texts), c, theme, "ru", n, 10, 1920, 1080);
        return [...drawn];
      };
      const early = at(25);
      const late = at(110);
      unit.mockRestore();
      route.mockRestore();
      expect(early, themeId).toHaveLength(6);
      expect(new Set(early.map((u) => u.sil))).toEqual(new Set([silhouette("infantry", "ancient"), silhouette("cavalry", "ancient")]));
      expect(new Set(early.map((u) => u.color))).toEqual(new Set(theme.army.sides));
      expect(early.filter((u) => u.enemy)).toHaveLength(3);
      // The Carthaginian horse has gone round to the rear of the legions (north is up the frame).
      const hasdrubal = (list: typeof early) => list.find((u) => u.seed === 5)!;
      expect(hasdrubal(late).y, themeId).toBeLessThan(hasdrubal(early).y - 100);
      expect(hasdrubal(late).x, themeId).toBeGreaterThan(hasdrubal(early).x + 100);
      // Attacks are the theme's routes without heads, in the colours of the sides.
      // (the legend draws the same routes, short and with heads, as keys).
      expect(routes.filter((r) => r.bare).length, themeId).toBeGreaterThan(0);
      expect(routes.every((r) => theme.army.sides.includes(r.color!))).toBe(true);
      const shown = texts.map((t) => t.toLocaleUpperCase("ru"));
      for (const s of ["ГАННИБАЛ", "КАРФАГЕН", "РИМ", "КАННЫ"]) expect(shown.some((t) => t.includes(s)), `${themeId}: ${s}`).toBe(true);
    }
    vi.unstubAllGlobals();
  });

  it("choose a round length for a scale bar", () => {
    expect(scaleBarKm(1)).toBe(200);
    expect(scaleBarKm(0.05)).toBe(10);
    expect(scaleBarKm(100)).toBe(5000);
  });
});
