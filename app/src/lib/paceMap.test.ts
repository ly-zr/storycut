import { describe, expect, it } from "vitest";
import type { Clip, Paragraph, Project, Track, TrackKind } from "../engine/types";
import { closeSilence, hasHook, issueAt, KEPT_PAUSE_US, opening, paceIssues, voiceClipsIn } from "./paceMap";

const S = 1_000_000;

function clip(id: string, start: number, length: number, asset: string | null = null): Clip {
  return {
    id,
    asset_id: asset,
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
  };
}

const track = (kind: TrackKind, clips: Clip[]): Track => ({ id: `t_${kind}`, kind, name: kind, muted: false, locked: false, hidden: false, volume_db: 0, clips });

/** A paragraph voiced as one fragment of `words` words lasting `seconds`. */
function voiced(id: string, words: number, seconds: number, first = "Word"): Paragraph {
  const text = [first, ...Array.from({ length: words - 1 }, () => "word")].join(" ");
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: "k",
      segments: [{ id: `${id}s`, text, asset_id: `a_${id}`, duration_us: seconds * S, pause_after_us: 0 }],
    },
  };
}

function project(tracks: Track[], paragraphs: Paragraph[] = [], extra: Partial<Project> = {}): Project {
  const assets: Record<string, unknown> = {};
  for (const p of paragraphs) for (const s of p.audio!.segments) assets[s.asset_id!] = { id: s.asset_id, kind: "audio", duration_us: s.duration_us };
  return {
    schema_version: 1,
    id: "p",
    title: "T",
    language: "en",
    created_at: 0,
    updated_at: 0,
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    brief: { narration: { pace: "medium" } },
    style_bible: {},
    script: { chapters: [{ id: "c1", title: "One", beats: [], paragraphs }] },
    facts: [],
    pronunciation: {},
    voices: {},
    scenes: [],
    assets,
    timeline: { duration_us: Math.max(0, ...tracks.flatMap((t) => t.clips.map((c) => c.start_us + c.out_us))), tracks, markers: [] },
    variants: {},
    publish: {},
    ...extra,
  } as Project;
}

const kinds = (p: Project) => paceIssues(p).map((i) => i.kind);

