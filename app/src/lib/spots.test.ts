import { describe, expect, it } from "vitest";
import type { Clip, Job, MediaCandidate, Paragraph, Project, SpotCue } from "../engine/types";
import { freeSoundTrack } from "../motion/sound/sound";
import { applyAmbienceJob, markSoundJob, searchRequests, soundMapOf } from "./ambience";
import { applyAssembly, LEAD_IN_US } from "./assembly";
import { clipEnd } from "./compositor";
import { trackValid } from "./edit";
import { buildScenes, scenesOf } from "./storyboard";
import {
  applySpotsJob,
  clearSpots,
  DENSITY_RULES,
  densityOf,
  forgetSpots,
  isAutoSpot,
  markSpotsJob,
  MOTION_CLEAR_US,
  neededSpotKinds,
  placeSpots,
  PRE_ROLL_US,
  spotCandidates,
  spotGain,
  spotJobIds,
  spotsOf,
  spotsTrackOf,
  unreadSpotChapters,
  whooshPoints,
  withDensity,
  WHOOSH,
} from "./spots";
import { toClipType } from "./transitions";
import { applyJob, pendingJobIds, scriptOf } from "./wizard";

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
const word = (project: Project, chapterId: string, index: number, n = 1) => chapterScenes(project, chapterId)[index]!.text.split(/\s+/)[n]!;

/** Cues in c1: scene 0 strength 3, scene 1 strength 2, scene 4 strength 2, scene 6 strength 1. */
function withCues(project: Project, sounds: Record<string, [string, number, number | null]> = { cannon: ["a-cannon", 3, -20], bell: ["a-bell", 9, -25], quill: ["a-quill", 2, null], whoosh: ["a-whoosh", 1.5, -18] }): Project {
  const c1 = chapterScenes(project, "c1");
  const cues: SpotCue[] = [
    { scene_id: c1[0]!.id, anchor: word(project, "c1", 0), kind: "cannon", strength: 3 },
    { scene_id: c1[1]!.id, anchor: word(project, "c1", 1), kind: "quill", strength: 2 },
    { scene_id: c1[4]!.id, anchor: word(project, "c1", 4), kind: "bell", strength: 2 },
    { scene_id: c1[6]!.id, anchor: word(project, "c1", 6), kind: "quill", strength: 1 },
  ];
  const assets: Record<string, unknown> = { ...project.assets };
  const spotSounds: Record<string, unknown> = {};
  for (const [kind, [assetId, seconds, lufs]] of Object.entries(sounds)) {
    assets[assetId] = audio(assetId, seconds);
    spotSounds[kind] = { candidates: [candidate(`freesound:${assetId}`, seconds)], asset_id: assetId, candidate_id: `freesound:${assetId}`, loudness_lufs: lufs, job_id: null, error: null };
  }
  const chapters = scriptOf(project).chapters.map((c) => ({ ...c, spots: { cues: c.id === "c1" ? cues : [], checked: true, job_id: null, error: null } }));
  return { ...project, assets: assets as Project["assets"], script: { ...scriptOf(project), chapters, spot_sounds: spotSounds } };
}

/** Lays a main video clip per scene; `types[i]` is the transition into clip i + 1 (0.8 s, centred on the joint). */
function withTransitions(project: Project, types: (string | null)[]): Project {
  const clips = scenesOf(project).map((scene, i) => {
    const type = i > 0 ? types[i - 1] : null;
    const half = type ? 400_000 : 0;
    const outHalf = types[i] ? 400_000 : 0;
    return {
      ...({} as Clip),
      id: `main_${scene.id}`,
      asset_id: "pic",
      start_us: LEAD_IN_US + scene.start_us - half,
      in_us: 0,
      out_us: scene.end_us - scene.start_us + half + outHalf,
      speed: 1,
      transition_in: type ? { type: toClipType(type as never), duration_us: 800_000 } : null,
      params: { scene_ids: [scene.id] },
    } as Clip;
  });
  const tracks = project.timeline.tracks.map((t) => (t.kind === "main_video" ? { ...t, clips } : t));
  return { ...project, timeline: { ...project.timeline, tracks } };
}

