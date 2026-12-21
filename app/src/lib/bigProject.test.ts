// Budgets of the work done on every change of a 60-minute project (docs/timeline.md,
// "Performance for a 60-minute project"). The limits are loose, several times what a laptop
// needs, so that only a regression to whole-project work per change fails them.

import { describe, expect, it } from "vitest";
import { assemble, assemblyDiffers } from "./assembly";
import { mixItems } from "./audioMix";
import { bigProject } from "./bigProject";
import { move } from "./edit";
import { libraryAssets, usage } from "./library";
import { projectLicenses } from "./licenses";
import { paceIssues } from "./paceMap";
import { toSrt } from "./subtitles";
import { TrackIndex } from "./timelineView";

const project = bigProject();

/** Average milliseconds of `fn` over a few runs, after a warm-up run. */
function ms(fn: () => unknown, runs = 3): number {
  fn();
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) fn();
  return (performance.now() - t0) / runs;
}

describe("a 60-minute project", () => {
  it("is the size the spec plans for", () => {
    const minutes = project.timeline.duration_us / 60e6;
    expect(minutes).toBeGreaterThan(55);
    expect(minutes).toBeLessThan(70);
    expect(project.scenes.length).toBeGreaterThanOrEqual(500);
    const clips = project.timeline.tracks.reduce((n, t) => n + t.clips.length, 0);
    expect(clips).toBeGreaterThan(2000);
  });

  it("recomputes what the editor shows on every change quickly", () => {
    expect(ms(() => paceIssues(project))).toBeLessThan(100);
    expect(ms(() => projectLicenses(project))).toBeLessThan(100);
    expect(ms(() => usage(project))).toBeLessThan(20);
    expect(ms(() => libraryAssets(project))).toBeLessThan(20);
    expect(ms(() => mixItems(project))).toBeLessThan(50);
    expect(ms(() => project.timeline.tracks.map((t) => new TrackIndex(t.clips)))).toBeLessThan(20);
  });

  it("edits one clip without copying the others", () => {
    const graphics = project.timeline.tracks.find((t) => t.kind === "graphics")!;
    const id = graphics.clips[40]!.id;
    expect(ms(() => move(project.timeline, new Set([id]), 100_000), 10)).toBeLessThan(20);
    const moved = move(project.timeline, new Set([id]), 100_000)!;
    // Clips the edit does not touch are shared with the timeline before it (undo history).
    const voice = project.timeline.tracks.find((t) => t.kind === "voice")!;
    expect(moved.tracks.find((t) => t.id === voice.id)!.clips[100]).toBe(voice.clips[100]);
    expect(moved.tracks.find((t) => t.id === graphics.id)!.clips[10]).toBe(graphics.clips[10]);
  });

  it("assembles and writes subtitles within a fraction of a second", () => {
    const assembly = assemble(project);
    expect(ms(() => assemble(project))).toBeLessThan(300);
    expect(ms(() => assemblyDiffers(project, assembly))).toBeLessThan(300);
    expect(ms(() => JSON.parse(JSON.stringify(project)), 1)).toBeLessThan(1000);
  });

  it("keeps the SRT of an unchanged subtitles track", () => {
    const first = toSrt(project.timeline);
    expect(first.split("\n\n").length).toBeGreaterThan(500);
    expect(ms(() => toSrt(project.timeline), 10)).toBeLessThan(1);
    expect(toSrt(project.timeline)).toBe(first);
  });
});
