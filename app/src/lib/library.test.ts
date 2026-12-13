import { describe, expect, it } from "vitest";
import type { AudioAsset, Clip, MediaAsset, Project, Scene, Timeline, Track, TrackKind } from "../engine/types";
import { clipLength } from "./compositor";
import { isKenBurns } from "./kenBurns";
import {
  addTrimmed,
  accepts,
  addImported,
  chooseForScenes,
  clipScenes,
  insertAsset,
  libraryAssets,
  PICTURE_US,
  replaceable,
  replaceClipAsset,
  targetTrack,
  usage,
} from "./library";

const S = 1_000_000;
const RES: [number, number] = [1920, 1080];

function clip(id: string, assetId: string, start: number, length: number, extra: Partial<Clip> = {}): Clip {
  return {
    id,
    asset_id: assetId,
    template_id: null,
    start_us: start,
    in_us: 0,
    out_us: length,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {},
    ...extra,
  };
}

const track = (id: string, kind: TrackKind, clips: Clip[], extra: Partial<Track> = {}): Track => ({
  id,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const picture = (id: string, w = 1600, h = 1200, extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id,
  kind: "image",
  path: `media/${id}.jpg`,
  proxy_path: null,
  width: w,
  height: h,
  duration_us: null,
  origin: { type: "archive", provider: "wikimedia", url: "u", author: "A. Painter", license: "PD", attribution: null, prompt: null, seed: null, model: null },
  ...extra,
});
const video = (id: string, seconds: number): MediaAsset => ({ ...picture(id, 1920, 1080), kind: "video", path: `media/${id}.mp4`, duration_us: seconds * S });
const sound = (id: string, seconds: number, type: "generated" | "user" = "user"): AudioAsset => ({
  id,
  kind: "audio",
  path: `media/${id}.mp3`,
  proxy_path: null,
  width: null,
  height: null,
  duration_us: seconds * S,
  origin: { type, provider: null, url: null, author: null, license: null, attribution: null, prompt: null, seed: null, model: null },
});

function timeline(...tracks: Track[]): Timeline {
  return { duration_us: 0, tracks, markers: [] };
}

function project(tl: Timeline, assets: (MediaAsset | AudioAsset)[], scenes: Partial<Scene>[] = []): Project {
  return {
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
    scenes: scenes as Record<string, unknown>[],
    assets: Object.fromEntries(assets.map((a) => [a.id, a])),
    timeline: tl,
    variants: {},
    publish: {},
  };
}

let n = 0;
const newId = (prefix: string) => `${prefix}_${++n}`;

describe("library list", () => {
  const p = project(
    timeline(track("m", "main_video", [clip("c1", "a", 0, S), clip("c2", "a", S, S)])),
    [picture("a"), video("b", 4), sound("voice1", 2, "generated"), sound("rain", 30)],
  );

  it("leaves voice-over fragments out and filters by kind and text", () => {
    expect(libraryAssets(p).map((a) => a.id)).toEqual(["a", "b", "rain"]);
    expect(libraryAssets(p, "video").map((a) => a.id)).toEqual(["b"]);
    expect(libraryAssets(p, "all", "painter").map((a) => a.id)).toEqual(["a", "b"]);
    expect(libraryAssets(p, "all", "RAIN").map((a) => a.id)).toEqual(["rain"]);
  });

  it("counts clips per asset", () => {
    expect(usage(p).get("a")).toBe(2);
    expect(usage(p).get("b")).toBeUndefined();
  });
});

describe("addImported", () => {
  it("adds user assets, reuses known paths and reports failures", () => {
    const base = project(timeline(), [picture("a")]);
    let i = 0;
    const out = addImported(
      base,
      [
        { name: "map.png", path: "media/own_map.png", kind: "image", width: 800, height: 600, duration_us: null },
        { name: "again.jpg", path: "media/a.jpg", kind: "image", width: 1, height: 1 },
        { name: "rain.mp3", path: "media/own_rain.mp3", kind: "audio", width: null, height: null, duration_us: 5 * S },
        { name: "bad.png", error: "not a readable picture" },
      ],
      () => `new${++i}`,
    );
    expect(out.assetIds).toEqual(["new1", "a", "new2"]);
    expect(out.failed).toEqual([{ name: "bad.png", error: "not a readable picture" }]);
    expect(out.project.assets.new1).toMatchObject({ kind: "image", width: 800, height: 600, duration_us: null, origin: { type: "user", license: null } });
    expect(out.project.assets.new2).toMatchObject({ kind: "audio", duration_us: 5 * S, width: null });
    expect(base.assets.new1).toBeUndefined();
  });
});

describe("placing on the timeline", () => {
  const tl = timeline(
    track("m", "main_video", [clip("c1", "a", 0, 4 * S), clip("c2", "a", 10 * S, 4 * S)]),
    track("o", "overlay_video", []),
    track("mu", "music", []),
    track("l", "sfx", [], { locked: true }),
  );

  it("accepts pictures on the main track and sounds on audio tracks", () => {
    expect(accepts("main_video", "image")).toBe(true);
    expect(accepts("overlay_video", "video")).toBe(false);
    expect(accepts("music", "audio")).toBe(true);
    expect(accepts("main_video", "audio")).toBe(false);
    expect(targetTrack(tl, "image", "mu")!.id).toBe("m");
    expect(targetTrack(tl, "audio", "l")!.id).toBe("mu");
  });

  it("puts a picture into free space with Ken Burns motion", () => {
    const out = insertAsset(tl, "m", picture("p"), 5 * S, newId, RES)!;
    const added = out.timeline.tracks[0]!.clips.find((c) => c.id === out.clipId)!;
    expect(added).toMatchObject({ start_us: 5 * S, in_us: 0, out_us: PICTURE_US, asset_id: "p" });
    expect(isKenBurns(added.motion)).toBe(true);
    expect(out.timeline.tracks[0]!.clips.map((c) => c.id)).toEqual(["c1", out.clipId, "c2"]);
  });

  it("starts after a clip it lands in and stops at the next one", () => {
    const out = insertAsset(tl, "m", video("v", 20), 2 * S, newId, RES)!;
    const added = out.timeline.tracks[0]!.clips.find((c) => c.id === out.clipId)!;
    expect(added).toMatchObject({ start_us: 4 * S, out_us: 6 * S, motion: null, audio: null });
  });

  it("keeps a sound's own length and refuses when there is no room", () => {
    const out = insertAsset(tl, "mu", sound("rain", 30), S, newId, RES)!;
    const added = out.timeline.tracks[2]!.clips[0]!;
    expect(clipLength(added)).toBe(30 * S);
    expect(added.audio).toMatchObject({ volume_db: 0 });
    expect(out.timeline.duration_us).toBe(31 * S);
    const full = timeline(track("m", "main_video", [clip("c1", "a", 0, 4 * S), clip("c2", "a", 4 * S + 50_000, 4 * S)]));
    expect(insertAsset(full, "m", picture("p"), 2 * S, newId, RES)).toBeNull();
    expect(insertAsset(tl, "l", sound("x", 1), 0, newId, RES)).toBeNull();
  });
});

describe("replacing a clip's picture", () => {
  const motion = { type: "ken_burns", pattern: "pan_left", from: { zoom: 1.1, cx: 0.4, cy: 0.5 }, to: { zoom: 1.1, cx: 0.6, cy: 0.5 }, easing: "linear" };
  const base = timeline(
    track("m", "main_video", [
      clip("c1", "old", 0, 6 * S, {
        motion,
        fade_in_us: S,
        filters: [{ type: "eq", params: { contrast: 1.2 } }],
        transform: { scale: 1.3, x: 0.1, y: 0, rotation: 5, crop: [0.1, 0, 0, 0] },
        params: { scene_ids: ["s1", "s2"] },
      }),
      clip("c2", "old", 6 * S, 4 * S, { transition_in: { type: "fade", duration_us: S }, start_us: 5 * S }),
    ]),
  );

  it("keeps place, length, filters and fades; starts framing and motion over", () => {
    const out = replaceClipAsset(base, "c1", picture("new", 1200, 1600), RES)!;
    const c = out.tracks[0]!.clips[0]!;
    expect(c).toMatchObject({ asset_id: "new", start_us: 0, in_us: 0, out_us: 6 * S, fade_in_us: S, params: { scene_ids: ["s1", "s2"] } });
    expect(c.filters).toEqual([{ type: "eq", params: { contrast: 1.2 } }]);
    expect(c.transform).toEqual({ scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] });
    expect(isKenBurns(c.motion)).toBe(true);
    expect(out.tracks[0]!.clips[1]!.transition_in).not.toBeNull();
  });

  it("uses a video from its start and shortens the clip to it", () => {
    const out = replaceClipAsset(base, "c1", video("v", 3), RES)!;
    const c = out.tracks[0]!.clips[0]!;
    expect(c).toMatchObject({ asset_id: "v", in_us: 0, out_us: 3 * S, motion: null });
    // The next clip no longer meets it: its transition goes.
    expect(out.tracks[0]!.clips[1]!.transition_in).toBeNull();
  });

  it("refuses locked tracks and the same asset", () => {
    expect(replaceClipAsset(base, "c1", picture("old"), RES)).toBeNull();
    const locked = timeline({ ...base.tracks[0]!, locked: true });
    expect(replaceClipAsset(locked, "c1", picture("new"), RES)).toBeNull();
  });

  it("finds replaceable clips and their scenes, and moves the scenes' choice", () => {
    const scenes = [
      { id: "s1", chosen: "old", chosen_candidate: "cand1", candidates: [] },
      { id: "s2", chosen: "other", chosen_candidate: "cand2", candidates: [] },
    ] as unknown as Scene[];
    const p = project(
      timeline(base.tracks[0]!, track("v", "voice", [clip("vo", "voice1", 0, S)])),
      [picture("old"), picture("new"), sound("voice1", 1, "generated")],
      scenes,
    );
    expect(replaceable(p, "c1")?.track.id).toBe("m");
    expect(replaceable(p, "vo")).toBeNull();
    const c1 = p.timeline.tracks[0]!.clips[0]!;
    expect(clipScenes(p, c1).map((s) => s.id)).toEqual(["s1", "s2"]);
    const next = chooseForScenes(p, c1, "new", null);
    expect(next.scenes).toMatchObject([
      { id: "s1", chosen: "new", chosen_candidate: null },
      { id: "s2", chosen: "other", chosen_candidate: "cand2" },
    ]);
  });
});

describe("addTrimmed", () => {
  it("adds the fragment with the source's origin and reuses a cut made before", () => {
    const base = project(timeline(), [video("film", 3600)]);
    const item = { path: "media/film_cut_1000-5000.mp4", width: 1920, height: 1080, duration_us: 4 * S };
    const out = addTrimmed(base, "film", item, () => "cut1");
    const asset = out.project.assets.cut1 as MediaAsset;
    expect(out.assetId).toBe("cut1");
    expect(asset).toMatchObject({ kind: "video", path: item.path, duration_us: 4 * S });
    expect(asset.origin.license).toBe("PD");
    expect(addTrimmed(out.project, "film", item, () => "cut2").assetId).toBe("cut1");
    expect(() => addTrimmed(project(timeline(), [picture("a")]), "a", item)).toThrow();
  });
});
