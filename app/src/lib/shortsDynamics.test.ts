import { describe, expect, it } from "vitest";
import type { Clip, Paragraph, Project, Timeline } from "../engine/types";
import { assemble, LOOP_HOLD_US, LOOP_JOINT_US, narrationStartUs, SHORT_LEAD_IN_US, SHORT_TAIL_US } from "./assembly";
import { beatGrid, MAX_SHIFT_US, snapToBeats, timelineBeats } from "./beats";
import { clipEnd } from "./compositor";
import { livelyZoomAmount, zoomAmount } from "./kenBurns";
import { ruleOf } from "./spots";
import { buildScenes, narrationLayout } from "./storyboard";
import { subtitleClips } from "./subtitles";
import { fromClipType, pickTransitions, SHORT_POOLS } from "./transitions";
import { segmentWindow, TIGHT_JOIN_US, TIGHT_PAD_IN_US, TIGHT_PAD_OUT_US } from "./voice";

const KEY = "edge|ru-RU-DmitryNeural|1|paragraph";
const WORD_US = 400_000;
/** Silence the voice leaves before and after the words of each fragment. */
const AIR_US = 300_000;

function voiced(id: string, text: string): Paragraph {
  const words = text.split(" ");
  const half = Math.ceil(words.length / 2);
  const parts = [words.slice(0, half), words.slice(half)].filter((p) => p.length);
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: KEY,
      segments: parts.map((part, i) => ({
        id: `${id}s${i}`,
        text: part.join(" "),
        asset_id: `voice-${id}-${i}`,
        duration_us: AIR_US * 2 + part.length * WORD_US,
        pause_after_us: 0,
        words: part.map((w, j) => ({ text: w, start_us: AIR_US + j * WORD_US, end_us: AIR_US + (j + 1) * WORD_US })),
      })),
    },
  };
}

const sentence = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";

