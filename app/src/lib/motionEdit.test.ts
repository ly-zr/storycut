import { describe, expect, it } from "vitest";
import type { Clip, Project, Timeline, Track, TrackKind } from "../engine/types";
import { clipEnd } from "./compositor";
import { chooseMotion, type KenBurnsMotion } from "./kenBurns";
import { AREA_DIM, areaOf, areaParam, focusDetail, motionOf, reshuffleMotion, setArea, setMotion, setMotionFrames, shared } from "./motionEdit";

const S = 1_000_000;
const OPTIONS = { resolution: [1920, 1080] as [number, number] };

function clip(id: string, assetId: string, start: number, motion: KenBurnsMotion | null): Clip {
  return {
    id,
    asset_id: assetId,
    template_id: null,
    start_us: start,
    in_us: 0,
    out_us: 6 * S,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: motion as unknown as Clip["motion"],
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {},
  };
}

const track = (id: string, kind: TrackKind, clips: Clip[]): Track => ({ id, kind, name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips });
const timeline = (...tracks: Track[]): Timeline => ({ duration_us: Math.max(0, ...tracks.flatMap((t) => t.clips.map(clipEnd))), tracks, markers: [] });
const assets = {
  img: { id: "img", kind: "image", path: "a.jpg", width: 1920, height: 1080 },
  vid: { id: "vid", kind: "video", path: "b.mp4", width: 1920, height: 1080 },
} as unknown as Project["assets"];

const start = chooseMotion("x", 6 * S, 1920, 1080, 16 / 9, { previous: null, lastZoom: "zoom_out" });
const tl = () => timeline(track("m", "main_video", [clip("a", "img", 0, start), clip("b", "img", 6 * S, start), clip("v", "vid", 12 * S, null)]));
const motion = (t: Timeline, id: string) => motionOf(t.tracks[0]!.clips.find((c) => c.id === id)!)!;

describe("setMotion", () => {
  it("rebuilds the pattern of every selected picture and leaves videos alone", () => {
    const out = setMotion(tl(), new Set(["a", "b", "v"]), { pattern: "pan_left" }, assets, OPTIONS)!;
    expect(motion(out, "a").pattern).toBe("pan_left");
    expect(motion(out, "b").pattern).toBe("pan_left");
    expect(out.tracks[0]!.clips[2]!.motion).toBeNull();
  });

  it("keeps strength, focus and easing when the pattern changes", () => {
    let out = setMotion(tl(), new Set(["a"]), { strength: 2, focus: { cx: 0.3, cy: 0.6 }, easing: "ease" }, assets, OPTIONS)!;
    out = setMotion(out, new Set(["a"]), { pattern: "zoom_in" }, assets, OPTIONS)!;
    expect(motion(out, "a")).toMatchObject({ pattern: "zoom_in", strength: 2, focus: { cx: 0.3, cy: 0.6 }, easing: "ease" });
    out = setMotion(out, new Set(["a"]), { focus: null }, assets, OPTIONS)!;
    expect(motion(out, "a").focus).toBeUndefined();
  });

  it("changes only the easing of own frames", () => {
    const own = setMotionFrames(tl(), "a", { zoom: 1, cx: 0.2, cy: 0.5 }, { zoom: 1.3, cx: 0.7, cy: 0.4 }, assets)!;
    const out = setMotion(own, new Set(["a"]), { easing: "ease" }, assets, OPTIONS)!;
    expect(motion(out, "a")).toMatchObject({ pattern: "custom", easing: "ease", from: { cx: 0.2 }, to: { zoom: 1.3 } });
  });
});

describe("setMotionFrames", () => {
  it("clamps the frames and never leaves the picture static", () => {
    const out = setMotionFrames(tl(), "a", { zoom: 0.5, cx: -1, cy: 2 }, { zoom: 0.5, cx: -1, cy: 2 }, assets)!;
    const m = motion(out, "a");
    expect(m.from).toEqual({ zoom: 1, cx: 0, cy: 1 });
    expect(m.to.zoom).toBeGreaterThan(1.05);
  });
});

describe("reshuffleMotion", () => {
  it("picks another pattern than the current one", () => {
    for (let i = 0; i < 10; i++) {
      const out = reshuffleMotion(tl(), new Set(["a"]), assets, OPTIONS, String(i))!;
      expect(motion(out, "a").pattern).not.toBe(start.pattern);
    }
  });
});

