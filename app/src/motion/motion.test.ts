import { describe, expect, it } from "vitest";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { bakeDescription, scanPixels } from "./bake";
import { defaultParams } from "./defaults";
import { freeSlot, insertGraphic, setGraphicParams, setTheme } from "./edit";
import { frameRange, graphicClips, paramsOf, templateFrame, TEMPLATE_IDS, TEMPLATES, themeOf } from "./graphics";
import { eased, inOut, rng, tween, valueAt, type Ease } from "./keys";
import { drawScene, fitText, wrapLines, type Ctx2D, type Scene } from "./scene";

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
    expect(TEMPLATE_IDS).toEqual(["chapter_title", "big_date", "place_caption"]);
    for (const id of TEMPLATE_IDS) {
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