let counter = 0;
const ids = () => `x${counter++}`;
const spots = (project: Project): Clip[] => spotsTrackOf(project.timeline)?.clips ?? [];
const laid = (project: Project, density = densityOf(project)) => {
  const p = withDensity(project, density);
  return { ...p, timeline: placeSpots(p, p.timeline, ids)!.timeline };
};

describe("spot effect jobs", () => {
  it("reads the chapters, keeps the cues and searches the kinds the density needs", () => {
    let project = makeProject();
    expect(unreadSpotChapters(project).map((c) => c.id)).toEqual(["c1", "c2"]);
    project = markSpotsJob(project, ["c1"], "j1");
    project = markSpotsJob(project, ["c2"], "j2");
    expect(unreadSpotChapters(project)).toEqual([]);
    expect(pendingJobIds(project)).toEqual(expect.arrayContaining(["j1", "j2"]));
    const [first, second] = chapterScenes(project, "c1");
    const result = {
      spots: [
        { scene_id: first!.id, anchor: "w1", kind: "cannon", strength: 3 },
        { scene_id: second!.id, anchor: "w20", kind: "quill", strength: 9 },
        { scene_id: second!.id, anchor: "x", kind: "whoosh", strength: 3 },
        { scene_id: second!.id, anchor: "x", kind: "laser", strength: 3 },
      ],
    };
    // An ambience job id never matches: the spots apply through applyJob.
    expect(applyAmbienceJob(project, job("j1", "sfx.spots", {}, result))).toBeNull();
    project = applyJob(project, job("j1", "sfx.spots", {}, result))!;
    project = applySpotsJob(project, job("j2", "sfx.spots", {}, null, "failed"))!;
    const [c1, c2] = scriptOf(project).chapters;
    expect(spotsOf(c1!)).toMatchObject({ checked: true, job_id: null });
    expect(spotsOf(c1!).cues.map((c) => [c.kind, c.strength])).toEqual([
      ["cannon", 3],
      ["quill", 3],
    ]);
    expect(spotsOf(c2!)).toMatchObject({ checked: true, cues: [], error: "boom" });

    expect(neededSpotKinds(project)).toEqual(["cannon", "quill"]);
    expect(neededSpotKinds(withDensity(project, "minimal"))).toEqual(["cannon", "quill"]);
    const [search] = searchRequests(project, neededSpotKinds(project), "/proj", "spot_sounds");
    expect(search!.params).toEqual({ directory: "/proj", set: "spots", kinds: [{ kind: "cannon", avoid: [] }, { kind: "quill", avoid: [] }] });
    project = markSoundJob(project, ["cannon", "quill"], "j3", "spot_sounds");
    expect(neededSpotKinds(project)).toEqual([]);
    expect(spotJobIds(project)).toEqual(["j3"]);
    // The ambience does not take a search for the effects.
    expect(applyAmbienceJob(project, job("j3", "sfx.search", search!.params, { items: [] }))).toBeNull();

    const cannon = candidate("freesound:7", 2);
    const file = { candidate_id: cannon.id, path: "media/freesound_7.mp3", kind: "audio", width: 0, height: 0, duration_us: 2 * S, loudness_lufs: -21 };
    project = applyJob(project, job("j3", "sfx.search", search!.params, { items: [{ kind: "cannon", candidates: [cannon], file, error: null }] }))!;
    const sounds = soundMapOf(project, "spot_sounds");
    expect(sounds.cannon).toMatchObject({ candidate_id: "freesound:7", loudness_lufs: -21, job_id: null, error: null });
    expect(sounds.quill).toMatchObject({ job_id: null, error: "no answer for the kind" });
    expect(project.assets[sounds.cannon!.asset_id!]).toMatchObject({ path: "media/freesound_7.mp3" });
    expect(soundMapOf(project, "ambience")).toEqual({});

    project = forgetSpots(project);
    expect(soundMapOf(project, "spot_sounds")).toEqual({});
    expect(unreadSpotChapters(project).map((c) => c.id)).toEqual(["c1", "c2"]);
  });
});

