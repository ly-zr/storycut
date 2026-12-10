import { describe, expect, it } from "vitest";
import type { Clip, Paragraph, Project } from "../engine/types";
import { newProject } from "../web/project";
import { applyAssembly, assemble, assemblyDiffers, FADE_IN_US, FADE_OUT_US, LEAD_IN_US, narrationStartUs, TAIL_US, withBookends } from "./assembly";
import {
  BOOKEND_JOINT_US,
  bodySpan,
  bookendsOf,
  MAX_BOOKEND_US,
  MIN_BOOKEND_US,
  PICTURE_BOOKEND_US,
  type Bookends,
} from "./bookends";
import { clipEnd } from "./compositor";
import { chapterSpans } from "./music";
import { applyPreset, parsePreset, presetFromProject, presetSummary } from "./seriesPreset";
import { buildScenes, narrationLayout } from "./storyboard";

const WORD_US = 500_000;

function voiced(id: string, text: string): Paragraph {
  const words = text.split(" ");
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: "edge|ru-RU-DmitryNeural|1|paragraph",
      segments: [
        {
          id: `${id}s0`,
          text,
          asset_id: `voice-${id}`,
          duration_us: words.length * WORD_US,
          pause_after_us: 0,
          words: words.map((w, j) => ({ text: w, start_us: j * WORD_US, end_us: (j + 1) * WORD_US })),
        },
      ],
    },
  } as Paragraph;
}

const sentence = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";

const STING = { id: "sting", kind: "video", path: "media/sting.mp4", proxy_path: "proxies/sting.mp4", width: 1920, height: 1080, duration_us: 6_000_000, origin: { type: "user" } };
const CARD = { id: "card", kind: "image", path: "media/card.png", proxy_path: null, width: 1920, height: 1080, duration_us: null, origin: { type: "user" } };
const LONG = { ...STING, id: "long", path: "media/long.mp4", duration_us: 90_000_000 };

