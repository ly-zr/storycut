import { describe, expect, it } from "vitest";
import type { Clip, Project, Track, TrackKind } from "../engine/types";
import { newProject } from "../web/project";
import { narrationStartUs } from "./assembly";
import { clipEnd } from "./compositor";
import { fitBox, isBlurFit } from "./fit";
import {
  addShorts,
  closeShort,
  cutTimeline,
  deleteShort,
  isShortOpen,
  openShortById,
  pickRanges,
  pickRequest,
  picksOf,
  recutShort,
  shortFileName,
  shortPageText,
  shortsOf,
  trimClip,
} from "./shortCuts";
import { styleOf, subtitleTrack } from "./subtitles";

const S = 1_000_000;

function clip(id: string, start: number, length: number, extra: Partial<Clip> = {}): Clip {
  return {
    id,
    asset_id: id,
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

const track = (kind: TrackKind, clips: Clip[]): Track => ({ id: kind, kind, name: kind, muted: false, locked: false, hidden: false, volume_db: 0, clips });

/** A long video of 20 scenes of 6 s; pictures 1–19 wide, picture 20 tall. */
function film(): Project {
  const base = newProject("Film", "en");
  const lead = narrationStartUs(base);
  const scenes = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, text: `Scene ${i + 1}.`, start_us: i * 6 * S, end_us: (i + 1) * 6 * S }));
  const pictures = scenes.map((s, i) =>
    clip(`p${i}`, lead + s.start_us, 6 * S, {
      motion: { type: "ken_burns", pattern: "zoom_in", from: { zoom: 1, cx: 0.5, cy: 0.5 }, to: { zoom: 1.2, cx: 0.5, cy: 0.5 }, easing: "linear" },
      transition_in: i ? { type: "xfade:fade", duration_us: 500_000 } : null,
    }),
  );
  const assets = Object.fromEntries(pictures.map((p, i) => [p.id, { id: p.id, kind: "image", path: `media/${p.id}.jpg`, width: i === 19 ? 900 : 1920, height: i === 19 ? 1600 : 1080 }]));
  const total = lead + 120 * S + 2 * S;
  return {
    ...base,
    assets: { ...base.assets, ...assets },
    scenes: scenes as unknown as Record<string, unknown>[],
    timeline: {
      duration_us: total,
      markers: [{ id: "m", at_us: lead, label: "One", kind: "chapter" }],
      tracks: [
        track("graphics", []),
        track("overlay_video", []),
        track("main_video", pictures),
        track("voice", [clip("v", lead, 120 * S, { audio: { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: false } })]),
        track("music", [clip("m", 0, total, { audio: { volume_db: -18, fade_in_us: 0, fade_out_us: 0, ducking: true } })]),
        track("sfx", []),
        { ...track("subtitles", []), params: { style: { preset: "classic" } } },
      ],
    },
  };
}

let ids = 0;
const nextId = () => `short${++ids}`;

