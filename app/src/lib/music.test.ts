import { describe, expect, it } from "vitest";
import type { Clip, Job, MediaCandidate, Project, Timeline } from "../engine/types";
import { clipEnd } from "./compositor";
import { trackValid } from "./edit";
import {
  applyMusicJob,
  chapterSpans,
  clearMusic,
  CROSSFADE_US,
  FADE_IN_US,
  FADE_OUT_US,
  forgetMusic,
  gainFor,
  generateOn,
  generateRequest,
  isAutoMusic,
  markMusicJob,
  markPlanJob,
  MUSIC_LUFS,
  musicOf,
  musicTrackOf,
  placeMusic,
  planRequests,
  searchRequests,
  setChapterMood,
  setMusicGenerate,
  UNKNOWN_GAIN_DB,
  unplannedChapters,
  unsearchedChapters,
} from "./music";
import { libraryAssets } from "./library";
import { attributionLines } from "./storyboard";
import { applyJobs, pendingJobIds, scriptOf } from "./wizard";

const S = 1_000_000;

function candidate(id: string, seconds: number): MediaCandidate {
  return {
    id,
    provider: id.startsWith("incompetech") ? "incompetech" : "wikimedia",
    kind: "audio",
    title: `Piece ${id}`,
    page_url: `https://x/${id}`,
    thumb_url: "",
    download_url: `https://x/${id}.mp3`,
    width: 0,
    height: 0,
    duration_us: seconds * S,
    author: "Musopen",
    license: "PD",
    license_url: null,
    attribution: `"Piece ${id}" by Musopen, PD`,
    rank: 0,
    tags: [],
  };
}

const audio = (id: string, seconds: number) => ({
  id,
  kind: "audio",
  path: `media/${id}.mp3`,
  proxy_path: null,
  width: 0,
  height: 0,
  duration_us: seconds * S,
  origin: { type: "archive", provider: "wikimedia", url: null, author: null, license: "PD", attribution: `music ${id}`, prompt: null, seed: null, model: null },
});

