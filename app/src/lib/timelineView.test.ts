import { describe, expect, it } from "vitest";
import type { Clip, Track, TrackKind } from "../engine/types";
import {
  laneOrder,
  anchoredScroll,
  clampZoom,
  contentWidth,
  LANE_H,
  laneAtY,
  RULER_H,
  rulerTicks,
  thumbnailTiles,
  tickStep,
  timeAtX,
  TrackIndex,
  xAtTime,
  type Viewport,
} from "./timelineView";

const clip = (id: string, start: number, length: number, extra: Partial<Clip> = {}): Clip =>
  ({ id, start_us: start, in_us: 0, out_us: length, speed: 1, ...extra }) as Clip;

const view = (extra: Partial<Viewport> = {}): Viewport => ({
  scrollLeft: 0,
  scrollTop: 0,
  width: 1000,
  height: 300,
  pxPerSecond: 10,
  ...extra,
});

describe("timeline geometry", () => {
  it("keeps ruler labels apart at any zoom", () => {
    expect(tickStep(100)).toBe(1);
    expect(tickStep(8)).toBe(10);
    expect(tickStep(1)).toBe(120);
    expect(rulerTicks(view({ scrollLeft: 95 }))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it("finds visible clips of a 700-clip track by binary search", () => {
    const clips = Array.from({ length: 700 }, (_, i) => clip(`c${i}`, i * 5_000_000, 6_000_000));
    const index = new TrackIndex(clips);
    expect(index.visible(100_000_000, 110_000_000).map((c) => c.id)).toEqual(["c19", "c20", "c21", "c22"]);
    expect(index.visible(4_000_000_000, 5_000_000_000)).toEqual([]);
    // During an overlap the later clip is the one under the mouse.
    expect(index.at(5_500_000)?.id).toBe("c1");
    expect(index.at(3_000_000)?.id).toBe("c0");
    expect(index.at(4_000_000_000)).toBeNull();
  });

  it("sorts clips given out of order and accounts for long clips", () => {
    const index = new TrackIndex([clip("late", 50_000_000, 1_000_000), clip("long", 0, 100_000_000)]);
    expect(index.clips.map((c) => c.id)).toEqual(["long", "late"]);
    expect(index.visible(80_000_000, 81_000_000).map((c) => c.id)).toEqual(["long"]);
  });

  it("maps pixels to time and lanes", () => {
    const v = view({ scrollLeft: 200, scrollTop: 10 });
    expect(timeAtX(v, 50)).toBe(25_000_000);
    expect(xAtTime(v, 25_000_000)).toBe(50);
    expect(laneAtY(v, 5, 7)).toBe(-1);
    expect(laneAtY(v, RULER_H, 7)).toBe(0);
    expect(laneAtY(v, RULER_H + LANE_H * 2, 7)).toBe(2);
    expect(laneAtY(v, RULER_H + LANE_H * 7, 7)).toBeNull();
  });

  it("keeps the anchor in place while zooming", () => {
    // 30 s sits at x=100 at 10 px/s; after zooming to 20 px/s it must stay at x=100.
    const next = anchoredScroll(200, 100, 10, 20);
    expect((next + 100) / 20).toBe(30);
    expect(anchoredScroll(0, 0, 10, 5)).toBe(0);
    expect(clampZoom(1e6)).toBe(400);
    expect(clampZoom(0)).toBe(0.2);
    expect(contentWidth(0, 1)).toBe(600);
    expect(contentWidth(3_600_000_000, 2)).toBe(7320);
  });

  it("lays out thumbnail tiles only inside the view", () => {
    const c = clip("v", 0, 20_000_000, { in_us: 1_000_000, speed: 2, out_us: 41_000_000 });
    const tiles = thumbnailTiles(c, view({ scrollLeft: 100, width: 100 }), 50);
    expect(tiles.map((t) => t.x)).toEqual([0, 50]);
    // Tile 2 starts 10 s into the clip: 20 s of source at speed 2, plus in_us.
    expect(tiles[0]!.sourceUs).toBe(21_000_000);
  });
});

describe("lane order", () => {
  const track = (id: string, kind: TrackKind): Track => ({ id, kind, name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips: [] });
  it("shows sound effects on top and subtitles right above the voice, keeping extra tracks together", () => {
    const tracks = [
      track("g", "graphics"),
      track("o", "overlay_video"),
      track("m", "main_video"),
      track("v", "voice"),
      track("mu", "music"),
      track("sfx", "sfx"),
      track("amb", "sfx"),
      track("sub", "subtitles"),
    ];
    expect(laneOrder(tracks).map((t) => t.id)).toEqual(["sfx", "amb", "g", "o", "m", "sub", "v", "mu"]);
  });
});
