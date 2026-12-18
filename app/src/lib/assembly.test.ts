import { describe, expect, it } from "vitest";
import type { Paragraph, Project, Scene } from "../engine/types";
import { applyAssembly, assemble, assemblyDiffers, isAssembled, LEAD_IN_US, TAIL_US } from "./assembly";
import { chooseMotion, isKenBurns, motionRect, seededRandom, viewRect, type KenBurnsMotion } from "./kenBurns";
import { framedTimes } from "./retime";
import { buildScenes, narrationLayout, scenesOf } from "./storyboard";
import {
  CHAPTER_POOL,
  fromClipType,
  mixAt,
  NO_REPEAT_JOINTS,
  pickTransitions,
  slideOffsets,
  smoothstep,
  type Joint,
} from "./transitions";

const KEY = "edge|ru-RU-DmitryNeural|1|paragraph";
const WORD_US = 500_000;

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
        duration_us: part.length * WORD_US,
        pause_after_us: i === 0 ? 200_000 : 0,
        words: part.map((w, j) => ({ text: w, start_us: j * WORD_US, end_us: (j + 1) * WORD_US })),
      })),
    },
  };
}

const sentence = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";

function makeProject(): Project {
  const base = {
    id: "p1",
    title: "Film",
    language: "ru",
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    voices: {},
    assets: {} as Record<string, unknown>,
    brief: { narration: { pace: "medium" } },
    script: {
      chapters: [
        { id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", `${sentence(12, "a")} ${sentence(12, "b")}`), voiced("p2", sentence(14, "c"))] },
        { id: "c2", title: "Two", beats: [], paragraphs: [voiced("p3", `${sentence(13, "d")} ${sentence(13, "e")}`)] },
      ],
    },
    scenes: [],
    timeline: {
      duration_us: 0,
      markers: [{ id: "n1", at_us: 1000, label: "note", kind: "note" }],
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
    assets[`img${i}`] = { id: `img${i}`, kind: "image", path: `media/${i}.jpg`, width: i % 2 ? 1200 : 2560, height: i % 2 ? 1600 : 1440, duration_us: null, origin: { type: "archive" } };
  });
  return {
    ...base,
    assets,
    scenes: scenes.map((s, i) => ({ ...s, chosen: `img${i}`, chosen_candidate: `w:${i}` })) as unknown as Record<string, unknown>[],
  };
}

const track = (project: Project, kind: string) => project.timeline.tracks.find((t) => t.kind === kind)!;
const end = (c: { start_us: number; in_us: number; out_us: number; speed: number }) => c.start_us + (c.out_us - c.in_us) / c.speed;

describe("Ken Burns", () => {
  it("keeps the window inside the picture with the output's shape", () => {
    const r = viewRect({ zoom: 1, cx: 0.5, cy: 0.5 }, 2000, 2000, 16 / 9);
    expect(r.w).toBe(2000);
    expect(r.h).toBeCloseTo(1125);
    expect(r.y).toBeCloseTo((2000 - 1125) / 2);
    const corner = viewRect({ zoom: 1.5, cx: 0, cy: 1 }, 1920, 1080, 16 / 9);
    expect(corner.x).toBe(0);
    expect(corner.y + corner.h).toBeCloseTo(1080);
  });

  it("moves linearly from the first view to the last", () => {
    const motion: KenBurnsMotion = { type: "ken_burns", pattern: "zoom_in", from: { zoom: 1, cx: 0.5, cy: 0.5 }, to: { zoom: 2, cx: 0.5, cy: 0.5 }, easing: "linear" };
    expect(motionRect(motion, 0, 1920, 1080, 16 / 9).w).toBeCloseTo(1920);
    expect(motionRect(motion, 1, 1920, 1080, 16 / 9).w).toBeCloseTo(960);
    expect(motionRect(motion, 0.5, 1920, 1080, 16 / 9).w).toBeCloseTo(1920 / 1.5);
  });

  it("alternates patterns and zoom directions and pans tall pictures vertically", () => {
    let ctx = { previous: null as KenBurnsMotion["pattern"] | null, lastZoom: null as "zoom_in" | "zoom_out" | null };
    const zooms: string[] = [];
    for (let i = 0; i < 40; i++) {
      const m = chooseMotion(`s${i}`, 6_000_000, 1920, 1080, 16 / 9, ctx);
      expect(m.pattern).not.toBe(ctx.previous);
      if (m.pattern === "zoom_in" || m.pattern === "zoom_out") {
        zooms.push(m.pattern);
        ctx = { previous: m.pattern, lastZoom: m.pattern };
      } else ctx = { ...ctx, previous: m.pattern };
    }
    for (let i = 1; i < zooms.length; i++) expect(zooms[i]).not.toBe(zooms[i - 1]);
    const tall = chooseMotion("x", 6_000_000, 1000, 1500, 16 / 9, { previous: "zoom_in", lastZoom: "zoom_in" });
    expect(["pan_up", "pan_down", "zoom_out"]).toContain(tall.pattern);
    expect(chooseMotion("x", 6_000_000, 1000, 1500, 16 / 9, { previous: null, lastZoom: null })).toEqual(
      chooseMotion("x", 6_000_000, 1000, 1500, 16 / 9, { previous: null, lastZoom: null }),
    );
  });
});

describe("transitions", () => {
  const joints = (n: number, every = 0): Joint[] =>
    Array.from({ length: n }, (_, i) => ({ beforeUs: 6_000_000, afterUs: 6_000_000, chapterBreak: every > 0 && i % every === every - 1 }));

  it("never repeats a type within three joints and keeps soft ones short", () => {
    const picks = pickTransitions(joints(300, 10), (i) => seededRandom(`j${i}`));
    picks.forEach((pick, i) => {
      if (!pick) return;
      const recent = picks.slice(Math.max(0, i - NO_REPEAT_JOINTS), i).map((p) => p?.type);
      expect(recent).not.toContain(pick.type);
      if (i % 10 === 9) {
        expect(Object.keys(CHAPTER_POOL)).toContain(pick.type);
        expect(pick.duration_us).toBeGreaterThanOrEqual(800_000);
        expect(pick.duration_us).toBeLessThanOrEqual(1_500_000);
      } else {
        expect(pick.duration_us).toBeGreaterThanOrEqual(300_000);
        expect(pick.duration_us).toBeLessThanOrEqual(600_000);
      }
    });
    expect(picks.filter(Boolean).length).toBeGreaterThan(150);
  });

  it("shortens or drops transitions next to short clips", () => {
    const picks = pickTransitions([{ beforeUs: 2_000_000, afterUs: 9_000_000, chapterBreak: true }], () => () => 0.99);
    expect(picks[0]!.duration_us).toBeLessThanOrEqual(800_000);
    const none = pickTransitions([{ beforeUs: 400_000, afterUs: 9_000_000, chapterBreak: true }], () => () => 0.5);
    expect(none[0]).toBeNull();
  });

  it("mixes pixels like FFmpeg xfade", () => {
    expect(mixAt("fade", 0.25, 0, 0, 100, 100)).toEqual({ a: 0.75, b: 0.25, c: 0 });
    const black = mixAt("fadeblack", 0.5, 0, 0, 100, 100);
    expect(black.a).toBe(0);
    expect(black.b).toBeLessThan(0.4);
    expect(mixAt("fadewhite", 0.5, 0, 0, 100, 100).c).toBeGreaterThan(0.6);
    // wipeleft reveals B from the right edge.
    expect(mixAt("wipeleft", 0.3, 90, 0, 100, 100).b).toBe(1);
    expect(mixAt("wipeleft", 0.3, 10, 0, 100, 100).a).toBe(1);
    expect(mixAt("wiperight", 0.3, 10, 0, 100, 100).b).toBe(1);
    // circleopen opens B from the centre.
    expect(mixAt("circleopen", 0.5, 50, 50, 100, 100).b).toBeGreaterThan(mixAt("circleopen", 0.5, 0, 0, 100, 100).b);
    for (const type of ["fade", "smoothleft", "circleclose", "fadeblack"] as const) {
      expect(mixAt(type, 0, 30, 40, 100, 100).a).toBeCloseTo(1);
      expect(mixAt(type, 1, 30, 40, 100, 100).b).toBeCloseTo(1);
    }
    expect(slideOffsets("slideleft", 0)).toEqual({ a: -0, b: 1 });
    expect(slideOffsets("slideleft", 1)).toEqual({ a: -1, b: 0 });
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
  });
});

describe("tracks following the voice-over", () => {
  /** p1 read twice as slowly: everything after it starts later. */
  function slower(project: Project): Project {
    const script = project.script as { chapters: { paragraphs: Paragraph[] }[] };
    const chapters = script.chapters.map((c) => ({
      ...c,
      paragraphs: c.paragraphs.map((p) =>
        p.id !== "p1"
          ? p
          : {
              ...p,
              audio: {
                ...p.audio!,
                segments: p.audio!.segments.map((g) => ({ ...g, duration_us: g.duration_us * 2, words: (g.words ?? []).map((w) => ({ ...w, start_us: w.start_us * 2, end_us: w.end_us * 2 })) })),
              },
            },
      ),
    }));
    return { ...project, script: { ...project.script, chapters } } as Project;
  }

  it("moves graphics laid for the old scene times to the new ones", () => {
    const first = applyAssembly(makeProject());
    const times = framedTimes(first.timeline)!;
    const scene = scenesOf(first).find((s) => s.paragraph_ids.includes("p2"))!;
    const at = LEAD_IN_US + times[scene.id]![0];
    const graphic = { id: "g", asset_id: null, template_id: "years_later", start_us: at, in_us: 0, out_us: 4_000_000, speed: 1, params: {} };
    const laid = { ...first, timeline: { ...first.timeline, tracks: first.timeline.tracks.map((t) => (t.kind === "graphics" ? { ...t, clips: [graphic] } : t)) } } as Project;

    const again = applyAssembly(slower(laid));
    const now = framedTimes(again.timeline)![scene.id]![0];
    expect(now).toBeGreaterThan(times[scene.id]![0]);
    expect(track(again, "graphics").clips[0]!.start_us).toBe(LEAD_IN_US + now);
    // Assembling again changes nothing more.
    expect(track(applyAssembly(again), "graphics").clips[0]!.start_us).toBe(LEAD_IN_US + now);
  });
});

describe("assembly", () => {
  it("lays pictures under the voice with transitions centred on the joints", () => {
    const project = makeProject();
    const { timeline, report } = assemble(project);
    const assembled = { ...project, timeline };
    const main = track(assembled, "main_video").clips;
    const scenes = project.scenes as unknown as Scene[];
    expect(report.missingVisuals).toBe(0);
    expect(main).toHaveLength(scenes.length);
    expect(main[0]!.start_us).toBe(0);
    // No fade from or to black: an export option now (ADR 0091).
    expect(main[0]!.fade_in_us).toBe(0);
    expect(main[main.length - 1]!.fade_out_us).toBe(0);
    expect(end(main[main.length - 1]!)).toBe(timeline.duration_us);
    const layout = narrationLayout(project);
    expect(timeline.duration_us).toBe(LEAD_IN_US + layout.duration_us + TAIL_US);
    for (let i = 1; i < main.length; i++) {
      const joint = LEAD_IN_US + scenes[i]!.start_us;
      const d = main[i]!.transition_in?.duration_us ?? 0;
      expect(main[i]!.start_us).toBe(joint - Math.floor(d / 2));
      expect(end(main[i - 1]!)).toBe(joint + Math.ceil(d / 2));
      if (main[i]!.transition_in) expect(fromClipType(main[i]!.transition_in!.type)).not.toBeNull();
      expect(isKenBurns(main[i]!.motion)).toBe(true);
    }
    // The chapter joint gets a chapter transition (or a cut next to a too-short clip).
    const chapterStart = scenes.findIndex((s) => s.chapter_id === "c2");
    const chapterIn = main[chapterStart]!.transition_in;
    if (chapterIn) expect(chapterIn.duration_us).toBeGreaterThanOrEqual(800_000);
  });

  it("places every voice fragment and chapter markers, keeping notes", () => {
    const project = makeProject();
    const { timeline } = assemble(project);
    const voice = timeline.tracks.find((t) => t.kind === "voice")!.clips;
    expect(voice).toHaveLength(6);
    expect(voice[0]!.start_us).toBe(LEAD_IN_US);
    // The second fragment follows the first and its pause.
    expect(voice[1]!.start_us).toBe(voice[0]!.start_us + voice[0]!.out_us + 200_000);
    expect(timeline.markers.map((m) => m.kind)).toEqual(["note", "chapter", "chapter"]);
    expect(timeline.markers[2]!.label).toBe("Two");
  });

  it("keeps the previous picture over scenes without one and merges repeats", () => {
    const project = makeProject();
    const scenes = (project.scenes as unknown as Scene[]).map((s, i) => (i === 1 ? { ...s, chosen: null } : i === 3 ? { ...s, chosen: "img2" } : s));
    const { timeline, report } = assemble({ ...project, scenes: scenes as unknown as Record<string, unknown>[] });
    const main = timeline.tracks.find((t) => t.kind === "main_video")!.clips;
    expect(report.missingVisuals).toBe(1);
    expect(main).toHaveLength(scenes.length - 2);
    expect(main[0]!.params.scene_ids).toEqual(["s0", "s1"]);
    expect(main[1]!.params.scene_ids).toEqual(["s2", "s3"]);
  });

  it("is deterministic and notices when the storyboard changed", () => {
    const project = makeProject();
    const assembled = applyAssembly(project);
    expect(isAssembled(project)).toBe(false);
    expect(isAssembled(assembled)).toBe(true);
    expect(assemble(project)).toEqual(assemble(project));
    expect(assemblyDiffers(assembled)).toBe(false);
    const scenes = (assembled.scenes as unknown as Scene[]).map((s, i) => (i === 2 ? { ...s, chosen: "img0" } : s));
    expect(assemblyDiffers({ ...assembled, scenes: scenes as unknown as Record<string, unknown>[] })).toBe(true);
  });

  it("uses a motion set on the scene", () => {
    const project = makeProject();
    const own = { from: { zoom: 1.3, cx: 0.2, cy: 0.2 }, to: { zoom: 1, cx: 0.5, cy: 0.5 } };
    const scenes = (project.scenes as unknown as Scene[]).map((s, i) => (i === 0 ? { ...s, motion: { type: "ken_burns" as const, params: own } } : s));
    const { timeline } = assemble({ ...project, scenes: scenes as unknown as Record<string, unknown>[] });
    const first = timeline.tracks.find((t) => t.kind === "main_video")!.clips[0]!;
    expect(first.motion).toMatchObject(own);
  });
});
