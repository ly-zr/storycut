import { describe, expect, it } from "vitest";
import type { Clip, Job, Paragraph, Project } from "../engine/types";
import { applyAssembly, LEAD_IN_US } from "./assembly";
import { envelopeCorners, envelopeGain } from "./envelope";
import {
  accentCorners,
  accentsOn,
  applyMusicJob,
  clipEnvelope,
  forgetMusic,
  markMomentsJob,
  momentsRequests,
  momentTimes,
  musicJobIds,
  musicOf,
  musicTrackOf,
  PAUSE_BACK_US,
  PAUSE_HOLD_US,
  PAUSE_LEAD_US,
  PAUSE_OUT_US,
  placeMusic,
  setMusicAccents,
  SWELL_DB,
  SWELL_FALL_US,
  SWELL_HOLD_US,
  SWELL_RISE_US,
  unreadMomentChapters,
} from "./music";
import { buildScenes, scenesOf } from "./storyboard";
import { scriptOf } from "./wizard";

const S = 1_000_000;
const WORD_US = 500_000;

function voiced(id: string, words: string[]): Paragraph {
  const text = words.join(" ");
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: "edge|ru-RU-DmitryNeural|1|paragraph",
      segments: [
        {
          id: `${id}s`,
          text,
          asset_id: `a-${id}`,
          duration_us: words.length * WORD_US,
          pause_after_us: 0,
          words: words.map((w, i) => ({ text: w, start_us: i * WORD_US, end_us: (i + 1) * WORD_US })),
        },
      ],
    },
  } as unknown as Paragraph;
}

/** 13-word sentences; `special` puts words at given indexes. */
function words(sentences: number, special: Record<number, string>): string[] {
  const out: string[] = [];
  for (let s = 0; s < sentences; s++) for (let i = 0; i < 13; i++) out.push(`w${s}x${i}${i === 12 ? "." : ""}`);
  for (const [at, word] of Object.entries(special)) out[Number(at)] = out[Number(at)]!.endsWith(".") ? `${word}.` : word;
  return out;
}

function makeProject(): Project {
  const base = {
    id: "p1",
    title: "Film",
    language: "ru",
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    voices: {},
    assets: {
      song: {
        id: "song",
        kind: "audio",
        path: "media/song.mp3",
        proxy_path: null,
        width: 0,
        height: 0,
        duration_us: 300 * S,
        origin: { type: "archive", provider: "wikimedia", url: null, author: null, license: "PD", attribution: "song", prompt: null, seed: null, model: null },
      },
    },
    brief: { topic: { title: "Topic", summary: "", hook: "", visual_richness: 3 }, narration: { pace: "medium", genre: "documentary", style: "dark" } },
    script: {
      chapters: [
        { id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", words(8, { 40: "штурм", 90: "погиб" }))] },
        { id: "c2", title: "Two", beats: [], paragraphs: [voiced("p2", words(2, {}))] },
      ],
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
        params: {},
        clips: [],
      })),
    },
  } as unknown as Project;
  const scenes = buildScenes(base).map((s, i) => ({ ...s, id: `s${i}` }));
  return applyAssembly({ ...base, scenes: scenes as unknown as Record<string, unknown>[] });
}

const sceneWith = (project: Project, word: string) => scenesOf(project).find((s) => s.text.split(/[ .]+/).includes(word))!;

/** Chapter 1 gets its music and the moments at "штурм" (swell) and "погиб" (pause). */
function withMoments(project: Project): Project {
  const chapters = scriptOf(project).chapters.map((c) =>
    c.id === "c1"
      ? {
          ...c,
          music: {
            ...musicOf(c),
            mood: "epic",
            style: "orchestral",
            tracks: [{ asset_id: "song", candidate_id: "wikimedia:song", loudness_lufs: -25 }],
            moments: [
              { scene_id: sceneWith(project, "штурм").id, kind: "swell" as const, anchor: "штурм" },
              { scene_id: sceneWith(project, "погиб").id, kind: "pause" as const, anchor: "погиб" },
            ],
            moments_checked: true,
          },
        }
      : c,
  );
  return { ...project, script: { chapters } };
}

let counter = 0;
const ids = () => `m${counter++}`;
const job = (id: string, result: Record<string, unknown> | null, status = "done") =>
  ({ id, kind: "music.moments", status, params: {}, result, error: null }) as unknown as Job;