describe("shorts cut from a long video (ADR 0088)", () => {
  it("trims a clip to a part of the timeline and keeps its Ken Burns frames", () => {
    const c = clip("a", 10 * S, 10 * S, {
      motion: { type: "ken_burns", pattern: "zoom_in", from: { zoom: 1, cx: 0.5, cy: 0.5 }, to: { zoom: 2, cx: 0.5, cy: 0.5 }, easing: "linear" },
      transition_in: { type: "xfade:fade", duration_us: S },
    });
    const t = trimClip(c, 15 * S, 30 * S)!;
    expect(t.start_us).toBe(0);
    expect(t.in_us).toBe(5 * S);
    expect(t.out_us).toBe(10 * S);
    expect(t.transition_in).toBeNull();
    expect((t.motion as { from: { zoom: number } }).from.zoom).toBeCloseTo(1.5);
    expect(trimClip(c, 0, 12 * S)!.out_us).toBe(2 * S);
    expect(trimClip(c, 20 * S, 30 * S)).toBeNull();
  });

  it("cuts a 9:16 edit: wide pictures on a blurred background, soft music, Shorts captions", () => {
    const p = film();
    const lead = narrationStartUs(p);
    const cut = cutTimeline(p, p.timeline, lead + 102 * S, lead + 120 * S);
    expect(cut.duration_us).toBe(18 * S);
    expect(cut.markers).toEqual([]);
    const main = cut.tracks.find((t) => t.kind === "main_video")!.clips;
    expect(main.map((c) => c.id)).toEqual(["p17", "p18", "p19"]);
    expect(main[0]!.start_us).toBe(0);
    expect(main[0]!.transition_in).toBeNull();
    expect(main.map(isBlurFit)).toEqual([true, true, false]); // the tall picture fills the frame
    const music = cut.tracks.find((t) => t.kind === "music")!.clips[0]!;
    expect(music.start_us).toBe(0);
    expect(clipEnd(music)).toBe(18 * S);
    expect(music.audio!.fade_in_us).toBeGreaterThan(0);
    expect(music.audio!.fade_out_us).toBeGreaterThan(0);
    expect(styleOf(subtitleTrack(cut)).preset).toBe("shorts");
  });

  it("takes the AI's picks as whole scenes, within the length, without repeats", () => {
    const p = film();
    const lead = narrationStartUs(p);
    const picks = picksOf({
      shorts: [
        { first: 2, last: 6, title: "A", description: "d", hashtags: ["history"] },
        { first: 3, last: 7, title: "same part", hashtags: [] },
        { first: 10, last: 19, title: "too long" },
        { first: 0, last: 0, title: "too short" },
        { first: "x", last: 2 },
      ],
    });
    expect(picks).toHaveLength(4);
    const ranges = pickRanges(p, picks, 30);
    expect(ranges.map((r) => r.title)).toEqual(["A", "too long"]);
    expect(ranges[0]!.start_us).toBe(lead + 12 * S - 150_000);
    expect(ranges[0]!.end_us).toBe(lead + 42 * S + 400_000);
    // 30 s × 1.25: scenes are dropped from the end until the moment fits.
    expect(ranges[1]!.last).toBe(15);
  });

  it("asks the AI with the scenes on the long video's timeline", () => {
    const p = film();
    const request = pickRequest(p, 3, 60)!;
    const scenes = request.scenes as { start_us: number; text: string }[];
    expect(scenes).toHaveLength(20);
    expect(scenes[1]!.start_us).toBe(narrationStartUs(p) + 6 * S);
    expect(request.count).toBe(3);
  });

  it("opens a Short in place of the long video and puts everything back", () => {
    const p = addShorts(film(), [{ first: 2, last: 6, title: "A", description: "d", hashtags: ["history", "#war"] }], 60, nextId);
    const item = shortsOf(p).items[0]!;
    expect(item.timeline.duration_us).toBe(item.end_us - item.start_us);
    expect(shortPageText(item)).toBe("A\n\nd\n\n#history #war");

    const opened = openShortById({ ...p, publish: { render: { preset: "youtube_1080p" } } }, item.id);
    expect(isShortOpen(opened)).toBe(true);
    expect(opened.settings.resolution).toEqual([1080, 1920]);
    expect(opened.timeline).toBe(item.timeline);
    expect(opened.publish).toEqual({});
    expect(pickRequest(opened, 3, 60)).toBeNull();
    expect(shortFileName(opened)).toBe("Film - Short 1 - A");

    const edited = { ...opened, timeline: { ...opened.timeline, duration_us: 1 }, publish: { render: { preset: "draft_720p" } } };
    const back = closeShort(edited);
    expect(isShortOpen(back)).toBe(false);
    expect(back.settings.resolution).toEqual([1920, 1080]);
    expect(back.timeline).toBe(p.timeline);
    expect(back.publish).toEqual({ render: { preset: "youtube_1080p" } });
    expect(shortsOf(back).items[0]!.timeline.duration_us).toBe(1);
    expect(shortsOf(back).items[0]!.publish).toEqual({ render: { preset: "draft_720p" } });

    // Cutting again restores the edit from the long video, the Short stays open.
    const again = recutShort(edited, item.id);
    expect(isShortOpen(again)).toBe(true);
    expect(again.timeline.duration_us).toBe(item.end_us - item.start_us);

    const gone = deleteShort(opened, item.id);
    expect(isShortOpen(gone)).toBe(false);
    expect(shortsOf(gone).items).toEqual([]);
    expect(gone.settings.resolution).toEqual([1920, 1080]);
  });

  it("puts the picture across the width of the tall frame", () => {
    expect(fitBox(1080, 1920)).toEqual({ x: 0, y: (1920 - 607.5) / 2, w: 1080, h: 607.5 });
    expect(fitBox(1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });
});
