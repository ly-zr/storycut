import { describe, expect, it } from "vitest";
import type { Clip, Project, Timeline, Track } from "../engine/types";
import { bakeDescription, bakeRange } from "./bake";
import { insertAtmosphere } from "./edit";
import { atmosphereTrackOf, drawTemplateFrame, graphicLayers, graphicsTrack, THEMES } from "./graphics";
import type { Ctx2D } from "./scene";
import { amountOf, ATMOSPHERE_KINDS, loopFrame, loopFrames } from "./templates/atmosphere";

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c1",
  asset_id: null,
  template_id: "atmo_dust",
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
  params: { amount: "60" },
  ...over,
});

const track = (id: string, kind: Track["kind"], clips: Clip[], params: Record<string, unknown> = {}): Track => ({
  id,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  params,
  clips,
});

const timeline = (tracks: Track[]): Timeline => ({ duration_us: 30_000_000, tracks, markers: [] });

/** A context that writes down every drawing call with its numbers. */
function recorder(): { ctx: Ctx2D; calls: string[] } {
  const calls: string[] = [];
  const round = (v: unknown) => (typeof v === "number" ? v.toFixed(3) : String(v));
  const gradient = { addColorStop: (...a: unknown[]) => calls.push(`stop ${a.map(round).join(" ")}`) };
  const state: Record<string | symbol, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "createRadialGradient" || key === "createLinearGradient")
        return (...a: unknown[]) => {
          calls.push(`${String(key)} ${a.map(round).join(" ")}`);
          return gradient;
        };
      return (...a: unknown[]) => calls.push(`${String(key)} ${a.map(round).join(" ")}`);
    },
    set(target, key, v) {
      target[key] = v;
      return true;
    },
  }) as unknown as Ctx2D;
  return { ctx, calls };
}

const draw = (kind: string, frame: number, fps = 30, W = 1920, H = 1080, amount = "60"): string[] => {
  const { ctx, calls } = recorder();
  drawTemplateFrame(ctx, clip({ template_id: `atmo_${kind}`, params: { amount } }), THEMES.cinematic, "ru", frame, fps, W, H);
  return calls;
};

describe("atmosphere layers", () => {
  it("loop seamlessly: the frame after the loop is its first frame", () => {
    for (const kind of ATMOSPHERE_KINDS) {
      const loop = loopFrames(30);
      expect(draw(kind, loop), kind).toEqual(draw(kind, 0));
      expect(draw(kind, loop + 7), kind).toEqual(draw(kind, 7));
      // Something moves from frame to frame (slow layers every few frames).
      expect(draw(kind, 30), kind).not.toEqual(draw(kind, 0));
      expect(draw(kind, 0).length, kind).toBeGreaterThan(4);
    }
  });

  it("hold slow layers for a few frames, so baking keeps fewer pictures", () => {
    expect(loopFrames(30)).toBe(240);
    expect([0, 1, 2, 3].map((n) => loopFrame("fog", n, 30))).toEqual([0, 0, 0, 3]);
    expect(draw("fog", 1)).toEqual(draw("fog", 0));
    expect([0, 1, 2].map((n) => loopFrame("dust", n, 30))).toEqual([0, 1, 2]);
    expect(loopFrame("snow", -1, 30)).toBe(239);
  });

  it("read the amount, thicker when more", () => {
    expect(amountOf({ amount: "100" })).toBe(1);
    expect(amountOf({ amount: "3" })).toBe(0.1);
    expect(amountOf({ amount: "" })).toBe(0.6);
    expect(draw("snow", 0, 30, 1920, 1080, "100").length).toBeGreaterThan(draw("snow", 0, 30, 1920, 1080, "10").length);
  });

  it("cover a tall frame too", () => {
    const calls = draw("fog", 0, 30, 1080, 1920);
    expect(calls.some((c) => c.startsWith("fillRect 0.000 0.000 1080.000 1920.000"))).toBe(true);
  });

  it("go on their own track over the scene under the playhead, under the graphics", () => {
    const scene = clip({ id: "v1", asset_id: "a", template_id: null, start_us: 4_000_000, out_us: 7_000_000 });
    const base = timeline([track("g", "graphics", [clip({ id: "t1", template_id: "big_date", start_us: 5_000_000 })]), track("m", "main_video", [scene])]);
    const added = insertAtmosphere(base, "atmo_fog", 5_500_000, { amount: "80" }, "a1")!;
    expect(added.clipId).toBe("a1");
    expect(added.timeline.tracks.map((t) => t.id)).toEqual(["g", "track_atmosphere", "m"]);
    const layer = atmosphereTrackOf(added.timeline)!.clips[0]!;
    expect(layer).toMatchObject({ template_id: "atmo_fog", start_us: 4_000_000, out_us: 7_000_000, fade_in_us: 1_000_000, params: { amount: "80" } });
    expect(graphicsTrack(added.timeline)!.id).toBe("g");
    // Atmosphere is drawn first, under the templates.
    expect(graphicLayers(added.timeline).map((l) => l.map((c) => c.id))).toEqual([["a1"], ["t1"]]);
    // A second one over the same scene goes after the first, as long as the scene.
    const second = insertAtmosphere(added.timeline, "atmo_dust", 5_000_000, {}, "a2")!;
    expect(atmosphereTrackOf(second.timeline)!.clips.find((c) => c.id === "a2")).toMatchObject({ start_us: 11_000_000, out_us: 7_000_000 });
    // Without a picture under the playhead a layer takes the template's length.
    const third = insertAtmosphere(added.timeline, "atmo_snow", 20_000_000, {}, "a3")!;
    expect(atmosphereTrackOf(third.timeline)!.clips.find((c) => c.id === "a3")).toMatchObject({ start_us: 20_000_000, out_us: 8_000_000 });
    expect(insertAtmosphere(base, "big_date", 0, {}, "x")).toBeNull();
  });

  it("bake one loop per kind and amount, whatever the clip", () => {
    const project = { language: "ru", settings: { fps: 30 }, timeline: timeline([]) } as unknown as Project;
    const a = bakeDescription(clip({ out_us: 3_000_000 }), project, [1920, 1080]);
    const b = bakeDescription(clip({ out_us: 40_000_000, in_us: 2_000_000 }), project, [1920, 1080]);
    expect(a).toEqual(b);
    expect(bakeDescription(clip({ params: { amount: "90" } }), project, [1920, 1080])).not.toEqual(a);
    expect(bakeRange(clip({ out_us: 40_000_000 }), 30)).toEqual({ first: 0, last: 239, loop: 240 });
  });
});
