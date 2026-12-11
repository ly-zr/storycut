import { describe, expect, it } from "vitest";
import type { Clip, MediaAsset, Project, Timeline } from "../engine/types";
import { applyColorize, applyUpscale, clipZoom, colorizeParams, removeRestore, restoreOf, restoredAsset, upscaledAsset, upscaleParams, wantedFactor, type ColorizeResult, type UpscaleResult } from "./restore";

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

const picture: MediaAsset = { id: "pic", kind: "image", path: "media/pic.jpg", proxy_path: "proxies/pic.jpg", width: 640, height: 480, duration_us: null, origin };

const motion = {
  type: "ken_burns",
  pattern: "zoom_in",
  from: { zoom: 1, cx: 0.5, cy: 0.5 },
  to: { zoom: 1.2, cx: 0.5, cy: 0.4 },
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
    filters: [{ type: "eq", params: { contrast: 1.1 } }],
    transition_in: null,
    audio: null,
    params: { scene_ids: ["s1"] },
    ...extra,
  } as Clip;
}

const timeline = (c: Clip, locked = false): Timeline => ({
  duration_us: 0,
  markers: [],
  tracks: [{ id: "m", kind: "main_video", name: "", muted: false, locked, hidden: false, volume_db: 0, clips: [c] }],
});

const project = (c: Clip): Project =>
  ({
    settings: { resolution: RES, fps: 30, sample_rate: 48000 },
    assets: { pic: picture },
    timeline: timeline(c),
  }) as unknown as Project;

const result: UpscaleResult = { needed: true, from: [640, 480], factor: 3.6, path: "media/upscaled_x.jpg", width: 2304, height: 1728, model: "Real-ESRGAN" };

describe("restore", () => {
  it("asks for the frame covered at the clip's deepest zoom", () => {
    expect(clipZoom(clip())).toBeCloseTo(1.2);
    expect(clipZoom(clip({ transform: { scale: 1.5, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] } }))).toBeCloseTo(1.8);
    expect(clipZoom(clip({ motion: null }))).toBe(1);
    expect(wantedFactor(picture, RES, 1.2)).toBeCloseTo(3.6);
    expect(upscaleParams(project(clip()), "D:/p", clip())).toEqual({ directory: "D:/p", path: "media/pic.jpg", width: 1920, height: 1080, zoom: 1.2 });
  });

  it("makes an image asset that keeps the picture's origin", () => {
    const larger = upscaledAsset("big", picture, result)!;
    expect(larger).toMatchObject({ id: "big", kind: "image", path: "media/upscaled_x.jpg", width: 2304, height: 1728, proxy_path: null });
    expect(larger.origin).toEqual(origin);
    expect(upscaledAsset("big", picture, { ...result, needed: false })).toBeNull();
  });

  it("swaps the picture and keeps everything else, then goes back", () => {
    const larger = upscaledAsset("big", picture, result)!;
    const before = clip();
    const next = applyUpscale(timeline(before), "c1", "pic", larger, [640, 480])!;
    const after = next.tracks[0]!.clips[0]!;
    expect(after.asset_id).toBe("big");
    expect(restoreOf(after)).toEqual({ source: "pic", from: [640, 480], upscaled: true });
    expect({ ...after, asset_id: before.asset_id, params: before.params }).toEqual(before);
    expect(after.params.scene_ids).toEqual(["s1"]);

    const back = removeRestore(next, "c1", { pic: picture, big: larger })!;
    expect(back.tracks[0]!.clips[0]).toEqual(before);
  });

  it("refuses a clip that changed or is locked", () => {
    const larger = upscaledAsset("big", picture, result)!;
    expect(applyUpscale(timeline(clip({ asset_id: "other" })), "c1", "pic", larger, [640, 480])).toBeNull();
    expect(applyUpscale(timeline(clip(), true), "c1", "pic", larger, [640, 480])).toBeNull();
    expect(removeRestore(timeline(clip()), "c1", { pic: picture })).toBeNull();
  });

  it("keeps the very first picture when restored twice", () => {
    const larger = upscaledAsset("big", picture, result)!;
    const once = applyUpscale(timeline(clip()), "c1", "pic", larger, [640, 480])!;
    const bigger: MediaAsset = { ...larger, id: "bigger" };
    const twice = applyUpscale(once, "c1", "big", bigger, [2304, 1728])!;
    expect(restoreOf(twice.tracks[0]!.clips[0]!)).toEqual({ source: "pic", from: [640, 480], upscaled: true });
  });

  it("colors the picture, then upscales it, and goes back to the very first one", () => {
    expect(colorizeParams(project(clip()), "D:/p", clip())).toEqual({ directory: "D:/p", path: "media/pic.jpg" });
    const colored: ColorizeResult = { needed: true, from: [640, 480], spread: 0.4, path: "media/colorized_x.jpg", width: 640, height: 480, model: "DDColor" };
    const color = restoredAsset("color", picture, colored)!;
    expect(color).toMatchObject({ path: "media/colorized_x.jpg", width: 640, height: 480, origin });
    expect(restoredAsset("color", picture, { ...colored, needed: false, path: undefined })).toBeNull();

    const before = clip();
    const once = applyColorize(timeline(before), "c1", "pic", color, [640, 480])!;
    expect(restoreOf(once.tracks[0]!.clips[0]!)).toEqual({ source: "pic", from: [640, 480], colorized: true });
    const larger: MediaAsset = { ...upscaledAsset("big", color, result)!, origin };
    const twice = applyUpscale(once, "c1", "color", larger, [640, 480])!;
    expect(twice.tracks[0]!.clips[0]!.asset_id).toBe("big");
    expect(restoreOf(twice.tracks[0]!.clips[0]!)).toEqual({ source: "pic", from: [640, 480], colorized: true, upscaled: true });

    const back = removeRestore(twice, "c1", { pic: picture, color, big: larger })!;
    expect(back.tracks[0]!.clips[0]).toEqual(before);
  });

  it("reads marks made before colorization as upscaled", () => {
    const old = clip({ asset_id: "big", params: { scene_ids: ["s1"], restore: { source: "pic", from: [640, 480] } } });
    expect(restoreOf(old)).toEqual({ source: "pic", from: [640, 480], upscaled: true });
    const color: MediaAsset = { ...picture, id: "color", path: "media/colorized_y.jpg" };
    const next = applyColorize(timeline(old), "c1", "big", color, [2304, 1728])!;
    expect(restoreOf(next.tracks[0]!.clips[0]!)).toEqual({ source: "pic", from: [640, 480], upscaled: true, colorized: true });
  });
});
