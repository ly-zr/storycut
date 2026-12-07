import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../i18n/en.json";
import ru from "../i18n/ru.json";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { bakeDescription, scanPixels } from "./bake";
import { defaultParams } from "./defaults";
import { freeSlot, insertGraphic, setGraphicParams, setTheme } from "./edit";
import { drawTemplateFrame, frameRange, graphicClips, paramsOf, templateFrame, TEMPLATE_IDS, TEMPLATES, THEME_IDS, THEMES, themeOf } from "./graphics";
import { eased, inOut, rng, tween, valueAt, type Ease } from "./keys";
import { lineStarts, revealSpan } from "./reveal";
import { drawScene, fitText, wrapLines, type Ctx2D, type Scene } from "./scene";
import { parseEvents, yearOf } from "./templates/dates";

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
    ]);
    for (const id of TEMPLATE_IDS) {
      for (const dict of [en, ru]) {
        expect(dict.motion.templates[id as keyof typeof dict.motion.templates], id).toBeTruthy();
        expect(dict.motion.categories[TEMPLATES[id]!.category]).toBeTruthy();
        for (const p of TEMPLATES[id]!.params) expect(dict.motion.params[p.key as keyof typeof dict.motion.params], p.key).toBeTruthy();
      }
      for (const lang of ["en", "ru", "es", "de"] as const) {
        const params = defaultParams(id, lang);
        expect(Object.keys(params)).toEqual(TEMPLATES[id]!.params.map((p) => p.key));
        expect(Object.values(params).every((v) => v.length > 0)).toBe(true);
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
        // Every text of the clip is shown in full at some point.
        for (const value of Object.values(defaultParams(id, "ru"))) {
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
      for (const reveal of [0, 0.3, 1]) theme.quote(ctx, { x: 300, y: 300, w: 800, h: 200 }, reveal);
    }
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
