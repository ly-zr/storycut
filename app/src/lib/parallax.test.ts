import { describe, expect, it } from "vitest";
import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { applyParallax, autoParallaxTargets, parallaxAsset, parallaxOf, parallaxParams, removeParallax } from "./parallax";

const S = 1_000_000;
const RES: [number, number] = [1920, 1080];

const origin: MediaAsset["origin"] = {
  type: "archive",
  provider: "met",
  url: "https://example.org/1",
  author: "A. Painter",
  license: "CC0",
  attribution: "A. Painter, CC0",
  prompt: null,
  seed: null,
  model: null,
} as MediaAsset["origin"];

const picture: MediaAsset = { id: "pic", kind: "image", path: "media/pic.jpg", proxy_path: "proxies/pic.jpg", width: 3000, height: 2000, duration_us: null, origin };

const motion = {
  type: "ken_burns",
  pattern: "pan_left",
  from: { zoom: 1, cx: 0.6, cy: 0.5 },
  to: { zoom: 1, cx: 0.4, cy: 0.3 },
  easing: "linear",
};

function clip(extra: Partial<Clip> = {}): Clip {
  return {
    id: "c1",
    asset_id: "pic",
    template_id: null,
    start_us: 2 * S,
    in_us: 0,
    out_us: 6 * S,
    speed: 1,
    transform: { scale: 1.2, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion,
    opacity: 1,
    fade_in_us: S / 2,
    fade_out_us: S / 4,
    filters: [{ type: "eq", params: { contrast: 1.1 } }],
    transition_in: null,
    audio: null,
    params: { scene_ids: ["s1"] },
    ...extra,
  };
}

const timeline = (c: Clip): Timeline => ({
  duration_us: 0,
  markers: [],
  tracks: [{ id: "m", kind: "main_video", name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips: [c] }],
});

const project = (c: Clip): Project =>
  ({
    schema_version: 1,
    id: "p",
    title: "t",
    language: "en",
    created_at: 0,
    updated_at: 0,
    settings: { resolution: RES, fps: 30, sample_rate: 48000 },
    brief: {},
    style_bible: {},
    script: { chapters: [] },
    facts: [],
    pronunciation: {},
    voices: {},
    scenes: [],
    assets: { pic: picture },
    timeline: timeline(c),
  }) as unknown as Project;

// The engine rounds the video up to whole frames.
const result = { path: "media/parallax_abc.mp4", width: 1920, height: 1080, duration_us: 6_000_001, model: "Depth Anything V2 Small" };

describe("parallax", () => {
  it("asks for the clip's length, size, motion and centre", () => {
    const params = parallaxParams(project(clip()), "/p", clip(), "high")!;
    expect(params).toMatchObject({ directory: "/p", path: "media/pic.jpg", duration_us: 6 * S, width: 1920, height: 1080, fps: 30, pattern: "pan_left", strength: "high" });
    expect(params.center).toEqual([0.5, 0.4]);
    // No Ken Burns: the quiet drift around the middle.
    expect(parallaxParams(project(clip({ motion: null })), "/p", clip({ motion: null }), "low")).toMatchObject({ pattern: "drift", center: [0.5, 0.5] });
  });

  it("is only for pictures", () => {
    const p = project(clip());
    p.assets.pic = { ...picture, kind: "video", duration_us: 9 * S };
    expect(parallaxParams(p, "/p", clip(), "medium")).toBeNull();
  });

  it("keeps the picture's source, author and license on the video", () => {
    const asset = parallaxAsset("v1", picture, result);
    expect(asset).toMatchObject({ id: "v1", kind: "video", path: result.path, proxy_path: null, width: 1920, height: 1080, duration_us: result.duration_us });
    expect(asset.origin).toEqual(origin);
  });

  it("swaps the picture for the video and back", () => {
    const video = parallaxAsset("v1", picture, result);
    const on = applyParallax(timeline(clip()), "c1", video, RES, "medium")!;
    const c = on.tracks[0]!.clips[0]!;
    expect(c).toMatchObject({ asset_id: "v1", start_us: 2 * S, in_us: 0, out_us: 6 * S, motion: null, fade_in_us: S / 2, fade_out_us: S / 4 });
    expect(c.filters).toEqual(clip().filters);
    expect(parallaxOf(c)).toEqual({ source: "pic", motion, pattern: "pan_left", strength: "medium" });
    expect(c.params.scene_ids).toEqual(["s1"]);
    // Twice: no.
    expect(applyParallax(on, "c1", video, RES, "high")).toBeNull();

    const off = removeParallax(on, "c1", { pic: picture, v1: video }, RES)!;
    const back = off.tracks[0]!.clips[0]!;
    expect(back).toMatchObject({ asset_id: "pic", out_us: 6 * S, motion });
    expect(parallaxOf(back)).toBeNull();
    expect(back.params.scene_ids).toEqual(["s1"]);
  });

  it("cannot go back without the picture", () => {
    const video = parallaxAsset("v1", picture, result);
    const on = applyParallax(timeline(clip()), "c1", video, RES, "low")!;
    expect(removeParallax(on, "c1", { v1: video }, RES)).toBeNull();
    expect(removeParallax(timeline(clip()), "c1", { pic: picture }, RES)).toBeNull();
  });
});

describe("autoParallaxTargets", () => {
  const scene = (id: string, shot: string, motion = "ken_burns") => ({ id, shot_type: shot, motion: { type: motion, params: {} } });
  const many = (): Project => {
    const clips = ["a", "b", "c", "d", "e", "f"].map((id, i) => clip({ id, start_us: i * 6 * S, params: { scene_ids: [id] } }));
    const p = project(clips[0]!);
    p.timeline.tracks[0]!.clips = clips;
    (p as unknown as { scenes: unknown[] }).scenes = [
      scene("a", "painting"),
      scene("b", "map", "static"),
      scene("c", "archive_photo"),
      scene("d", "archive_photo", "parallax"),
      scene("e", "painting"),
      scene("f", "graphic"),
    ];
    return p;
  };

  it("takes marked scenes and every third other picture, never maps or graphics", () => {
    expect(autoParallaxTargets(many()).map((c) => c.id)).toEqual(["a", "d"]);
  });

  it("skips short clips, locked tracks and clips already made", () => {
    const p = many();
    p.timeline.tracks[0]!.clips[3]!.out_us = 2 * S;
    p.timeline.tracks[0]!.clips[0]!.params = { scene_ids: ["a"], parallax: { source: "pic" } };
    expect(autoParallaxTargets(p).map((c) => c.id)).toEqual(["c"]);
    p.timeline.tracks[0]!.locked = true;
    expect(autoParallaxTargets(p)).toEqual([]);
  });
});