function makeProject(resolution: [number, number]): Project {
  const base = {
    id: "p1",
    title: "Short",
    language: "ru",
    settings: { resolution, fps: 30, sample_rate: 48000 },
    voices: {},
    assets: {} as Record<string, unknown>,
    brief: { narration: { pace: "medium", format: resolution[1] > resolution[0] ? "short" : "long", shot_length: "flash" } },
    script: {
      chapters: [{ id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", `${sentence(8, "a")} ${sentence(8, "b")}`), voiced("p2", sentence(10, "c"))] }],
    },
    scenes: [],
    timeline: {
      duration_us: 0,
      markers: [],
      tracks: ["graphics", "overlay_video", "main_video", "voice", "music", "sfx", "subtitles"].map((kind) => ({
        id: `track_${kind}`,
        kind,
        name: "",
        muted: false,
        locked: false,
        hidden: false,
        volume_db: 0,
        clips: [],
      })),
    },
  } as unknown as Project;
  const scenes = buildScenes(base).map((s, i) => ({ ...s, id: `s${i}` }));
  const assets: Record<string, unknown> = {};
  scenes.forEach((_, i) => {
    assets[`img${i}`] = { id: `img${i}`, kind: "image", path: `media/${i}.jpg`, width: 1080, height: 1920, duration_us: null, origin: { type: "archive" } };
  });
  return { ...base, assets, scenes: scenes.map((s, i) => ({ ...s, chosen: `img${i}` })) as unknown as Record<string, unknown>[] };
}

const clipsOf = (timeline: Timeline, kind: string): Clip[] =>
  [...timeline.tracks.find((t) => t.kind === kind)!.clips].sort((a, b) => a.start_us - b.start_us);

describe("shorts: tight voice (ADR 0089)", () => {
  it("cuts a fragment to its words and keeps the author's pause", () => {
    const segment = voiced("p", "one two three").audio!.segments[0]!;
    const w = segmentWindow(segment, true);
    expect(w.in_us).toBe(AIR_US - TIGHT_PAD_IN_US);
    expect(w.out_us).toBe(AIR_US + 2 * WORD_US + TIGHT_PAD_OUT_US);
    expect(w.gap_us).toBe(TIGHT_JOIN_US);
    expect(segmentWindow({ ...segment, pause_after_us: 500_000 }, true).gap_us).toBe(500_000 + TIGHT_JOIN_US);
    expect(segmentWindow(segment, false)).toEqual({ in_us: 0, out_us: segment.duration_us, gap_us: 0 });
    expect(segmentWindow({ ...segment, words: null }, true).in_us).toBe(0);
  });

  it("lays a Short's voice without the silences, and the long video's as before", () => {
    const short = narrationLayout(makeProject([1080, 1920]));
    const long = narrationLayout(makeProject([1920, 1080]));
    expect(short.duration_us).toBeLessThan(long.duration_us - 5 * AIR_US);
    // The first word starts right after the small pad, not after the voice's own silence.
    expect(short.words[0]!.start_us).toBe(TIGHT_PAD_IN_US);
    expect(long.words[0]!.start_us).toBe(AIR_US);
  });

  it("cuts the voice clips by the same windows, so the words and captions stay in place", () => {
    const project = makeProject([1080, 1920]);
    const { timeline } = assemble(project);
    const voice = clipsOf(timeline, "voice");
    expect(voice[0]!.in_us).toBe(AIR_US - TIGHT_PAD_IN_US);
    expect(voice[0]!.start_us).toBe(narrationStartUs(project));
    const layout = narrationLayout(project);
    const spoken = subtitleClips(project, voice, 40).clips.flatMap((c) => (c.params?.words as { start_us: number }[] | undefined) ?? []);
    expect(spoken.length).toBeGreaterThan(0);
    // The first caption word starts where the layout put the first word.
    const firstCue = subtitleClips(project, voice, 40).clips[0]!;
    expect(firstCue.start_us).toBe(narrationStartUs(project) + layout.words[0]!.start_us);
  });
});

describe("shorts: pacing and the loop (ADR 0089)", () => {
  it("starts at once, has no fades to black and ends on its first frame", () => {
    const project = makeProject([1080, 1920]);
    expect(narrationStartUs(project)).toBe(SHORT_LEAD_IN_US);
    const { timeline, report } = assemble(project);
    const main = clipsOf(timeline, "main_video");
    expect(main[0]!.fade_in_us).toBe(0);
    const loop = main[main.length - 1]!;
    expect(loop.params?.loop).toBe(true);
    expect(loop.asset_id).toBe(main[0]!.asset_id);
    const first = main[0]!.motion as { from: unknown };
    const held = loop.motion as { from: unknown; to: unknown };
    expect(held.from).toEqual(first.from);
    expect(held.to).toEqual(first.from);
    expect(fromClipType(loop.transition_in?.type)).toBe("fade");
    // The clip before runs into the loop's dissolve; nothing fades to black.
    const before = main[main.length - 2]!;
    expect(before.fade_out_us).toBe(0);
    expect(clipEnd(before)).toBe(loop.start_us + LOOP_JOINT_US);
    const bodyEnd = narrationStartUs(project) + narrationLayout(project).duration_us + SHORT_TAIL_US;
    expect(report.duration_us).toBe(bodyEnd - LOOP_JOINT_US / 2 + LOOP_JOINT_US + LOOP_HOLD_US);
    expect(clipEnd(loop)).toBe(report.duration_us);
  });

  it("leaves a long video as it was: fades, no loop", () => {
    const { timeline } = assemble(makeProject([1920, 1080]));
    const main = clipsOf(timeline, "main_video");
    expect(main[0]!.fade_in_us).toBeGreaterThan(0);
    expect(main.some((c) => c.params?.loop)).toBe(false);
  });

  it("uses quick transitions and stronger motion", () => {
    const picks = pickTransitions(
      Array.from({ length: 60 }, () => ({ beforeUs: 2_000_000, afterUs: 2_000_000, chapterBreak: false })),
      (i) => () => ((i * 7919) % 100) / 100,
      SHORT_POOLS,
    );
    const real = picks.filter((p) => p);
    expect(picks.filter((p) => !p).length).toBeGreaterThan(real.length);
    for (const p of real) expect(p!.duration_us).toBeLessThanOrEqual(250_000);
    expect(livelyZoomAmount(2_000_000)).toBeGreaterThan(zoomAmount(2_000_000));
  });

  it("lays effects closer in a Short", () => {
    const short = ruleOf(makeProject([1080, 1920]));
    const long = ruleOf(makeProject([1920, 1080]));
    expect(short.gapUs).toBeLessThan(long.gapUs);
    expect(short.minStrength).toBeLessThanOrEqual(long.minStrength);
    expect(short.whoosh).toBe("all");
  });
});

/** A waveform of clicks every `periodS` seconds from `phaseS`, over quiet noise. */
function clicks(seconds: number, periodS: number, phaseS: number, rate = 100): Uint8Array {
  const out = new Uint8Array(seconds * rate);
  let seed = 7;
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    out[i] = 20 + (seed % 10);
  }
  for (let t = phaseS; t < seconds; t += periodS) {
    const i = Math.round(t * rate);
    if (i < out.length) out[i] = 230;
    if (i + 1 < out.length) out[i + 1] = 160;
  }
  return out;
}

describe("beats (ADR 0089)", () => {
  it("finds the tempo and the phase of a steady pulse", () => {
    const grid = beatGrid(clicks(20, 0.5, 0.13), 100)!;
    expect(grid).not.toBeNull();
    expect(grid.strength).toBeGreaterThan(0.3);
    expect(grid.period_us).toBeGreaterThan(480_000);
    expect(grid.period_us).toBeLessThan(520_000);
    expect(Math.abs(grid.beats_us[0]! - 130_000)).toBeLessThanOrEqual(20_000);
    expect(Math.abs(grid.beats_us[10]! - 5_130_000)).toBeLessThanOrEqual(60_000);
  });

  it("hears no beat in noise or in a too short piece", () => {
    let seed = 11;
    const noise = new Uint8Array(2000).map(() => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return 40 + ((seed >> 8) % 60);
    });
    expect(beatGrid(noise, 100)).toBeNull();
    expect(beatGrid(clicks(2, 0.5, 0), 100)).toBeNull();
  });

  it("moves joints onto near beats, keeps far ones and the loop", () => {
    const project = makeProject([1080, 1920]);
    const { timeline } = assemble(project);
    const main = clipsOf(timeline, "main_video");
    const joints = main.slice(1, -1).map((c) => c.start_us + Math.round((c.transition_in?.duration_us ?? 0) / 2));
    // A beat 120 ms after every joint, and none near the loop.
    const beats = joints.map((j) => j + 120_000);
    const snapped = snapToBeats(project, timeline, beats)!;
    expect(snapped.report.moved).toBeGreaterThan(0);
    const after = clipsOf(snapped.timeline, "main_video");
    const moved = after.slice(1, -1).map((c) => c.start_us + Math.round((c.transition_in?.duration_us ?? 0) / 2));
    moved.forEach((j, i) => expect([joints[i], joints[i]! + 120_000]).toContain(j));
    // Clips still touch, and pictures end where they ended.
    for (let i = 1; i < after.length; i++) {
      const half = Math.round((after[i]!.transition_in?.duration_us ?? 0) / 2);
      expect(Math.abs(clipEnd(after[i - 1]!) - half - (after[i]!.start_us + half))).toBeLessThanOrEqual(2);
    }
    expect(after[after.length - 1]).toEqual(main[main.length - 1]);
    // Beats too far away move nothing.
    expect(snapToBeats(project, timeline, joints.map((j) => j + MAX_SHIFT_US + 50_000))).toBeNull();
  });

  it("puts the beats of the music clips on the timeline", () => {
    const timeline = {
      duration_us: 0,
      markers: [],
      tracks: [{ id: "m", kind: "music", name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips: [{ id: "c", asset_id: "a", start_us: 1_000_000, in_us: 500_000, out_us: 3_000_000, speed: 1 }] }],
    } as unknown as Timeline;
    const beats = timelineBeats(timeline, new Map([["a", { period_us: 1_000_000, beats_us: [0, 1_000_000, 2_000_000, 3_000_000], strength: 2 }]]));
    expect(beats).toEqual([1_500_000, 2_500_000]);
  });
});