describe("placing spot effects", () => {
  it("lays the cues the density allows, on their words, spaced apart", () => {
    const project = withCues(makeProject());
    const c1 = chapterScenes(project, "c1");
    expect(densityOf(project)).toBe("moderate");
    const all = spotCandidates(withDensity(project, "cinematic"));
    expect(all.map((s) => s.kind)).toEqual(["cannon", "quill", "bell", "quill"]);
    // The effect starts on its anchor word, not on the scene start.
    expect(all[0]!.atUs).toBeGreaterThan(LEAD_IN_US + c1[0]!.start_us);
    expect(spotCandidates(project).map((s) => s.kind)).toEqual(["cannon", "quill", "bell"]);
    expect(spotCandidates(withDensity(project, "minimal")).map((s) => s.kind)).toEqual(["cannon"]);

    const moderate = laid(project, "moderate");
    const clips = spots(moderate);
    // The quill comes 6.5 s after the stronger cannon: closer than the 15 s of "moderate".
    expect(clips.map((c) => c.asset_id)).toEqual(["a-cannon", "a-bell"]);
    expect(clips[0]!.start_us).toBe(all[0]!.atUs - PRE_ROLL_US);
    expect(clips[1]!.start_us - clips[0]!.start_us).toBeGreaterThanOrEqual(DENSITY_RULES.moderate.gapUs);
    expect(clips.every(isAutoSpot)).toBe(true);
    expect(clips[0]).toMatchObject({ asset_id: "a-cannon", out_us: 3 * S, audio: { volume_db: spotGain(-20, { kind: "cannon", strength: 3 }), ducking: false, fade_out_us: 0 } });
    expect(trackValid(clips)).toBe(true);

    const minimal = laid(project, "minimal");
    expect(spots(minimal).map((c) => c.asset_id)).toEqual(["a-cannon"]);
    const cinematic = laid(project, "cinematic");
    expect(spots(cinematic).map((c) => c.asset_id)).toEqual(["a-cannon", "a-quill", "a-bell", "a-quill"]);
    // A short recording is laid whole; a fade-out only when it is cut.
    expect(spots(cinematic)[1]!.audio!.fade_out_us).toBe(0);
    // Laying again replaces the clips laid before.
    const again = { ...moderate, timeline: placeSpots(moderate, moderate.timeline, ids)!.timeline };
    expect(spots(again).length).toBe(clips.length);
  });

  it("brings recordings to the level of their strength", () => {
    expect(spotGain(-30, { kind: "bell", strength: 2 })).toBe(0);
    expect(spotGain(-30, { kind: "bell", strength: 3 })).toBe(3);
    expect(spotGain(-30, { kind: "bell", strength: 1 })).toBe(-3);
    expect(spotGain(-10, { kind: WHOOSH, strength: 3 })).toBe(-23);
    expect(spotGain(null, { kind: "bell", strength: 2 })).toBe(-24);
    expect(spotGain(5, { kind: "bell", strength: 2 })).toBe(-30);
  });

  it("puts whooshes on moving transitions as the density says", () => {
    const base = withCues(makeProject());
    const c1Count = chapterScenes(base, "c1").length;
    // Inside c1: a smooth slide and a fade; between the chapters: a fade to black.
    const types: (string | null)[] = scenesOf(base)
      .slice(1)
      .map((_, i) => (i === 0 ? "smoothleft" : i === 1 ? "fade" : i === c1Count - 1 ? "fadeblack" : null));
    const project = withTransitions(base, types);
    const at = (rule: keyof typeof DENSITY_RULES) => whooshPoints(project, DENSITY_RULES[rule]).length;
    expect(at("minimal")).toBe(0);
    expect(at("moderate")).toBe(1);
    expect(at("cinematic")).toBe(2);
    const [point] = whooshPoints(project, DENSITY_RULES.moderate);
    const clip = project.timeline.tracks.find((t) => t.kind === "main_video")!.clips[1]!;
    expect(point).toMatchObject({ kind: WHOOSH, centred: true, atUs: clip.start_us + 400_000 });
    const slid = withTransitions(base, types.map((t, i) => (i === c1Count - 1 ? "slideleft" : t)));
    expect(whooshPoints(slid, DENSITY_RULES.minimal)).toHaveLength(1);

    const placed = laid(project, "cinematic");
    // The whoosh inside c1 is too close to the quill; the one between the chapters is laid, centred.
    const chapterBreak = whooshPoints(project, DENSITY_RULES.cinematic)[1]!;
    const whooshes = spots(placed).filter((c) => c.asset_id === "a-whoosh");
    expect(whooshes).toHaveLength(1);
    expect(whooshes[0]!.start_us).toBe(chapterBreak.atUs - 750_000);
    expect(whooshes[0]!.audio!.fade_in_us).toBe(300_000);
    expect(point!.atUs).toBeLessThan(chapterBreak.atUs);
  });

  it("keeps clips laid by hand, clears of motion sounds and respects a locked track", () => {
    const project = withCues(makeProject());
    const first = spotCandidates(project)[0]!;
    const placed = laid(project);
    const track = spotsTrackOf(placed.timeline)!;
    // The spot track sits right after the plain effects track and takes no motion sounds.
    const order = placed.timeline.tracks.map((t) => t.id);
    expect(order.indexOf(track.id)).toBe(order.indexOf("track_sfx") + 1);
    expect(freeSoundTrack({ ...placed.timeline, tracks: placed.timeline.tracks.filter((t) => t.kind !== "sfx" || t.id === track.id) }, 0, S)).toBeNull();

    const manual: Clip = { ...spots(placed)[0]!, id: "mine", params: {} };
    const handLaid = { ...placed, timeline: { ...placed.timeline, tracks: placed.timeline.tracks.map((t) => (t.id === track.id ? { ...t, clips: [manual] } : t)) } };
    const result = placeSpots(handLaid, handLaid.timeline, ids)!;
    expect(result.timeline.tracks.find((t) => t.id === track.id)!.clips.map((c) => c.id)).toContain("mine");
    expect(result.skipped).toBeGreaterThan(0);

    // A motion graphic sound right on the word keeps the effect away.
    const sfx = project.timeline.tracks.find((t) => t.id === "track_sfx")!;
    const motion: Clip = { ...manual, id: "m", template_id: "motion_sound", start_us: first.atUs + MOTION_CLEAR_US / 2, params: { link: "g" } };
    const withMotion = { ...project, timeline: { ...project.timeline, tracks: project.timeline.tracks.map((t) => (t === sfx ? { ...t, clips: [motion] } : t)) } };
    expect(spots(laid(withMotion)).some((c) => c.asset_id === "a-cannon")).toBe(false);

    const locked = { ...placed, timeline: { ...placed.timeline, tracks: placed.timeline.tracks.map((t) => (t.id === track.id ? { ...t, locked: true } : t)) } };
    expect(placeSpots(locked, locked.timeline, ids)).toBeNull();

    const cleared = clearSpots(placed.timeline)!;
    expect(spotsTrackOf(cleared)!.clips).toEqual([]);
    expect(clearSpots(cleared)).toBeNull();
    expect(Math.max(...spots(placed).map(clipEnd))).toBeLessThanOrEqual(placed.timeline.duration_us);
  });
});
