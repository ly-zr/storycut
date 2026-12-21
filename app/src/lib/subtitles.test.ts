// Subtitles: cues from word timings, editing, layout and SRT. The render repeats the style,
// layout and SRT in Python; this test writes down what TypeScript computes, and the engine's
// tests check render/subtitles.py against the same file. After changing them, update it:
//   UPDATE_SUBTITLE_PARITY=1 npx vitest run src/lib/subtitles.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Clip, Project, Timeline, Track } from "../engine/types";
import { assemble } from "./assembly";
import { split } from "./edit";
import { balanceLines, splitSubtitle, subtitleParams } from "./subtitleText";
import {
  buildCues,
  cueClip,
  DEFAULT_STYLE,
  generateSubtitles,
  layoutCue,
  normalizeStyle,
  PRESET_NAMES,
  presetStyle,
  setSubtitleStyle,
  setSubtitleText,
  spokenIndex,
  spokenWords,
  styleOf,
  subtitleProblem,
  subtitleTrack,
  syncSubtitles,
  withTranscripts,
  linkOf,
  toSrt,
  type Measure,
  type SubtitleStyle,
} from "./subtitles";

const FIXTURE = new URL("../../../engine/tests/fixtures/subtitle_parity.json", import.meta.url);

/** A font where every character is half as wide as the size: the same in both languages. */
const fakeMeasure: Measure = (text, px) => text.length * px * 0.5;

const timed = (text: string, startUs = 0, stepUs = 400_000) =>
  text.split(" ").map((w, i) => ({ text: w, start_us: startUs + i * stepUs, end_us: startUs + (i + 1) * stepUs - 50_000 }));