function makeProject(): Project {
  const p = newProject("Film", "ru");
  const base = {
    ...p,
    brief: { narration: { pace: "medium" } },
    script: {
      chapters: [
        { id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", `${sentence(12, "a")} ${sentence(12, "b")}`)] },
        { id: "c2", title: "Two", beats: [], paragraphs: [voiced("p2", `${sentence(13, "d")} ${sentence(13, "e")}`)] },
      ],
    },
    timeline: { ...p.timeline, markers: [{ id: "n1", at_us: 1000, label: "note", kind: "note" as const }] },
  } as unknown as Project;
  const scenes = buildScenes(base).map((s, i) => ({ ...s, id: `s${i}` }));
  const assets: Record<string, unknown> = { sting: STING, card: CARD, long: LONG };
  scenes.forEach((_, i) => {
    assets[`img${i}`] = { id: `img${i}`, kind: "image", path: `media/${i}.jpg`, width: 2560, height: 1440, duration_us: null, origin: { type: "archive" } };
  });
  return {
    ...base,
    assets,
    scenes: scenes.map((s, i) => ({ ...s, chosen: `img${i}` })) as unknown as Project["scenes"],
  };
}

const BOTH: Bookends = { intro: { asset_id: "sting", duration_us: 6_000_000 }, outro: { asset_id: "card", duration_us: 4_000_000 } };
const NONE: Bookends = { intro: null, outro: null };
const withBrief = (project: Project, bookends: Bookends): Project => ({ ...project, brief: { ...project.brief, bookends } });
const track = (project: Project, kind: string) => project.timeline.tracks.find((t) => t.kind === kind)!;

describe("intro and outro", () => {
  it("reads the bookends of the brief with lengths that fit", () => {
    const p = makeProject();
    expect(bookendsOf(p)).toEqual(NONE);
    const read = bookendsOf(
      withBrief(p, {
        intro: { asset_id: "long", duration_us: 0 },
        outro: { asset_id: "card", duration_us: 999_000_000 },
      }),
    );
    // A video plays from its start, a minute at most; a picture stays as long as asked.
    expect(read.intro).toEqual({ asset_id: "long", duration_us: MIN_BOOKEND_US });
    expect(read.outro).toEqual({ asset_id: "card", duration_us: MAX_BOOKEND_US });
    expect(bookendsOf(withBrief(p, { intro: { asset_id: "sting", duration_us: NaN }, outro: null })).intro!.duration_us).toBe(6_000_000);
    expect(bookendsOf(withBrief(p, { intro: { asset_id: "card" } as never, outro: null })).intro!.duration_us).toBe(PICTURE_BOOKEND_US);
    // A lost asset, or audio, is no bookend.
    expect(bookendsOf(withBrief(p, { intro: { asset_id: "gone", duration_us: 5e6 }, outro: { asset_id: "voice-p1", duration_us: 5e6 } }))).toEqual(NONE);
  });

  it("assembles the video between the intro and the outro", () => {
    const plain = assemble(makeProject()).timeline;
    const project = withBrief(makeProject(), BOTH);
    const { timeline } = assemble(project);
    const main = track({ ...project, timeline }, "main_video").clips;
    const intro = main[0]!;
    const outro = main[main.length - 1]!;
    expect(intro).toMatchObject({ id: "bookend_intro", asset_id: "sting", start_us: 0, out_us: 6_000_000, fade_in_us: FADE_IN_US });
    expect(intro.audio).toMatchObject({ volume_db: 0, ducking: false });
    // The first picture dissolves out of the intro; the voice waits for the intro.
    expect(main[1]).toMatchObject({ start_us: 6_000_000 - BOOKEND_JOINT_US, fade_in_us: 0 });
    expect(main[1]!.transition_in).toEqual({ type: "xfade:fade", duration_us: BOOKEND_JOINT_US });
    expect(narrationStartUs(project)).toBe(6_000_000 + LEAD_IN_US);
    const voice = track({ ...project, timeline }, "voice").clips;
    const plainVoice = plain.tracks.find((t) => t.kind === "voice")!.clips;
    expect(voice.map((c) => c.start_us)).toEqual(plainVoice.map((c) => c.start_us + 6_000_000));
    const chapters = (t: typeof timeline) => t.markers.filter((m) => m.kind === "chapter").map((m) => m.at_us);
    expect(chapters(timeline)).toEqual(chapters(plain).map((at) => at + 6_000_000));
    // The last picture dissolves into the outro, which fades out at the very end.
    const last = main[main.length - 2]!;
    expect(last.fade_out_us).toBe(0);
    const bodyEnd = narrationStartUs(project) + narrationLayout(project).duration_us + TAIL_US;
    expect(clipEnd(last)).toBe(bodyEnd);
    expect(outro).toMatchObject({ id: "bookend_outro", start_us: bodyEnd - BOOKEND_JOINT_US, out_us: 4_000_000, fade_out_us: FADE_OUT_US, audio: null });
    expect(timeline.duration_us).toBe(clipEnd(outro));
    expect(bodySpan(timeline)).toEqual({ startUs: 6_000_000, endUs: bodyEnd });
    // The music of the chapters is between them.
    const spans = chapterSpans({ ...project, timeline }, timeline);
    expect(spans[0]!.startUs).toBe(6_000_000);
    expect(spans[spans.length - 1]!.endUs).toBe(bodyEnd);
  });

  it("puts nothing on an empty project", () => {
    const empty = withBrief({ ...makeProject(), script: { chapters: [] } } as Project, BOTH);
    const ids = track({ ...empty, timeline: assemble(empty).timeline }, "main_video").clips.map((c) => c.id);
    expect(ids.filter((id) => id.startsWith("bookend_"))).toEqual([]);
  });

  it("assembles an untouched timeline again with the bookends", () => {
    const assembled = applyAssembly(makeProject());
    const graphic = { ...track(assembled, "main_video").clips[0]!, id: "g1", asset_id: null, template_id: "date", start_us: 3_000_000 } as Clip;
    track(assembled, "graphics").clips.push(graphic);
    const next = withBookends(assembled, BOTH);
    expect(bookendsOf(next)).toEqual(BOTH);
    expect(assemblyDiffers(next)).toBe(false);
    expect(track(next, "graphics").clips[0]!.start_us).toBe(9_000_000);
    expect(next.timeline.markers.find((m) => m.id === "n1")!.at_us).toBe(6_001_000);
    // Taking them away again gives the plain assembly back.
    const back = withBookends(next, NONE);
    expect(back.brief).not.toHaveProperty("bookends");
    expect(back.timeline).toEqual(assembled.timeline);
  });

  it("shifts a timeline the user edited and keeps the edits", () => {
    const assembled = applyAssembly(makeProject());
    const main = track(assembled, "main_video");
    main.clips[2] = { ...main.clips[2]!, opacity: 0.5 };
    expect(assemblyDiffers(assembled)).toBe(true);
    const next = withBookends(assembled, BOTH);
    const clips = track(next, "main_video").clips;
    expect(clips[0]!.id).toBe("bookend_intro");
    expect(clips[3]).toMatchObject({ opacity: 0.5, start_us: main.clips[2]!.start_us + 6_000_000 });
    expect(clips[1]).toMatchObject({ start_us: 5_000_000, fade_in_us: 0, out_us: main.clips[0]!.out_us + BOOKEND_JOINT_US });
    expect(clips[clips.length - 1]!.id).toBe("bookend_outro");
    expect(clips[clips.length - 2]!.fade_out_us).toBe(0);
    expect(next.timeline.duration_us).toBe(clipEnd(clips[clips.length - 1]!));
    // A shorter intro moves everything back by the difference.
    const shorter = withBookends(next, { ...BOTH, intro: { asset_id: "card", duration_us: 3_000_000 } });
    expect(track(shorter, "main_video").clips[3]!.start_us).toBe(main.clips[2]!.start_us + 3_000_000);
    const back = withBookends(next, NONE);
    expect(track(back, "main_video").clips).toEqual(main.clips);
    expect(back.timeline.duration_us).toBe(assembled.timeline.duration_us);
  });

  it("only notes the bookends of a project not assembled yet", () => {
    const p = makeProject();
    const next = withBookends(p, BOTH);
    expect(next.timeline).toBe(p.timeline);
    expect(bookendsOf(next)).toEqual(BOTH);
  });

  it("carries the bookends in a series preset", () => {
    const source = withBookends(applyAssembly(makeProject()), BOTH);
    const preset = presetFromProject(source, "Серия", "ser");
    expect(preset.bookends).toEqual(BOTH);
    expect(preset.files).toEqual(expect.arrayContaining(["media/sting.mp4", "media/card.png"]));
    expect(preset.bookend_assets.sting!.proxy_path).toBeNull();
    // The bookends do not count among the transitions or the look of the series.
    expect(preset.transitions?.soft.fade ?? 0).toBe(0);
    expect(presetSummary(preset)).toMatchObject({ intro: true, outro: true });
    const parsed = parsePreset(JSON.parse(JSON.stringify(preset)))!;
    expect(parsed.bookends).toEqual(BOTH);
    const next = applyPreset(newProject("Next", "ru"), parsed, ["media/sting.mp4"]);
    // The picture of the outro was not copied: only the intro comes along.
    expect(bookendsOf(next)).toEqual({ intro: BOTH.intro, outro: null });
    expect(next.assets.sting).toMatchObject({ path: "media/sting.mp4", proxy_path: null });
    expect(next.assets.card).toBeUndefined();
    const none = applyPreset(newProject("Next", "ru"), parsePreset({ ...preset, bookends: undefined, bookend_assets: undefined })!, []);
    expect(none.brief).not.toHaveProperty("bookends");
  });
});