describe("music moments", () => {
  it("reads every chapter once and keeps what was found", () => {
    let p = makeProject();
    const unread = unreadMomentChapters(p);
    expect(unread.map((c) => c.id)).toEqual(["c1", "c2"]);
    const requests = momentsRequests(p, unread);
    expect(requests.map((r) => r.chapterIds)).toEqual([["c1"], ["c2"]]);
    expect(requests[0]!.params).toMatchObject({ language: "ru", chapter_title: "One", genre: "documentary" });
    expect((requests[0]!.params.scenes as { id: string }[]).map((s) => s.id)).toEqual(scenesOf(p).filter((s) => s.chapter_id === "c1").map((s) => s.id));
    p = markMomentsJob(p, ["c1"], "j1");
    p = markMomentsJob(p, ["c2"], "j2");
    expect(musicJobIds(p)).toEqual(["j1", "j2"]);
    expect(unreadMomentChapters(p)).toEqual([]);
    p = applyMusicJob(p, job("j1", { moments: [{ scene_id: "s3", kind: "pause", anchor: "погиб" }, { scene_id: "s4", kind: "boom", anchor: "" }] }))!;
    p = applyMusicJob(p, job("j2", null, "failed"))!;
    const [one, two] = scriptOf(p).chapters.map(musicOf);
    expect(one).toMatchObject({ moments: [{ scene_id: "s3", kind: "pause", anchor: "погиб" }], moments_checked: true, moments_job_id: null });
    // A failed reading is not repeated by itself.
    expect(two).toMatchObject({ moments: [], moments_checked: true, moments_job_id: null });
    expect(applyMusicJob(p, job("j1", { moments: [] }))).toBeNull();
    expect(unreadMomentChapters(forgetMusic(p)).map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("finds the moments on the timeline", () => {
    const times = momentTimes(withMoments(makeProject()));
    expect(times).toEqual([
      { chapterId: "c1", kind: "swell", atUs: LEAD_IN_US + 40 * WORD_US },
      { chapterId: "c1", kind: "pause", atUs: LEAD_IN_US + 90 * WORD_US },
    ]);
  });

  it("builds the gain curve: pauses first, moments that meet are left out", () => {
    const peak = 10 ** (SWELL_DB / 20);
    const corners = accentCorners([
      { chapterId: "c", kind: "swell", atUs: 30 * S },
      { chapterId: "c", kind: "pause", atUs: 35 * S },
      { chapterId: "c", kind: "swell", atUs: 80 * S },
      { chapterId: "c", kind: "pause", atUs: 1 * S },
    ]);
    expect(corners).toEqual([
      { at: 35 * S - PAUSE_LEAD_US - PAUSE_OUT_US, gain: 1 },
      { at: 35 * S - PAUSE_LEAD_US, gain: 0 },
      { at: 35 * S + PAUSE_HOLD_US, gain: 0 },
      { at: 35 * S + PAUSE_HOLD_US + PAUSE_BACK_US, gain: 1 },
      { at: 80 * S - SWELL_RISE_US, gain: 1 },
      { at: 80 * S, gain: peak },
      { at: 80 * S + SWELL_HOLD_US, gain: peak },
      { at: 80 * S + SWELL_HOLD_US + SWELL_FALL_US, gain: 1 },
    ]);
    expect(accentCorners([])).toEqual([]);
  });

  it("cuts the curve into a clip's envelope, in source time", () => {
    const corners = [
      { at: 10 * S, gain: 1 },
      { at: 12 * S, gain: 0 },
      { at: 20 * S, gain: 0 },
      { at: 22 * S, gain: 1 },
    ];
    const clip = { start_us: 11 * S, in_us: 5 * S, out_us: 25 * S, speed: 1 } as Clip;
    const points = clipEnvelope(clip, corners);
    expect(points).toEqual([
      { at_us: 5 * S, gain_db: -6.02 },
      { at_us: 6 * S, gain_db: -60 },
      { at_us: 14 * S, gain_db: -60 },
      { at_us: 16 * S, gain_db: 0 },
      { at_us: 25 * S, gain_db: 0 },
    ]);
    // The same gain as the curve wherever the clip plays.
    const shape = envelopeCorners(points, clip.in_us, clip.speed);
    for (const t of [11.5, 13, 21, 21.5, 30]) {
      expect(envelopeGain(shape, t * S - clip.start_us)).toBeCloseTo(envelopeGain(corners, t * S), 3);
    }
    expect(clipEnvelope({ ...clip, start_us: 40 * S } as Clip, corners)).toEqual([]);
  });

  it("lays the music with swells and pauses, unless they are off", () => {
    const project = withMoments(makeProject());
    const laid = placeMusic(project, project.timeline, ids)!;
    const [clip] = musicTrackOf(laid.timeline)!.clips;
    const envelope = clip!.audio!.envelope!;
    const shape = envelopeCorners(envelope, clip!.in_us, clip!.speed);
    const gainAt = (us: number) => envelopeGain(shape, us - clip!.start_us);
    const swell = LEAD_IN_US + 40 * WORD_US;
    const pause = LEAD_IN_US + 90 * WORD_US;
    expect(gainAt(swell - SWELL_RISE_US - S)).toBe(1);
    expect(gainAt(swell)).toBeCloseTo(10 ** (SWELL_DB / 20), 3);
    expect(gainAt(pause)).toBe(0);
    expect(gainAt(pause + PAUSE_HOLD_US + PAUSE_BACK_US + S)).toBe(1);

    expect(accentsOn(musicTrackOf(project.timeline)!)).toBe(true);
    const off = setMusicAccents(project.timeline, false)!;
    expect(accentsOn(musicTrackOf(off)!)).toBe(false);
    const plain = placeMusic(project, off, ids)!;
    expect(musicTrackOf(plain.timeline)!.clips[0]!.audio!.envelope).toBeUndefined();
  });
});
