import { describe, expect, it } from "vitest";
import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { applyCinemagraph, cinemagraphAsset, cinemagraphOf, cinemagraphParams, removeCinemagraph } from "./cinemagraph";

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

const result = { path: "media/cinemagraph_abc.mp4", width: 1920, height: 1080, duration_us: 6_000_001 };

describe("cinemagraph", () => {
  it("asks for the clip's length, size, kind, centre and area", () => {
    const params = cinemagraphParams(project(clip()), "/p", clip(), "water", "high", "bottom")!;
    expect(params).toMatchObject({ path: "media/pic.jpg", duration_us: 6 * S, width: 1920, fps: 30, kind: "water", strength: "high" });
    expect(params.center).toEqual([0.5, 0.4]);
    expect(params.area).toEqual([0, 0.45, 1, 1]);
    expect(cinemagraphParams(project(clip()), "/p", clip(), "clouds", "low")!.area).toBeNull();
  });

  it("swaps the picture for the video and back", () => {
    const video = cinemagraphAsset("v", picture, result);
    expect(video).toMatchObject({ kind: "video", path: result.path, origin });
    const made = applyCinemagraph(timeline(clip()), "c1", video, RES, "fire", "medium")!;
    const c = made.tracks[0]!.clips[0]!;
    expect(c.asset_id).toBe("v");
    expect(c.out_us - c.in_us).toBe(6 * S);
    expect(cinemagraphOf(c)).toMatchObject({ source: "pic", kind: "fire", strength: "medium" });
    expect(applyCinemagraph(made, "c1", video, RES, "fire", "medium")).toBeNull();
    const back = removeCinemagraph(made, "c1", { pic: picture, v: video }, RES)!.tracks[0]!.clips[0]!;
    expect(back.asset_id).toBe("pic");
    expect(back.motion).toEqual(motion);
    expect(cinemagraphOf(back)).toBeNull();
  });

  it("does not stack on a parallax clip", () => {
    const video = cinemagraphAsset("v", picture, result);
    expect(applyCinemagraph(timeline(clip({ params: { parallax: { source: "x" } } })), "c1", video, RES, "clouds", "low")).toBeNull();
  });
});