function makeProject(): Project {
  const chapter = (id: string, title: string) => ({ id, title, beats: [], paragraphs: [{ id: `p${id}`, text: `Text   of\n${title}.`, stale: false }] });
  return {
    id: "p",
    title: "Film",
    language: "ru",
    voices: {},
    brief: { topic: { title: "Topic", summary: "", hook: "", visual_richness: 3 }, narration: { pace: "medium", genre: "documentary", style: "dark" } },
    script: { chapters: [chapter("c1", "One"), chapter("c2", "Two"), chapter("c3", "Three")] },
    scenes: [],
    assets: { a1: audio("a1", 300), a2: audio("a2", 150), a3: audio("a3", 5) },
    timeline: {
      duration_us: 600 * S,
      markers: [
        { id: "chapter_c1", at_us: 1 * S, label: "One", kind: "chapter" },
        { id: "chapter_c2", at_us: 200 * S, label: "Two", kind: "chapter" },
        { id: "chapter_c3", at_us: 400 * S, label: "Three", kind: "chapter" },
        { id: "note", at_us: 300 * S, label: "", kind: "note" },
      ],
      tracks: ["main_video", "voice", "music"].map((kind) => ({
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
}

/** Gives chapters their music directly, as finished jobs would. */
function withTracks(project: Project, tracks: Record<string, [string, number | null][]>): Project {
  const chapters = scriptOf(project).chapters.map((c) => ({
    ...c,
    music: {
      ...musicOf(c),
      mood: "epic",
      style: "orchestral",
      candidates: (tracks[c.id] ?? []).map(([a]) => candidate(`wikimedia:${a}`, 100)),
      tracks: (tracks[c.id] ?? []).map(([a, lufs]) => ({ asset_id: a, candidate_id: `wikimedia:${a}`, loudness_lufs: lufs })),
    },
  }));
  return { ...project, script: { chapters } };
}

let counter = 0;
const ids = () => `m${counter++}`;
const music = (tl: Timeline): Clip[] => musicTrackOf(tl)!.clips;

function job(id: string, kind: string, params: Record<string, unknown>, result: Record<string, unknown> | null, status = "done"): Job {
  return { id, kind, status, params, result, error: status === "failed" ? "boom" : null } as unknown as Job;
}

describe("chapter spans", () => {
  it("run from marker to marker; the first starts with the video", () => {
    expect(chapterSpans(makeProject())).toEqual([
      { chapterId: "c1", startUs: 0, endUs: 200 * S },
      { chapterId: "c2", startUs: 200 * S, endUs: 400 * S },
      { chapterId: "c3", startUs: 400 * S, endUs: 600 * S },
    ]);
  });
});

describe("placing music", () => {
  it("lays pieces by chapter with crossfades, fades and levels", () => {
    const project = withTracks(makeProject(), { c1: [["a1", -15]], c2: [["a2", null]] });
    const result = placeMusic(project, project.timeline, ids)!;
    expect(result.placed).toBe(2);
    const clips = music(result.timeline);
    expect(trackValid(clips)).toBe(true);
    const [first, second, third] = clips;
    // Chapter 1 from the start of the video, reaching half a crossfade into chapter 2.
    expect(first!.start_us).toBe(0);
    expect(clipEnd(first!)).toBe(200 * S + CROSSFADE_US / 2);
    expect(first!.audio).toEqual({ volume_db: MUSIC_LUFS + 15, fade_in_us: FADE_IN_US, fade_out_us: CROSSFADE_US, ducking: true });
    // Chapter 2 crossfades in; its 150-s piece is repeated to cover the chapter.
    expect(second!.start_us).toBe(clipEnd(first!) - CROSSFADE_US);
    expect(second!.transition_in?.duration_us).toBe(CROSSFADE_US);
    expect(second!.audio?.fade_in_us).toBe(CROSSFADE_US);
    expect(second!.audio?.volume_db).toBe(UNKNOWN_GAIN_DB);
    expect(second!.out_us).toBe(150 * S);
    expect(third!.asset_id).toBe("a2");
    expect(third!.start_us).toBe(clipEnd(second!) - CROSSFADE_US);
    // Chapter 3 has no music: chapter 2 ends at its border with a fade.
    expect(clipEnd(third!)).toBe(400 * S);
    expect(third!.audio?.fade_out_us).toBe(CROSSFADE_US);
    expect(clips.every(isAutoMusic)).toBe(true);
    expect(clips.map((c) => c.params.music)).toEqual([
      { chapter_id: "c1", auto: true },
      { chapter_id: "c2", auto: true },
      { chapter_id: "c2", auto: true },
    ]);
  });

  it("ends the video with a fade out and skips pieces too short", () => {
    const project = withTracks(makeProject(), { c3: [["a3", -20], ["a1", -20]] });
    const clips = music(placeMusic(project, project.timeline, ids)!.timeline);
    expect(clips.map((c) => c.asset_id)).toEqual(["a1"]);
    expect(clips[0]!.start_us).toBe(400 * S);
    expect(clipEnd(clips[0]!)).toBe(600 * S);
    expect(clips[0]!.audio?.fade_out_us).toBe(FADE_OUT_US);
  });

  it("replaces its own clips and leaves the user's ones and their chapters alone", () => {
    let project = withTracks(makeProject(), { c1: [["a1", -25]], c2: [["a2", -25]], c3: [["a1", -25]] });
    const first = placeMusic(project, project.timeline, ids)!.timeline;
    const own: Clip = { ...music(first).at(-1)!, id: "mine", start_us: 450 * S, out_us: 20 * S, transition_in: null, params: {} };
    const manual = { ...first, tracks: first.tracks.map((t) => (t.kind === "music" ? { ...t, clips: [own] } : t)) };
    project = { ...project, timeline: manual };
    const again = placeMusic(project, manual, ids)!;
    expect(again.placed).toBe(2);
    expect(again.skipped).toBe(1);
    const clips = music(again.timeline);
    expect(clips.some((c) => c.id === "mine")).toBe(true);
    expect(clips.filter((c) => c.params.music && (c.params.music as { chapter_id: string }).chapter_id === "c3")).toEqual([]);
    expect(trackValid(clips)).toBe(true);
    // Removing the music keeps the user's clip.
    expect(music(clearMusic(again.timeline)!).map((c) => c.id)).toEqual(["mine"]);
    expect(clearMusic(clearMusic(again.timeline)!)).toBeNull();
  });

  it("needs an unlocked music track and chapters on the timeline", () => {
    const project = withTracks(makeProject(), { c1: [["a1", -20]] });
    const locked = { ...project.timeline, tracks: project.timeline.tracks.map((t) => ({ ...t, locked: t.kind === "music" })) };
    expect(placeMusic(project, locked, ids)).toBeNull();
    expect(placeMusic(project, { ...project.timeline, markers: [] }, ids)).toBeNull();
  });

  it("evens out the level by loudness", () => {
    expect(gainFor(-15)).toBe(-10);
    expect(gainFor(-31.25)).toBe(6.3);
    expect(gainFor(-80)).toBe(12);
    expect(gainFor(null)).toBe(UNKNOWN_GAIN_DB);
  });
});

describe("music jobs", () => {
  it("plans the moods, searches the pieces and applies them", () => {
    let project = makeProject();
    const [plan] = planRequests(project, unplannedChapters(project));
    expect(plan!.chapterIds).toEqual(["c1", "c2", "c3"]);
    expect(plan!.params).toMatchObject({ language: "ru", genre: "documentary", style: "dark", title: "Film" });
    expect((plan!.params.chapters as { text: string }[])[0]).toEqual({ id: "c1", title: "One", text: "Text of One." });

    project = markPlanJob(project, plan!.chapterIds, "j1");
    expect(pendingJobIds(project)).toEqual(["j1", "j1", "j1"]);
    expect(unplannedChapters(project)).toEqual([]);
    const planned = { chapters: [{ chapter_id: "c1", mood: "calm", style: "orchestral" }, { chapter_id: "c2", mood: "epic", style: "orchestral" }] };
    project = applyJobs(project, { j1: job("j1", "music.plan", plan!.params, planned) })!;
    expect(scriptOf(project).chapters.map((c) => [musicOf(c).mood, musicOf(c).error])).toEqual([
      ["calm", null],
      ["epic", null],
      ["", "no answer for the chapter"],
    ]);

    // Chapter 1 has its music already: chapter 2 avoids it.
    project = withTracks(project, { c1: [["a1", -20]] });
    project = setChapterMood(project, "c2", "epic", "orchestral");
    // Chapter 3 failed: it waits for the next run.
    expect(unsearchedChapters(project).map((c) => c.id)).toEqual(["c2"]);
    const [search] = searchRequests(project, unsearchedChapters(project), "/proj");
    expect(search!.params).toEqual({
      directory: "/proj",
      chapters: [{ id: "c2", mood: "epic", style: "orchestral", duration_us: 200 * S, avoid: ["wikimedia:a1"] }],
    });
    project = markMusicJob(project, ["c2"], "j2");
    const found = candidate("incompetech:war", 200);
    const result = {
      items: [
        {
          id: "c2",
          candidates: [found, candidate("wikimedia:9", 90)],
          tracks: [{ candidate_id: found.id, path: "media/incompetech_war.mp3", kind: "audio", width: 0, height: 0, duration_us: 200 * S, loudness_lufs: -18 }],
          error: null,
        },
      ],
    };
    project = applyMusicJob(project, job("j2", "music.search", search!.params, result))!;
    const c2 = musicOf(scriptOf(project).chapters[1]!);
    expect(c2.job_id).toBeNull();
    expect(c2.candidates.map((c) => c.id)).toEqual(["incompetech:war", "wikimedia:9"]);
    expect(c2.tracks).toHaveLength(1);
    const asset = project.assets[c2.tracks[0]!.asset_id] as { kind: string; path: string; origin: { type: string; attribution: string } };
    expect(asset.kind).toBe("audio");
    expect(asset.path).toBe("media/incompetech_war.mp3");
    expect(asset.origin.type).toBe("stock");
    expect(c2.tracks[0]!.loudness_lufs).toBe(-18);

    // Another piece in the chapter's first slot.
    project = markMusicJob(project, ["c2"], "j3");
    const other = candidate("wikimedia:9", 90);
    const file = { candidate_id: other.id, path: "media/wikimedia_9.mp3", kind: "audio", width: 0, height: 0, duration_us: 90 * S, loudness_lufs: null };
    project = applyMusicJob(project, job("j3", "music.download", { directory: "/proj", candidate: other, slot: 0 }, file))!;
    expect(musicOf(scriptOf(project).chapters[1]!).tracks.map((t) => t.candidate_id)).toEqual(["wikimedia:9"]);
    // A job no chapter waits for changes nothing.
    expect(applyMusicJob(project, job("j3", "music.download", {}, file))).toBeNull();

    // Attribution lists the music that is on the timeline.
    const laid = { ...project, timeline: placeMusic(project, project.timeline, ids)!.timeline };
    expect(attributionLines(laid)).toEqual(["music a1", `"Piece wikimedia:9" by Musopen, PD`]);
  });

  it("reports failures and forgets everything on request", () => {
    let project = markMusicJob(withTracks(makeProject(), {}), ["c1"], "j9");
    project = applyMusicJob(project, job("j9", "music.search", {}, null, "failed"))!;
    expect(musicOf(scriptOf(project).chapters[0]!).error).toBe("boom");
    expect(unsearchedChapters(project).map((c) => c.id)).toEqual(["c2", "c3"]);
    project = forgetMusic(project);
    expect(scriptOf(project).chapters.every((c) => !musicOf(c).mood && !musicOf(c).error)).toBe(true);
  });
});

describe("generated music", () => {
  it("asks for a piece as long as the chapter and makes it the chapter's music", () => {
    let project = withTracks(makeProject(), { c2: [["a2", -20]] });
    const tl = setMusicGenerate(project.timeline, true)!;
    expect(generateOn(musicTrackOf(tl))).toBe(true);
    expect(generateOn(musicTrackOf(project.timeline))).toBe(false);
    expect(generateOn(undefined)).toBe(false);

    const chapter = scriptOf(project).chapters[1]!;
    expect(generateRequest(project, chapter, "/proj", 7)).toEqual({
      directory: "/proj",
      chapter_id: "c2",
      mood: "epic",
      style: "orchestral",
      duration_us: 200 * S,
      seed: 7,
    });

    project = markMusicJob(project, ["c2"], "g1");
    const made: MediaCandidate = {
      ...candidate("ace_step:abc", 206),
      provider: "ace_step",
      page_url: "",
      author: "",
      license: "Generated",
      attribution: "",
      prompt: "orchestra, epic",
      seed: 4242,
      model: "acestep-v15-turbo",
    };
    const file = { candidate_id: made.id, path: "media/ace_step_abc.mp3", kind: "audio", width: 0, height: 0, duration_us: 206 * S, loudness_lufs: -16 };
    project = applyMusicJob(project, job("g1", "music.generate", {}, { candidate: made, file }))!;
    const m = musicOf(scriptOf(project).chapters[1]!);
    expect(m.job_id).toBeNull();
    expect(m.candidates.map((c) => c.id)).toEqual(["ace_step:abc", "wikimedia:a2"]);
    expect(m.tracks.map((t) => [t.candidate_id, t.loudness_lufs])).toEqual([["ace_step:abc", -16]]);
    const asset = project.assets[m.tracks[0]!.asset_id] as { origin: { type: string; prompt: string; seed: number; model: string; url: string | null } };
    expect(asset.origin).toMatchObject({ type: "generated", prompt: "orchestra, epic", seed: 4242, model: "acestep-v15-turbo", url: null });
    // Generated music is in the media library (voice-over is not), and needs no attribution.
    expect(libraryAssets(project, "audio").some((a) => a.path === "media/ace_step_abc.mp3")).toBe(true);
    const laid = { ...project, timeline: placeMusic(project, project.timeline, ids)!.timeline };
    expect(attributionLines(laid)).toEqual([]);

    // A failed generation leaves the music as it was.
    project = markMusicJob(project, ["c2"], "g2");
    project = applyMusicJob(project, job("g2", "music.generate", {}, null, "failed"))!;
    const after = musicOf(scriptOf(project).chapters[1]!);
    expect(after.error).toBe("boom");
    expect(after.tracks.map((t) => t.candidate_id)).toEqual(["ace_step:abc"]);
  });
});