const track = (kind: Track["kind"], clips: Clip[] = [], extra: Partial<Track> = {}): Track => ({
  id: `track_${kind}`,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const audioClip = (id: string, asset: string, start: number, inUs: number, outUs: number, speed = 1): Clip => ({
  ...cueClip(id, { start_us: start, end_us: start + 1, text: "x", words: [] }),
  asset_id: asset,
  template_id: null,
  in_us: inUs,
  out_us: outUs,
  speed,
  params: {},
});

function project(voice: Clip[], subtitles: Clip[] = []): Project {
  return {
    schema_version: 1,
    id: "p",
    title: "T",
    language: "ru",
    created_at: 0,
    updated_at: 0,
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    brief: {},
    style_bible: {},
    script: {
      chapters: [
        {
          id: "c",
          title: "C",
          beats: [],
          paragraphs: [
            {
              id: "p1",
              text: "",
              stale: false,
              audio: {
                source_text: "",
                voice_key: "",
                segments: [
                  { id: "s1", text: "Москва была основана в 1147 году.", asset_id: "a1", duration_us: 3_000_000, pause_after_us: 0, words: timed("Москва была основана в 1147 году.") },
                  { id: "s2", text: "Без таймингов этот фрагмент", asset_id: "a2", duration_us: 2_000_000, pause_after_us: 0, words: null },
                ],
              },
            },
          ],
        },
      ],
    },
    facts: [],
    pronunciation: {},
    voices: {},
    scenes: [],
    assets: {},
    timeline: { duration_us: 10_000_000, tracks: [track("main_video"), track("voice", voice), track("subtitles", subtitles)], markers: [] },
    variants: {},
    publish: {},
  } as unknown as Project;
}

describe("cues", () => {
  it("break at sentence ends and pauses, and keep two balanced lines", () => {
    const words = [
      ...timed("Это первое предложение рассказа."),
      ...timed("А вот второе, оно немного длиннее первого и не помещается в одну строку целиком", 2_000_000),
      ...timed("После паузы", 2_000_000 + 15 * 400_000 + 1_000_000),
    ];
    const cues = buildCues(words, 42);
    expect(cues.map((c) => c.text.replace("\n", " | "))).toEqual([
      "Это первое предложение рассказа.",
      "А вот второе, оно немного длиннее первого | и не помещается в одну строку целиком",
      "После паузы",
    ]);
    for (const [i, cue] of cues.entries()) {
      expect(cue.end_us).toBeGreaterThan(cue.start_us);
      if (cues[i + 1]) expect(cue.end_us).toBeLessThanOrEqual(cues[i + 1]!.start_us);
      for (const line of cue.text.split("\n")) expect(line.length).toBeLessThanOrEqual(42);
    }
    // A cue stays a moment after its last word (not into the next cue), at least a second in all.
    expect(cues[1]!.end_us).toBe(cues[1]!.words.at(-1)!.end_us + 400_000);
    expect(cues[0]!.end_us).toBe(cues[1]!.start_us - 80_000);
    expect(cues[2]!.end_us - cues[2]!.start_us).toBeGreaterThanOrEqual(1_000_000);
  });

  it("balance two lines, preferring a break after punctuation", () => {
    expect(balanceLines("short", 42)).toBe("short");
    expect(balanceLines("one two three four five six seven eight nine ten", 30)).toBe("one two three four five\nsix seven eight nine ten");
    // "Он сказал: идём" is as balanced, but the colon wins.
    expect(balanceLines("Он сказал: идём дальше, к морю", 20)).toBe("Он сказал:\nидём дальше, к морю");
  });

  it("take the words of the voice clips onto the timeline", () => {
    const p = project([audioClip("v1", "a1", 1_000_000, 400_000, 3_000_000, 2), audioClip("v2", "a2", 5_000_000, 0, 2_000_000)]);
    const spoken = spokenWords(p, p.timeline.tracks[1]!.clips);
    // a1: the first word is trimmed off; at speed 2 the rest come twice as fast.
    expect(spoken.words.slice(0, 2)).toEqual([
      { text: "была", start_us: 1_000_000, end_us: 1_175_000 },
      { text: "основана", start_us: 1_200_000, end_us: 1_375_000 },
    ]);
    // a2 has no timings: its words are spread over the fragment.
    expect(spoken.estimated).toBe(1);
    expect(spoken.words.slice(5).map((w) => w.text)).toEqual(["Без", "таймингов", "этот", "фрагмент"]);
    expect(spoken.words[5]!.start_us).toBe(5_000_000);
    expect(spoken.words[8]!.end_us).toBe(7_000_000);
  });

  it("fill the subtitles track, once by the assembly and again on demand", () => {
    const p = project([audioClip("v1", "a1", 0, 0, 3_000_000)]);
    const made = generateSubtitles(p)!;
    const clips = subtitleTrack(made.timeline)!.clips;
    expect(made.report).toEqual({ cues: 1, estimated: 0 });
    expect(clips[0]!.template_id).toBe("subtitle");
    expect(subtitleParams(clips[0]!).text).toBe("Москва была основана в 1147 году.");
    expect(subtitleParams(clips[0]!).words[0]).toEqual({ text: "Москва", start_us: 0, end_us: 350_000 });
    // Locked or nothing spoken: nothing is made.
    const locked = { ...p.timeline, tracks: p.timeline.tracks.map((t) => (t.kind === "subtitles" ? { ...t, locked: true } : t)) };
    expect(generateSubtitles(p, locked)).toBeNull();
    expect(generateSubtitles(project([]))).toBeNull();
  });

  it("name the cause, and use recognized words for voice clips without script text", () => {
    const foreign = audioClip("v9", "imported", 0, 0, 2_000_000);
    const p0 = project([foreign]);
    const p = { ...p0, assets: { imported: { id: "imported", kind: "audio", path: "voice/imported.wav", duration_us: 2_000_000 } } } as unknown as Project;
    expect(subtitleProblem(p)).toEqual({ kind: "transcribe", items: [{ asset_id: "imported", path: "voice/imported.wav" }] });
    expect(subtitleProblem(project([]))).toEqual({ kind: "noVoice" });
    const locked = { ...p.timeline, tracks: p.timeline.tracks.map((t) => (t.kind === "subtitles" ? { ...t, locked: true } : t)) };
    expect(subtitleProblem(p, locked)).toEqual({ kind: "locked" });
    const heard = withTranscripts(p.timeline, { imported: { text: "Привет мир.", duration_us: 2_000_000, words: timed("Привет мир.") } });
    expect(subtitleProblem(p, heard)).toBeNull();
    const made = generateSubtitles(p, heard)!;
    expect(subtitleParams(subtitleTrack(made.timeline)!.clips[0]!).text).toBe("Привет мир.");
    // The sync keeps those cues: the transcript stays on the track.
    expect(syncSubtitles(p, made.timeline)).toBe(made.timeline);
  });

  it("are made by the assembly only for an empty track", () => {
    const empty = assemble(project([]));
    expect(subtitleTrack(empty.timeline)!.clips).toEqual([]);
    const own = cueClip("mine", { start_us: 0, end_us: 1_000_000, text: "Моё", words: [] });
    const kept = assemble(project([], [own]));
    expect(subtitleTrack(kept.timeline)!.clips).toEqual([own]);
  });
});

describe("editing", () => {
  const cue = cueClip("s", { start_us: 1_000_000, end_us: 4_000_000, text: "один два\nтри четыре", words: timed("один два три четыре", 1_000_000, 700_000) });
  const timeline: Timeline = { duration_us: 4_000_000, tracks: [track("subtitles", [cue])], markers: [] };

  it("keeps timings when the number of words stays, spreads them otherwise", () => {
    const typo = setSubtitleText(timeline, "s", "один два\nтри пять")!;
    expect(subtitleParams(typo.tracks[0]!.clips[0]!).words.map((w) => [w.text, w.start_us])).toEqual([
      ["один", 0],
      ["два", 700_000],
      ["три", 1_400_000],
      ["пять", 2_100_000],
    ]);
    const shorter = setSubtitleText(timeline, "s", "один")!;
    expect(subtitleParams(shorter.tracks[0]!.clips[0]!).words).toEqual([{ text: "один", start_us: 0, end_us: 3_000_000 }]);
    expect(setSubtitleText(timeline, "s", "  ")).toBeNull();
  });

  it("split divides the words between the halves", () => {
    const out = split(timeline, 2_600_000, null, () => "right")!;
    const [left, right] = out.timeline.tracks[0]!.clips;
    expect(subtitleParams(left!)).toEqual({ text: "один два три", words: timed("один два три", 0, 700_000) });
    expect(subtitleParams(right!).text).toBe("четыре");
    expect(right!.in_us).toBe(1_600_000);
    // Without timings both halves keep the text.
    const [a, b] = splitSubtitle({ ...cue, params: { text: "x y" } }, { ...cue, params: { text: "x y" } }, 1);
    expect([subtitleParams(a).text, subtitleParams(b).text]).toEqual(["x y", "x y"]);
  });

  it("style edits normalise and mark the preset custom", () => {
    const styled = setSubtitleStyle(timeline, { size: 1, color: "#ABCDEF" })!;
    const style = styleOf(styled.tracks[0]);
    expect(style.size).toBe(0.12);
    expect(style.color).toBe("#abcdef");
    expect(style.preset).toBe("custom");
    expect(styleOf(setSubtitleStyle(timeline, presetStyle("boxed"))!.tracks[0]).preset).toBe("boxed");
  });

  it("knows the word being spoken", () => {
    expect(spokenIndex(cue, -1)).toBe(-1);
    expect(spokenIndex(cue, 0)).toBe(0);
    expect(spokenIndex(cue, 1_500_000)).toBe(2);
    expect(spokenIndex({ ...cue, params: { text: "a b", words: timed("a b c") } }, 0)).toBe(-1);
  });
});

const STYLE_CASES: unknown[] = [
  null,
  { size: 5, outline: -1, color: "#FFF", box: "yes", position: "left", max_chars: 41.6, preset: "nope" },
  { font: "serif", color: "#12AB9f", box: true, box_opacity: 0.25, position: "top", margin: 0.5, highlight: true, uppercase: true, preset: "custom" },
  ...PRESET_NAMES.map((name) => presetStyle(name)),
];

function build() {
  const styles = STYLE_CASES.map((raw) => ({ raw, style: normalizeStyle(raw) }));
  const variants: [string, Partial<SubtitleStyle>][] = [
    ["classic", {}],
    ["boxed", presetStyle("boxed")],
    ["top", { position: "top", margin: 0.1 }],
    ["middle", { position: "middle", box: true }],
    ["upper", { uppercase: true, size: 0.07 }],
  ];
  const texts = ["Москва была основана\nв 1147 году.", "Ein sehr langer deutscher Satz, der auf keinen Fall in eine einzige Zeile passt und schrumpfen muss", "¿Qué pasó?"];
  const layouts = variants.flatMap(([name, patch]) =>
    texts.flatMap((text) =>
      ([[1920, 1080], [1280, 720]] as const).map(([w, h]) => {
        const style = normalizeStyle({ ...DEFAULT_STYLE, ...patch });
        return { name, text, style, size: [w, h], layout: layoutCue(text, style, w, h, fakeMeasure) };
      }),
    ),
  );
  const cues = [
    cueClip("a", { start_us: 500_000, end_us: 2_000_000, text: "Первая\nреплика", words: [] }),
    cueClip("b", { start_us: 3_600_000_000 + 61_234_567, end_us: 3_600_000_000 + 63_000_500, text: "Час спустя", words: [] }),
  ];
  const srtTimeline: Timeline = { duration_us: 0, tracks: [track("subtitles", cues)], markers: [] };
  const spoken = [-1, 0, 699_999, 700_000, 5_000_000].map((at) => {
    const clip = cueClip("k", { start_us: 0, end_us: 3_000_000, text: "раз два три", words: timed("раз два три", 0, 700_000) });
    return { clip, source_us: at, index: spokenIndex(clip, at) };
  });
  return { styles, layouts, srt: { tracks: srtTimeline.tracks, text: toSrt(srtTimeline) }, spoken };
}

describe("parity with the render", () => {
  it("lays cues out inside the safe area", () => {
    const style = normalizeStyle({});
    const layout = layoutCue("Москва была основана\nв 1147 году.", style, 1920, 1080, fakeMeasure)!;
    expect(layout.fontPx).toBe(59);
    expect(layout.lines).toHaveLength(2);
    expect(layout.lines[1]!.baseline).toBeLessThan(1080 - 0.07 * 1080);
    expect(layout.lines[0]!.words.map((w) => w.text)).toEqual(["Москва", "была", "основана"]);
    const long = layoutCue("x".repeat(200), style, 1920, 1080, fakeMeasure)!;
    expect(long.lines[0]!.width).toBeLessThanOrEqual(1920 * 0.9);
  });

  it("writes SRT", () => {
    expect(build().srt.text).toBe("1\n00:00:00,500 --> 00:00:02,000\nПервая\nреплика\n\n2\n01:01:01,235 --> 01:01:03,001\nЧас спустя\n\n");
  });

  it("bundles the same fonts as the render", () => {
    for (const name of ["PTSans-Bold.ttf", "PTSerif-Bold.ttf"]) {
      const app = readFileSync(new URL(`../assets/fonts/${name}`, import.meta.url));
      const engine = readFileSync(new URL(`../../../engine/storycut_engine/render/fonts/${name}`, import.meta.url));
      expect(app.equals(engine)).toBe(true);
    }
  });

  it("matches the fixture the engine tests use", () => {
    const data = JSON.parse(JSON.stringify(build()));
    if (process.env.UPDATE_SUBTITLE_PARITY) writeFileSync(FIXTURE, `${JSON.stringify(data, null, 1)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf-8"))).toEqual(data);
  });
});

describe("subtitles follow the voice (ADR 0123)", () => {
  const voiceTrack = (p: Project) => p.timeline.tracks.find((t) => t.kind === "voice")!;
  const cues = (tl: Timeline) => subtitleTrack(tl)!.clips;
  const withVoice = (p: Project, change: (c: Clip) => Clip): Timeline => ({
    ...p.timeline,
    tracks: p.timeline.tracks.map((t) => (t.kind === "voice" ? { ...t, clips: t.clips.map((c) => (c.id === "v1" ? change(c) : c)) } : t)),
  });
  const made = () => {
    const p = project([audioClip("v1", "a1", 1_000_000, 0, 3_000_000), audioClip("v2", "a2", 5_000_000, 0, 2_000_000)]);
    return { ...p, timeline: generateSubtitles(p)!.timeline };
  };

  it("binds each cue to its voice clip", () => {
    const p = made();
    expect(cues(p.timeline).every((c) => linkOf(c))).toBe(true);
    expect(syncSubtitles(p, p.timeline)).toBe(p.timeline);
  });

  it("moves cues with their voice clip", () => {
    const p = made();
    const before = cues(p.timeline).filter((c) => linkOf(c)!.clip === "v1");
    const moved = syncSubtitles(p, withVoice(p, (c) => ({ ...c, start_us: c.start_us + 500_000 })));
    const after = cues(moved).filter((c) => linkOf(c)!.clip === "v1");
    expect(after.map((c) => c.start_us)).toEqual(before.map((c) => c.start_us + 500_000));
  });

  it("remakes cues from the new words after re-voicing", () => {
    const p = made();
    const script = structuredClone(p.script) as { chapters: { paragraphs: { audio: { segments: { asset_id: string; text: string; words: unknown }[] } }[] }[] };
    const seg = script.chapters[0]!.paragraphs[0]!.audio.segments[0]!;
    seg.asset_id = "a9";
    seg.text = "Новый текст.";
    seg.words = timed("Новый текст.", 0, 1_000_000);
    const next = { ...p, script } as unknown as Project;
    const tl = syncSubtitles(next, withVoice(next, (c) => ({ ...c, asset_id: "a9", out_us: 2_000_000 })));
    const own = cues(tl).filter((c) => linkOf(c)!.clip === "v1");
    expect(own.map((c) => subtitleParams(c).text.replace("\n", " "))).toEqual(["Новый текст."]);
    expect(own[0]!.start_us).toBe(1_000_000);
  });

  it("drops cues of a removed voice clip and follows speed", () => {
    const p = made();
    const gone = { ...p.timeline, tracks: p.timeline.tracks.map((t) => (t.kind === "voice" ? { ...t, clips: t.clips.filter((c) => c.id !== "v1") } : t)) };
    expect(cues(syncSubtitles(p, gone)).some((c) => linkOf(c)?.clip === "v1")).toBe(false);
    const fast = syncSubtitles(p, withVoice(p, (c) => ({ ...c, speed: 2 })));
    const last = cues(fast).filter((c) => linkOf(c)!.clip === "v1").at(-1)!;
    expect(last.start_us).toBeLessThan(1_000_000 + 1_500_000);
    expect(linkOf(last)!.key).toContain("|2|");
    expect(voiceTrack(p).clips.length).toBe(2);
  });
});