describe("shared", () => {
  it("gives the common value or undefined", () => {
    expect(shared([1, 1])).toBe(1);
    expect(shared([1, 2])).toBeUndefined();
  });
});

describe("handheld", () => {
  it("is set alone and survives a new pattern", () => {
    let out = setMotion(tl(), new Set(["a"]), { handheld: 0.5 }, assets, OPTIONS)!;
    expect(motion(out, "a")).toMatchObject({ pattern: start.pattern, handheld: 0.5 });
    out = setMotion(out, new Set(["a"]), { pattern: "diagonal" }, assets, OPTIONS)!;
    expect(motion(out, "a").handheld).toBe(0.5);
    out = setMotion(out, new Set(["a"]), { handheld: 0 }, assets, OPTIONS)!;
    expect(motion(out, "a").handheld).toBeUndefined();
  });
});

describe("focusDetail", () => {
  it("moves in to the focus and darkens around where it is seen", () => {
    let out = setMotion(tl(), new Set(["a"]), { focus: { cx: 0.3, cy: 0.6 } }, assets, OPTIONS)!;
    out = focusDetail(out, new Set(["a"]), assets, OPTIONS)!;
    const clipA = out.tracks[0]!.clips[0]!;
    expect(motion(out, "a")).toMatchObject({ pattern: "zoom_in", focus: { cx: 0.3, cy: 0.6 } });
    const light = clipA.filters.find((f) => f.type === "vignette")!;
    expect(light.params).toMatchObject({ amount: 0.65 });
    expect(light.params.x as number).toBeLessThan(0.5);
    expect(light.params.y as number).toBeGreaterThan(0.5);
    expect(clipA.filters.filter((f) => f.type === "vignette")).toHaveLength(1);
  });
});

describe("pointOnPicture", () => {
  it("maps the frame centre to the window centre and clamps", async () => {
    const { pointOnPicture } = await import("./motionEdit");
    expect(pointOnPicture(null, 0, 1600, 900, 16 / 9, 0.25, 0.5)).toEqual({ cx: 0.25, cy: 0.5 });
    const motion = { type: "ken_burns", from: { zoom: 2, cx: 0.25, cy: 0.25 }, to: { zoom: 2, cx: 0.25, cy: 0.25 } } as never;
    const p = pointOnPicture(motion, 0, 1600, 900, 16 / 9, 0.5, 0.5);
    expect(p.cx).toBeCloseTo(0.25, 2);
    expect(p.cy).toBeCloseTo(0.25, 2);
    expect(pointOnPicture(null, 0, 1600, 900, 16 / 9, 2, -1)).toEqual({ cx: 1, cy: 0 });
  });
});

describe("rectToView", () => {
  it("is the inverse of viewRect", async () => {
    const { rectToView } = await import("./motionEdit");
    const { viewRect } = await import("./kenBurns");
    const view = { zoom: 1.5, cx: 0.4, cy: 0.6 };
    const back = rectToView(viewRect(view, 2000, 1500, 16 / 9), 2000, 1500, 16 / 9);
    expect(back.zoom).toBeCloseTo(1.5, 2);
    expect(back.cx).toBeCloseTo(0.4, 2);
    expect(back.cy).toBeCloseTo(0.6, 2);
  });
});

describe("area highlight (ADR 0115)", () => {
  const pic = (): Timeline => timeline(track("m", "main_video", [clip("a", "img", 0, start)]));

  it("sets, keeps the strength and removes the area", () => {
    const tl = setArea(pic(), new Set(["a"]), { x: 0.1, y: 0.5, w: 0.4, h: 0.2 })!;
    const clip = tl.tracks[0]!.clips[0]!;
    expect(areaOf(clip)).toEqual({ x: 0.2, y: 0.5, w: 0.4, h: 0.2, amount: AREA_DIM });
    const moved = setArea(tl, new Set(["a"]), { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }, 0.8)!;
    expect(areaOf(moved.tracks[0]!.clips[0]!)?.amount).toBe(0.8);
    const again = setArea(moved, new Set(["a"]), { x: 0.6, y: 0.5, w: 0.3, h: 0.3 })!;
    expect(areaOf(again.tracks[0]!.clips[0]!)?.amount).toBe(0.8);
    expect(areaOf(setArea(again, new Set(["a"]), null)!.tracks[0]!.clips[0]!)).toBeNull();
  });

  it("writes the area as a graphics position", () => {
    expect(areaParam({ x: 0.5, y: 0.5, w: 0.2, h: 0.4 })).toBe("40 30 20 40");
  });
});
