import { describe, expect, it } from "vitest";
import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import {
  animateAsset,
  animateBlocker,
  animateOf,
  animateParams,
  applyAnimate,
  defaultMotionPrompt,
  removeAnimate,
} from "./animate";

const S = 1_000_000;
const RES: [number, number] = [1920, 1080];

const origin = {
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

const picture: MediaAsset = { id: "pic", kind: "image", path: "media/pic.jpg", proxy_path: null, width: 3000, height: 2000, duration_us: null, origin };

const motion = {
  type: "ken_burns",
  pattern: "zoom_in",
  from: { zoom: 1, cx: 0.6, cy: 0.5 },
  to: { zoom: 1.2, cx: 0.4, cy: 0.3 },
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
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion,
    opacity: 1,
    fade_in_us: S / 2,
    fade_out_us: S / 4,
    filters: [],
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

const project = (c: Clip, imagePrompt = "Steam train crossing a bridge, 1890"): Project =>
  ({
    settings: { resolution: RES, fps: 30, sample_rate: 48000 },
    scenes: [{ id: "s1", image_prompt: imagePrompt }],
    assets: { pic: picture },
    timeline: timeline(c),
  }) as unknown as Project;

const result = { path: "media/animate_abc.mp4", width: 1920, height: 1080, duration_us: 6_000_001, model: "wan22-5b-gguf", seed: 42, prompt: "smoke, subtle natural motion" };

describe("image-to-video", () => {
  it("asks for the clip's length, size, centre and prompt", () => {
    const params = animateParams(project(clip()), "/p", clip(), "  smoke rises ", "draft", 7)!;
    expect(params).toMatchObject({ directory: "/p", path: "media/pic.jpg", duration_us: 6 * S, width: 1920, height: 1080, fps: 30, prompt: "smoke rises", seed: 7, size: "draft" });
    expect(params.center).toEqual([0.5, 0.4]);
  });

  it("takes the scene's prompt, then the picture's own", () => {
    expect(defaultMotionPrompt(project(clip()), clip())).toBe("Steam train crossing a bridge, 1890");
    const p = project(clip(), " ");
    p.assets.pic = { ...picture, origin: { ...origin, prompt: "A harbour" } };
    expect(defaultMotionPrompt(p, clip())).toBe("A harbour");
  });

  it("is only for pictures of at most ten seconds", () => {
    expect(animateBlocker(project(clip()), clip())).toBeNull();
    const long = clip({ out_us: 11 * S });
    expect(animateBlocker(project(long), long)).toBe("tooLong");
    expect(animateParams(project(long), "/p", long, "x", "hd")).toBeNull();
    const p = project(clip());
    p.assets.pic = { ...picture, kind: "video", duration_us: 9 * S };
    expect(animateBlocker(p, clip())).toBe("notPicture");
    const parallax = clip({ params: { parallax: { source: "x" } } });
    expect(animateBlocker(project(parallax), parallax)).toBe("notPicture");
  });

  it("swaps the picture for the video and back", () => {
    const video = animateAsset("v1", picture, result);
    expect(video.origin).toEqual(origin);
    const on = applyAnimate(timeline(clip()), "c1", video, RES, result, "hd")!;
    const c = on.tracks[0]!.clips[0]!;
    expect(c).toMatchObject({ asset_id: "v1", out_us: 6 * S, motion: null, fade_in_us: S / 2, fade_out_us: S / 4 });
    expect(animateOf(c)).toEqual({ source: "pic", motion, prompt: result.prompt, seed: 42, model: "wan22-5b-gguf", size: "hd" });
    expect(applyAnimate(on, "c1", video, RES, result, "hd")).toBeNull();

    const off = removeAnimate(on, "c1", { pic: picture, v1: video }, RES)!;
    const back = off.tracks[0]!.clips[0]!;
    expect(back).toMatchObject({ asset_id: "pic", out_us: 6 * S, motion });
    expect(animateOf(back)).toBeNull();
    expect(back.params.scene_ids).toEqual(["s1"]);
    expect(removeAnimate(on, "c1", { v1: video }, RES)).toBeNull();
  });
});