describe("pace map", () => {
  it("finds a picture held longer than 10 seconds", () => {
    const p = project([track("main_video", [clip("m1", 0, 6 * S, "img"), clip("m2", 6 * S, 14 * S, "img2")])]);
    const issues = paceIssues(p).filter((i) => i.kind === "long_shot");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ clip_id: "m2", start_us: 6 * S, end_us: 20 * S });
  });

  it("counts a graphic over the picture as a change, and footage as moving", () => {
    const withGraphic = project([track("graphics", [clip("g", 8 * S, 3 * S)]), track("main_video", [clip("m", 0, 20 * S, "img")])]);
    expect(kinds(withGraphic)).not.toContain("long_shot");
    const footage = project([track("main_video", [clip("m", 0, 20 * S, "vid")])], [], {
      assets: { vid: { id: "vid", kind: "video", duration_us: 30 * S } },
    });
    expect(kinds(footage)).not.toContain("long_shot");
  });

  it("finds speech much faster than the pace of the template", () => {
    // 145 wpm is the target; 70 words in 20 s is 210 wpm.
    const paragraphs = [voiced("p1", 70, 20), voiced("p2", 40, 20)];
    const p = project([track("voice", [clip("v1", 0, 20 * S, "a_p1"), clip("v2", 20 * S, 20 * S, "a_p2")])], paragraphs);
    const dense = paceIssues(p).filter((i) => i.kind === "dense_speech");
    expect(dense).toHaveLength(1);
    expect(dense[0]!.start_us).toBe(0);
    expect(dense[0]!.wpm).toBe(210);
    expect(dense[0]!.target).toBe(145);
    expect(voiceClipsIn(p.timeline, dense[0]!).map((c) => c.id)).toContain("v1");
  });

  it("leaves speech at the template's pace alone", () => {
    const paragraphs = [voiced("p1", 48, 20), voiced("p2", 48, 20)];
    const p = project([track("voice", [clip("v1", 0, 20 * S, "a_p1"), clip("v2", 20 * S, 20 * S, "a_p2")])], paragraphs);
    expect(kinds(p)).not.toContain("dense_speech");
  });

  it("finds long silence unless music fills it", () => {
    const paragraphs = [voiced("p1", 10, 5), voiced("p2", 10, 5)];
    const voice = track("voice", [clip("v1", 0, 5 * S, "a_p1"), clip("v2", 11 * S, 5 * S, "a_p2")]);
    const silent = paceIssues(project([voice], paragraphs)).find((i) => i.kind === "silence");
    expect(silent).toMatchObject({ start_us: 5 * S, end_us: 11 * S });
    const music = track("music", [clip("mu", 0, 20 * S, "song")]);
    expect(kinds(project([voice, music], paragraphs))).not.toContain("silence");
  });

  it("closes a silence, keeping a short pause, and moves later markers", () => {
    const paragraphs = [voiced("p1", 10, 5), voiced("p2", 10, 5)];
    const voice = track("voice", [clip("v1", 0, 5 * S, "a_p1"), clip("v2", 11 * S, 5 * S, "a_p2")]);
    const pictures = track("main_video", [clip("m1", 0, 11 * S, "img"), clip("m2", 11 * S, 5 * S, "img")]);
    const p = project([pictures, voice], paragraphs);
    p.timeline.markers = [{ id: "c2", at_us: 11 * S, label: "Two", kind: "chapter" }];
    const silent = paceIssues(p).find((i) => i.kind === "silence")!;
    const closed = closeSilence(p.timeline, silent)!;
    const shift = 6 * S - KEPT_PAUSE_US;
    expect(closed.tracks[1]!.clips[1]!.start_us).toBe(11 * S - shift);
    expect(closed.tracks[0]!.clips.map((c) => [c.start_us, c.out_us])).toEqual([
      [0, 11 * S - shift],
      [11 * S - shift, 5 * S],
    ]);
    expect(closed.markers[0]!.at_us).toBe(11 * S - shift);
    expect(closed.duration_us).toBe(16 * S - shift);
    // A locked track would fall out of step.
    const locked = { ...p.timeline, tracks: [{ ...pictures, locked: true }, voice] };
    expect(closeSilence(locked, silent)).toBeNull();
  });

  it("finds chapters without graphics", () => {
    const p = project([track("graphics", [clip("g", 35 * S, 4 * S)]), track("main_video", [clip("m", 0, 60 * S, "vid")])], [], {
      assets: { vid: { id: "vid", kind: "video", duration_us: 60 * S } },
    });
    p.timeline.markers = [
      { id: "c1", at_us: 0, label: "One", kind: "chapter" },
      { id: "c2", at_us: 30 * S, label: "Two", kind: "chapter" },
    ];
    const issues = paceIssues(p).filter((i) => i.kind === "no_accents");
    expect(issues.map((i) => i.label)).toEqual(["One"]);
  });

  it("checks the opening for a hook", () => {
    expect(hasHook("In 1453 the walls fell", "en")).toBe(true);
    expect(hasHook("Who built the walls", "en")).toBe(false);
    expect(hasHook("Why did they build the walls", "en")).toBe(true);
    expect(hasHook("Представьте город без стен", "ru")).toBe(true);
    expect(hasHook("Город стоял у моря", "ru")).toBe(false);
    expect(hasHook("¿Quién construyó el muro", "es")).toBe(true);
    expect(hasHook("Niemand wusste es", "de")).toBe(true);
    const flat = project([], [voiced("p1", 100, 40, "The")]);
    expect(kinds(flat)).toContain("no_hook");
    const hooked = project([], [voiced("p1", 100, 40, "Imagine")]);
    expect(kinds(hooked)).not.toContain("no_hook");
  });

  it("reads only the first 30 seconds of the script for a hook", () => {
    const script = { chapters: [{ id: "c", title: "", beats: [], paragraphs: [voiced("p", 200, 60)] }] };
    expect(opening(script, 120).split(" ")).toHaveLength(60);
  });

  it("picks the shortest issue under a time", () => {
    const p = project([track("main_video", [clip("m", 0, 40 * S, "img")])], [voiced("p1", 100, 40, "The")]);
    const issues = paceIssues(p);
    expect(issueAt(issues, 5 * S)?.kind).toBe("no_hook");
    expect(issueAt(issues, 35 * S)?.kind).toBe("long_shot");
    expect(issueAt(issues, 50 * S)).toBeNull();
  });

  it("handles a 60-minute timeline quickly", () => {
    const pictures: Clip[] = [];
    const voices: Clip[] = [];
    const paragraphs: Paragraph[] = [];
    for (let i = 0; i < 700; i++) {
      pictures.push(clip(`m${i}`, i * 5 * S, 5 * S, "img"));
      paragraphs.push(voiced(`p${i}`, 12, 5));
      voices.push(clip(`v${i}`, i * 5 * S, 5 * S, `a_p${i}`));
    }
    const p = project([track("main_video", pictures), track("voice", voices)], paragraphs);
    const t0 = performance.now();
    paceIssues(p);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
