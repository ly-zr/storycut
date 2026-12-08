import { describe, expect, it } from "vitest";
import type { Clip, Job, MediaCandidate, Paragraph, Project } from "../engine/types";
import { freeSoundTrack } from "../motion/sound/sound";
import {
  AMBIENCE_LUFS,
  ambienceJobIds,
  ambienceOf,
  ambienceRequests,
  ambienceTrackOf,
  applyAmbienceJob,
  BED_FADE_IN_US,
  BED_TAIL_US,
  bedSpans,
  clearAmbience,
  CROSSFADE_US,
  forgetAmbience,
  gainFor,
  isAutoAmbience,
  markAmbienceJob,
  markSoundJob,
  neededKinds,
  placeAmbience,
  searchRequests,
  soundOf,
  unreadChapters,
} from "./ambience";
import { applyAssembly, assemble, LEAD_IN_US } from "./assembly";
import { clipEnd } from "./compositor";
import { trackValid } from "./edit";
import { markPlanJob } from "./music";
import { buildScenes, scenesOf } from "./storyboard";
import { pendingJobIds, scriptOf } from "./wizard";

const S = 1_000_000;
const WORD_US = 500_000;

function voiced(id: string, count: number): Paragraph {
  const words = Array.from({ length: count }, (_, i) => `w${i}${i % 13 === 12 ? "." : ""}`);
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
          duration_us: count * WORD_US,
          pause_after_us: 0,
          words: words.map((w, i) => ({ text: w, start_us: i * WORD_US, end_us: (i + 1) * WORD_US })),
        },
      ],
    },
  } as unknown as Paragraph;
}

const audio = (id: string, seconds: number) => ({
  id,
  kind: "audio",
  path: `media/${id}.mp3`,
  proxy_path: null,
  width: 0,
  height: 0,
  duration_us: seconds * S,
  origin: { type: "stock", provider: "freesound", url: null, author: "rec", license: "CC0", attribution: null, prompt: null, seed: null, model: null },
});

