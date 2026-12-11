import { describe, expect, it } from "vitest";
import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import {
  animateAsset,
  animateBlocker,
  animateMinutes,
  defaultAnimateCount,
  modelFrames,
  motionHits,
  pickScenesToAnimate,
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

  it("is only for pictures of at most twenty seconds; past ten it plays forward and back", () => {
    expect(animateBlocker(project(clip()), clip())).toBeNull();
    expect(animateParams(project(clip()), "/p", clip(), "x", "hd")!.boomerang).toBe(false);
    const long = clip({ out_us: 12 * S });
    expect(animateBlocker(project(long), long)).toBeNull();
    expect(animateParams(project(long), "/p", long, "x", "hd")!.boomerang).toBe(true);
    const tooLong = clip({ out_us: 21 * S });
    expect(animateBlocker(project(tooLong), tooLong)).toBe("tooLong");
    expect(animateParams(project(tooLong), "/p", tooLong, "x", "hd")).toBeNull();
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

  it("estimates the model's frames and minutes", () => {
    expect(modelFrames(5 * S, false)).toBe(121);
    expect(modelFrames(2 * S, false)).toBe(49);
    expect(modelFrames(4 * S, true)).toBe(49);
    expect(animateMinutes(5 * S, "hd", false)).toBe(35);
    expect(animateMinutes(5 * S, "draft", false)).toBe(12);
    expect(animateMinutes(2 * S, "draft", false)).toBe(5);
    expect(defaultAnimateCount(30 * 60 * S)).toBe(15);
    expect(defaultAnimateCount(5 * 60 * S)).toBe(3);
  });

  it("counts things that move in the prompt", () => {
    expect(motionHits("Waves crash on the shore under a stormy sky")).toBe(2);
    expect(motionHits("A portrait of Peter the Great")).toBe(0);
    expect(motionHits("smoke, smoke and more smoke")).toBe(1);
  });

  it("picks the opening, chapter starts and moving scenes, spread over the video", () => {
    const prompts = ["A map of Europe", "A quiet room", "Ships with sails on a stormy sea", "A letter", "A portrait", "Smoke over the city"];
    const chapters = ["c1", "c1", "c1", "c2", "c2", "c2"];
    const clips = prompts.map((_, i) => clip({ id: `k${i}`, start_us: i * 6 * S, in_us: 0, out_us: 6 * S, params: { scene_ids: [`s${i}`] } }));
    const p = {
      settings: { resolution: RES, fps: 30, sample_rate: 48000 },
      scenes: prompts.map((image_prompt, i) => ({ id: `s${i}`, chapter_id: chapters[i], image_prompt, text: `scene ${i}` })),
      assets: { pic: picture },
      timeline: { duration_us: 36 * S, markers: [], tracks: [{ id: "m", kind: "main_video", name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips }] },
    } as unknown as Project;
    const picks = pickScenesToAnimate(p, 3);
    expect(picks.map((x) => x.clip_id)).toEqual(["k0", "k2", "k3"]);
    expect(picks[0]!.reasons).toEqual(["opening"]);
    expect(picks[1]!.reasons).toEqual(["motion"]);
    expect(picks[2]!.reasons).toEqual(["chapter"]);
    expect(picks[1]!.prompt).toBe("Ships with sails on a stormy sea");
    expect(pickScenesToAnimate(p, 0)).toEqual([]);
    // Already animated clips are not offered again.
    clips[0]!.params = { ...clips[0]!.params, animate: { source: "pic" } };
    expect(pickScenesToAnimate(p, 2).map((x) => x.clip_id)).toEqual(["k2", "k3"]);
  });
});