function makeProject(): Project {
  const base = {
    id: "p1",
    title: "Film",
    language: "ru",
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    voices: {},
    assets: {},
    brief: { topic: { title: "Topic", summary: "", hook: "", visual_richness: 3 }, narration: { pace: "medium", genre: "documentary", style: "dark" } },
    script: {
      chapters: [
        { id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", 13 * 8)] },
        { id: "c2", title: "Two", beats: [], paragraphs: [voiced("p2", 13 * 4)] },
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

function candidate(id: string, seconds: number): MediaCandidate {
  return {
    id,
    provider: "freesound",
    kind: "audio",
    title: `Sound ${id}`,
    page_url: `https://freesound.org/s/${id}/`,
    thumb_url: "",
    download_url: `https://cdn.freesound.org/${id}.mp3`,
    width: 0,
    height: 0,
    duration_us: seconds * S,
    author: "rec",
    license: "CC-BY-4.0",
    license_url: null,
    attribution: `"Sound ${id}" by rec, CC BY 4.0`,
    rank: 0,
    tags: [],
  };
}

function job(id: string, kind: string, params: Record<string, unknown>, result: Record<string, unknown> | null, status = "done"): Job {
  return { id, kind, status, params, result, error: status === "failed" ? "boom" : null } as unknown as Job;
}

const chapterScenes = (project: Project, chapterId: string) => scenesOf(project).filter((s) => s.chapter_id === chapterId);

/** c1 gets rain over its first four scenes, c2 wind over all of it; recordings as given. */
function withBeds(project: Project, sounds: Record<string, [string, number, number | null]>): Project {
  const c1 = chapterScenes(project, "c1");
  const c2 = chapterScenes(project, "c2");
  const beds: Record<string, { from_scene_id: string; to_scene_id: string; kind: string }[]> = {
    c1: [{ from_scene_id: c1[0]!.id, to_scene_id: c1[3]!.id, kind: "rain" }],
    c2: [{ from_scene_id: c2[0]!.id, to_scene_id: c2.at(-1)!.id, kind: "wind" }],
  };
  const assets: Record<string, unknown> = { ...project.assets };
  const ambience: Record<string, unknown> = {};
  for (const [kind, [assetId, seconds, lufs]] of Object.entries(sounds)) {
    assets[assetId] = audio(assetId, seconds);
    ambience[kind] = { candidates: [candidate(`freesound:${assetId}`, seconds)], asset_id: assetId, candidate_id: `freesound:${assetId}`, loudness_lufs: lufs, job_id: null, error: null };
  }
  const chapters = scriptOf(project).chapters.map((c) => ({ ...c, ambience: { beds: beds[c.id] ?? [], checked: true, job_id: null, error: null } }));
  return { ...project, assets: assets as Project["assets"], script: { chapters, ambience } };
}

let counter = 0;
const ids = () => `b${counter++}`;
const beds = (project: Project): Clip[] => ambienceTrackOf(project.timeline)?.clips ?? [];

describe("ambience jobs", () => {
  it("reads the chapters, searches the kinds and applies the recordings", () => {
    let project = makeProject();
    expect(unreadChapters(project).map((c) => c.id)).toEqual(["c1", "c2"]);
    const requests = ambienceRequests(project, unreadChapters(project));
    expect(requests.map((r) => r.chapterIds)).toEqual([["c1"], ["c2"]]);
    expect(requests[0]!.params).toMatchObject({ language: "ru", chapter_title: "One", genre: "documentary" });
    expect((requests[0]!.params.scenes as unknown[]).length).toBe(chapterScenes(project, "c1").length);

    project = markAmbienceJob(project, ["c1"], "j1");
    project = markAmbienceJob(project, ["c2"], "j2");
    expect(unreadChapters(project)).toEqual([]);
    expect(pendingJobIds(project)).toEqual(expect.arrayContaining(["j1", "j2"]));
    const [first] = chapterScenes(project, "c1");
    project = applyAmbienceJob(project, job("j1", "sfx.ambience", {}, { beds: [{ from_scene_id: first!.id, to_scene_id: first!.id, kind: "rain" }, { from_scene_id: "x", to_scene_id: "x", kind: "rocket" }] }))!;
    project = applyAmbienceJob(project, job("j2", "sfx.ambience", {}, null, "failed"))!;
    const [c1, c2] = scriptOf(project).chapters;
    expect(ambienceOf(c1!)).toMatchObject({ checked: true, job_id: null, beds: [{ kind: "rain" }] });
    // A failed reading is not repeated by itself.
    expect(ambienceOf(c2!)).toMatchObject({ checked: true, beds: [], error: "boom" });
    expect(applyAmbienceJob(project, job("j1", "sfx.ambience", {}, { beds: [] }))).toBeNull();

    expect(neededKinds(project)).toEqual(["rain"]);
    const [search] = searchRequests(project, neededKinds(project), "/proj");
    expect(search!.params).toEqual({ directory: "/proj", kinds: [{ kind: "rain", avoid: [] }] });
    project = markSoundJob(project, ["rain"], "j3");
    expect(neededKinds(project)).toEqual([]);
    expect(ambienceJobIds(project)).toEqual(["j3"]);
    // The recordings survive changes made through other parts of the script.
    project = markPlanJob(project, ["c1"], "jp");
    expect(soundOf(project, "rain").job_id).toBe("j3");

    const rain = candidate("freesound:5", 95);
    const file = { candidate_id: rain.id, path: "media/freesound_5.mp3", kind: "audio", width: 0, height: 0, duration_us: 95 * S, loudness_lufs: -30 };
    project = applyAmbienceJob(project, job("j3", "sfx.search", search!.params, { items: [{ kind: "rain", candidates: [rain, candidate("freesound:6", 40)], file, error: null }] }))!;
    const sound = soundOf(project, "rain");
    expect(sound).toMatchObject({ candidate_id: "freesound:5", loudness_lufs: -30, job_id: null, error: null });
    expect(sound.candidates).toHaveLength(2);
    const asset = project.assets[sound.asset_id!] as { kind: string; path: string; origin: { type: string; license: string; attribution: string } };
    expect(asset).toMatchObject({ kind: "audio", path: "media/freesound_5.mp3", origin: { type: "stock", license: "CC-BY-4.0", attribution: '"Sound freesound:5" by rec, CC BY 4.0' } });

    // Another recording is picked by hand.
    project = markSoundJob(project, ["rain"], "j4");
    const other = sound.candidates[1]!;
    const otherFile = { ...file, candidate_id: other.id, path: "media/freesound_6.mp3", duration_us: 40 * S, loudness_lufs: null };
    project = applyAmbienceJob(project, job("j4", "sfx.download", { candidate: other }, otherFile as unknown as Record<string, unknown>))!;
    expect(soundOf(project, "rain")).toMatchObject({ candidate_id: "freesound:6", loudness_lufs: null });

    // A search that found nothing keeps the error, so it is not repeated by itself.
    project = markSoundJob(project, ["wind"], "j5");
    project = applyAmbienceJob(project, job("j5", "sfx.search", {}, { items: [{ kind: "wind", candidates: [], file: null, error: "nothing found" }] }))!;
    expect(soundOf(project, "wind").error).toBe("nothing found");

    const forgotten = forgetAmbience(project);
    expect(scriptOf(forgotten).chapters.every((c) => !ambienceOf(c).checked && !ambienceOf(c).beds.length)).toBe(true);
    expect(scriptOf(forgotten).ambience).toEqual({});
  });
});

describe("placing ambience", () => {
  it("lays quiet beds from the first scene to the last on a track of their own", () => {
    const project = withBeds(makeProject(), { rain: ["r", 120, -30], wind: ["w", 120, null] });
    const spans = bedSpans(project);
    const c1 = chapterScenes(project, "c1");
    expect(spans[0]).toEqual({ kind: "rain", startUs: LEAD_IN_US + c1[0]!.start_us, endUs: LEAD_IN_US + c1[3]!.end_us });
    expect(spans.map((s) => s.kind)).toEqual(["rain", "wind"]);

    const result = placeAmbience(project, project.timeline, ids)!;
    expect(result).toMatchObject({ placed: 2, skipped: 0 });
    const tracks = result.timeline.tracks;
    // The ambience track comes right after the effects track; the graphics sounds keep theirs.
    expect(tracks.map((t) => t.id).slice(5, 7)).toEqual(["track_sfx", "track_ambience"]);
    expect(freeSoundTrack(result.timeline, 0, 10 * S)?.id).toBe("track_sfx");
    const [rain, wind] = ambienceTrackOf(result.timeline)!.clips;
    expect(rain).toMatchObject({ asset_id: "r", start_us: spans[0]!.startUs, in_us: 0, transition_in: null, params: { ambience: { kind: "rain", auto: true } } });
    expect(clipEnd(rain!)).toBe(spans[0]!.endUs + BED_TAIL_US);
    expect(rain!.audio).toMatchObject({ volume_db: AMBIENCE_LUFS + 30, fade_in_us: BED_FADE_IN_US, ducking: true });
    expect(wind!.audio!.volume_db).toBe(gainFor(null));
    expect(trackValid(ambienceTrackOf(result.timeline)!.clips)).toBe(true);
  });

  it("loops a short recording with crossfades", () => {
    const project = withBeds(makeProject(), { rain: ["r", 10, -38] });
    const clips = beds({ ...project, timeline: placeAmbience(project, project.timeline, ids)!.timeline });
    const span = bedSpans(project)[0]!;
    expect(clips.length).toBeGreaterThan(2);
    for (const [i, clip] of clips.entries()) {
      expect(clip.out_us - clip.in_us).toBeLessThanOrEqual(10 * S);
      if (i > 0) {
        expect(clip.transition_in?.duration_us).toBe(CROSSFADE_US);
        expect(clip.start_us).toBe(clipEnd(clips[i - 1]!) - CROSSFADE_US);
        expect(clips[i - 1]!.audio!.fade_out_us).toBe(CROSSFADE_US);
      }
    }
    expect(clipEnd(clips.at(-1)!)).toBe(span.endUs + BED_TAIL_US);
    expect(clips.at(-1)!.audio!.fade_out_us).toBeGreaterThan(0);
    expect(trackValid(clips)).toBe(true);
  });

  it("replaces its own clips, respects the user's and clears on request", () => {
    const project = withBeds(makeProject(), { rain: ["r", 120, -30], wind: ["w", 120, -30] });
    const first = placeAmbience(project, project.timeline, ids)!.timeline;
    const windStart = bedSpans(project)[1]!.startUs;
    const own: Clip = { ...ambienceTrackOf(first)!.clips[1]!, id: "mine", start_us: windStart + S, out_us: 3 * S, transition_in: null, params: {} };
    const manual = { ...first, tracks: first.tracks.map((t) => (t.id === "track_ambience" ? { ...t, clips: [own] } : t)) };
    const again = placeAmbience(project, manual, ids)!;
    expect(again).toMatchObject({ placed: 1, skipped: 1 });
    const clips = ambienceTrackOf(again.timeline)!.clips;
    expect(clips.map((c) => (isAutoAmbience(c) ? "auto" : c.id))).toEqual(["auto", "mine"]);

    const cleared = clearAmbience(again.timeline)!;
    expect(ambienceTrackOf(cleared)!.clips.map((c) => c.id)).toEqual(["mine"]);
    expect(clearAmbience(cleared)).toBeNull();

    const locked = { ...first, tracks: first.tracks.map((t) => ({ ...t, locked: t.id === "track_ambience" })) };
    expect(placeAmbience(project, locked, ids)).toBeNull();
  });

  it("skips beds without a recording and makes no track for nothing", () => {
    const project = withBeds(makeProject(), {});
    const result = placeAmbience(project, project.timeline, ids)!;
    expect(result).toMatchObject({ placed: 0, skipped: 2 });
    expect(result.timeline).toBe(project.timeline);
  });

  it("survives a new assembly", () => {
    const project = withBeds(makeProject(), { rain: ["r", 120, -30] });
    const laid = { ...project, timeline: placeAmbience(project, project.timeline, ids)!.timeline };
    const { timeline } = assemble(laid);
    expect(timeline.tracks.map((t) => t.id)).toEqual(laid.timeline.tracks.map((t) => t.id));
    expect(ambienceTrackOf(timeline)!.clips).toHaveLength(beds(laid).length);
  });
});
