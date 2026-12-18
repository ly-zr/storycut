import { describe, expect, it } from "vitest";
import type { Job, MediaCandidate, Paragraph, Project, Scene } from "../engine/types";
import {
  applySceneJob,
  attributionLines,
  buildScenes,
  CHAPTER_GAP_US,
  customSearchRequest,
  moreSearchRequest,
  describeRequests,
  downloadRequest,
  generateRequests,
  markSceneJob,
  narrationLayout,
  nearbyChosen,
  PARAGRAPH_GAP_US,
  paragraphWords,
  retimeScenes,
  scenesOf,
  searchRequests,
  splitRanges,
  spread,
  withScenes,
  type LayoutWord,
} from "./storyboard";
import { SHOT_LENGTHS, shotLengthOf } from "./shotLength";
import { applyJobs, pendingJobIds } from "./wizard";

const KEY = "edge|ru-RU-DmitryNeural|1|paragraph";
const WORD_US = 500_000;

/** A voiced paragraph: every word lasts half a second, timings known. */
function voiced(id: string, text: string): Paragraph {
  const words = text.split(" ");
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: KEY,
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
  };
}

const sentence = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ") + ".";

function project(chapters: { id: string; paragraphs: Paragraph[] }[], scenes: Scene[] = []): Project {
  return {
    title: "Film",
    language: "ru",
    voices: {},
    assets: {},
    brief: { topic: { title: "Topic", summary: "", hook: "", visual_richness: 3 }, narration: { pace: "medium" } },
    script: { chapters: chapters.map((c) => ({ ...c, title: `Chapter ${c.id}`, beats: [] })) },
    scenes,
  } as unknown as Project;
}

const job = (id: string, kind: string, params: Record<string, unknown>, result: Record<string, unknown> | null, status: Job["status"] = "done"): Job =>
  ({ id, kind, status, params, result, error: status === "failed" ? "boom" : null }) as unknown as Job;

const candidate = (id: string, extra: Partial<MediaCandidate> = {}): MediaCandidate => ({
  id,
  provider: "wikimedia",
  kind: "image",
  title: id,
  page_url: `https://commons.wikimedia.org/${id}`,
  thumb_url: "t",
  download_url: "d",
  width: 2560,
  height: 1440,
  duration_us: null,
  author: "Bellini",
  license: "CC-BY-SA-4.0",
  license_url: null,
  attribution: `"${id}" by Bellini, CC-BY-SA-4.0`,
  rank: 0,
  ...extra,
});

describe("narration layout", () => {
  it("spreads time by word length", () => {
    expect(spread(["a", "bbb"], 0, 400)).toEqual([
      [0, 100],
      [100, 400],
    ]);
  });

  it("reads words like the voice-over does", () => {
    expect(paragraphWords("Город [[visual: map]] пал. [[pause:500]] Конец")).toEqual(["Город", "пал.", "Конец"]);
  });

  it("puts paragraphs and chapters one after another", () => {
    const p = project([
      { id: "c1", paragraphs: [voiced("p1", "a b."), voiced("p2", "c d.")] },
      { id: "c2", paragraphs: [voiced("p3", "e f.")] },
    ]);
    const layout = narrationLayout(p);
    expect(layout.estimated).toBe(0);
    expect(layout.words.map((w) => [w.text, w.start_us, w.boundary])).toEqual([
      ["a", 0, 0],
      ["b.", WORD_US, 3],
      ["c", 2 * WORD_US + PARAGRAPH_GAP_US, 0],
      ["d.", 3 * WORD_US + PARAGRAPH_GAP_US, 4],
      ["e", 4 * WORD_US + PARAGRAPH_GAP_US + CHAPTER_GAP_US, 0],
      ["f.", 5 * WORD_US + PARAGRAPH_GAP_US + CHAPTER_GAP_US, 4],
    ]);
    expect(layout.duration_us).toBe(6 * WORD_US + PARAGRAPH_GAP_US + CHAPTER_GAP_US);
  });

  it("estimates times of paragraphs without a current voice-over", () => {
    const p = project([{ id: "c1", paragraphs: [{ id: "p1", text: "one two three", stale: false }] }]);
    const layout = narrationLayout(p);
    expect(layout.estimated).toBe(1);
    // 145 words a minute at the medium pace.
    expect(layout.duration_us).toBe(Math.round((3 * 60_000_000) / 145));
  });
});

describe("splitting into scenes", () => {
  const words = (texts: string[]): LayoutWord[] =>
    texts.map((text, i) => ({
      text,
      start_us: i * WORD_US,
      end_us: (i + 1) * WORD_US,
      chapter_id: "c",
      paragraph_id: "p",
      index: i,
      boundary: i === texts.length - 1 ? 4 : text.endsWith(".") ? 3 : text.endsWith(",") ? 2 : 0,
    }));

  it("cuts at sentence ends between 5 and 8 seconds", () => {
    // Sentences of 12 words = 6 s each.
    const list = words([sentence(12, "a"), sentence(12, "b"), sentence(12, "c")].join(" ").split(" "));
    expect(splitRanges(list)).toEqual([
      [0, 12],
      [12, 24],
      [24, 36],
    ]);
  });

  it("prefers a sentence end over a comma, and a comma over nothing", () => {
    // 20 words (10 s): a comma after 6 s, a sentence end after 7 s.
    const texts = Array.from({ length: 20 }, (_, i) => `w${i}`);
    texts[11] = "w11,";
    texts[13] = "w13.";
    expect(splitRanges(words(texts))[0]).toEqual([0, 14]);
    texts[13] = "w13";
    expect(splitRanges(words(texts))[0]).toEqual([0, 12]);
    // No punctuation at all: the cut lands near 6.5 s.
    texts[11] = "w11";
    expect(splitRanges(words(texts))[0]).toEqual([0, 13]);
  });

  it("makes longer scenes when the narration asks for them", () => {
    // Sentences of 12 words = 6 s: two make a 12 s scene.
    const list = words(Array.from({ length: 6 }, (_, i) => sentence(12, `s${i}`)).join(" ").split(" "));
    expect(splitRanges(list, SHOT_LENGTHS.medium)).toEqual([
      [0, 24],
      [24, 48],
      [48, 72],
    ]);
    expect(splitRanges(list, SHOT_LENGTHS.long)).toEqual([
      [0, 24],
      [24, 48],
      [48, 72],
    ]);
    expect(splitRanges(list)).toHaveLength(6);
    // Unknown values keep 5–8 s.
    expect(shotLengthOf("huge")).toBe("short");
  });

  it("joins a tiny tail to the previous scene", () => {
    // 6 s sentence + 1 s sentence.
    const list = words([sentence(12, "a"), sentence(2, "b")].join(" ").split(" "));
    expect(splitRanges(list)).toEqual([[0, 14]]);
    // 7 s + 6 s + 1 s: the tail joins the second scene (7 s is within the limit).
    const longer = words([sentence(14, "a"), sentence(12, "b"), sentence(2, "c")].join(" ").split(" "));
    expect(splitRanges(longer)).toEqual([
      [0, 14],
      [14, 28],
    ]);
  });

  it("builds scenes that cover the timeline and keeps plans of unchanged scenes", () => {
    const text1 = [sentence(12, "a"), sentence(12, "b")].join(" ");
    const p = project([
      { id: "c1", paragraphs: [voiced("p1", text1)] },
      { id: "c2", paragraphs: [voiced("p2", sentence(10, "c"))] },
    ]);
    const scenes = buildScenes(p);
    expect(scenes.map((s) => [s.chapter_id, s.word_count, s.start_us, s.end_us])).toEqual([
      ["c1", 12, 0, 6_000_000],
      ["c1", 12, 6_000_000, 12_000_000 + CHAPTER_GAP_US],
      ["c2", 10, 12_000_000 + CHAPTER_GAP_US, 17_000_000 + CHAPTER_GAP_US],
    ]);
    expect(scenes[1]!.first_word).toEqual({ paragraph_id: "p1", index: 12 });

    const planned = withScenes(p, () => scenes.map((s, i) => (i === 0 ? { ...s, visual_description: "Walls" } : s)));
    const rebuilt = buildScenes(planned);
    expect(rebuilt[0]!.id).toBe(scenes[0]!.id);
    expect(rebuilt[0]!.visual_description).toBe("Walls");
  });

  it("retimes scenes after a new voice-over and reports edited ones", () => {
    const p1 = voiced("p1", [sentence(12, "a"), sentence(12, "b")].join(" "));
    const p = project([{ id: "c1", paragraphs: [p1] }]);
    const withPlan = withScenes(p, () => buildScenes(p));
    expect(retimeScenes(withPlan).changed).toBe(false);

    // The same text voiced slower: every word is twice as long.
    const slow: Paragraph = {
      ...p1,
      audio: {
        ...p1.audio!,
        segments: p1.audio!.segments.map((s) => ({
          ...s,
          duration_us: s.duration_us * 2,
          words: s.words!.map((w) => ({ ...w, start_us: w.start_us * 2, end_us: w.end_us * 2 })),
        })),
      },
    };
    const revoiced = { ...withPlan, script: { chapters: [{ id: "c1", title: "C", beats: [], paragraphs: [slow] }] } } as Project;
    const retimed = retimeScenes(revoiced);
    expect(retimed.changed).toBe(true);
    expect(retimed.scenes.map((s) => [s.start_us, s.end_us])).toEqual([
      [0, 12_000_000],
      [12_000_000, 24_000_000],
    ]);

    const edited = { ...withPlan, script: { chapters: [{ id: "c1", title: "C", beats: [], paragraphs: [{ ...p1, text: "Changed text." }] }] } } as Project;
    expect(retimeScenes(edited).stale.size).toBe(2);
  });
});

describe("scene jobs", () => {
  const base = () => {
    const p = project([
      { id: "c1", paragraphs: [voiced("p1", [sentence(12, "a"), sentence(12, "b"), sentence(12, "c")].join(" "))] },
      { id: "c2", paragraphs: [voiced("p2", sentence(12, "d"))] },
    ]);
    return withScenes(p, () => buildScenes(p));
  };

  it("plans scenes by chapter with the shot before", () => {
    const p = base();
    const scenes = scenesOf(p);
    const described = withScenes(p, (list) => list.map((s, i) => (i === 0 ? { ...s, visual_description: "Map" } : s)));
    const requests = describeRequests(described, scenes.slice(1));
    expect(requests.map((r) => r.sceneIds)).toEqual([[scenes[1]!.id, scenes[2]!.id], [scenes[3]!.id]]);
    expect(requests[0]!.params).toMatchObject({ language: "ru", chapter_title: "Chapter c1", previous: "Map", title: "Film" });
    expect((requests[0]!.params.scenes as { duration_us: number }[])[0]!.duration_us).toBe(6_000_000);
    expect(requests[1]!.params.previous).toBe("");
  });

  it("applies descriptions and failures", () => {
    const p = base();
    const [s1, s2] = scenesOf(p);
    const marked = markSceneJob(p, [s1!.id, s2!.id], "j1", "describe");
    expect(pendingJobIds(marked)).toEqual(["j1", "j1"]);
    const result = {
      scenes: [{ id: s1!.id, visual_description: "Walls", search_queries: ["walls"], image_prompt: "walls", shot_type: "map", motion: "static" }],
    };
    const next = applySceneJob(marked, job("j1", "storyboard.describe", {}, result))!;
    const [a, b] = scenesOf(next);
    expect([a!.visual_description, a!.shot_type, a!.motion.type, a!.describe_job_id]).toEqual(["Walls", "map", "static", null]);
    expect(b!.describe_error).toBe("no answer for the scene");
    const failed = applyJobs(marked, { j1: job("j1", "storyboard.describe", {}, null, "failed") })!;
    expect(scenesOf(failed)[0]!.describe_error).toBe("boom");
  });

  it("searches in batches, avoids nearby pictures and records assets", () => {
    let p = base();
    p = withScenes(p, (list) => list.map((s, i) => ({ ...s, search_queries: i === 3 ? [] : [`q${i}`] })));
    const scenes = scenesOf(p);
    p = withScenes(p, (list) => list.map((s, i) => (i === 0 ? { ...s, chosen_candidate: "wikimedia:9" } : s)));
    expect(nearbyChosen(scenesOf(p), scenes[1]!)).toEqual(["wikimedia:9"]);

    const [request] = searchRequests(p, scenesOf(p).slice(1), "/proj");
    expect(request!.sceneIds).toEqual([scenes[1]!.id, scenes[2]!.id]); // scene 4 has no queries
    expect((request!.params.scenes as { avoid: string[] }[])[0]!.avoid).toEqual(["wikimedia:9"]);

    p = markSceneJob(p, request!.sceneIds, "m1", "media");
    const file = { candidate_id: "wikimedia:1", path: "media/wikimedia_1.jpg", kind: "image", width: 2560, height: 1440, duration_us: null };
    const result = {
      items: [
        { id: scenes[1]!.id, candidates: [candidate("wikimedia:1"), candidate("wikimedia:2")], chosen: file, error: null },
        { id: scenes[2]!.id, candidates: [], chosen: null, error: "nothing found" },
      ],
    };
    p = applySceneJob(p, job("m1", "media.search", request!.params, result))!;
    const [, s2, s3] = scenesOf(p);
    expect(s2!.chosen_candidate).toBe("wikimedia:1");
    const asset = p.assets[s2!.chosen!] as { path: string; origin: { type: string; license: string } };
    expect([asset.path, asset.origin.type, asset.origin.license]).toEqual(["media/wikimedia_1.jpg", "archive", "CC-BY-SA-4.0"]);
    expect([s3!.media_error, s3!.media_job_id]).toEqual(["nothing found", null]);
    expect(attributionLines(p)).toEqual(['"wikimedia:1" by Bellini, CC-BY-SA-4.0']);

    // A custom search keeps the picture on screen among the candidates.
    const custom = customSearchRequest(p, s2!, "walls", "/proj");
    expect(custom.params).toMatchObject({ download: false, per_scene: 12 });
    p = markSceneJob(p, [s2!.id], "m2", "media");
    p = applySceneJob(p, job("m2", "media.search", custom.params, { items: [{ id: s2!.id, candidates: [candidate("pexels:photo:5", { provider: "pexels" })], chosen: null, error: null }] }))!;
    expect(scenesOf(p)[1]!.candidates.map((c) => c.id)).toEqual(["wikimedia:1", "pexels:photo:5"]);

    // "More" adds the next page after the candidates and leaves out the ones already shown.
    const more = moreSearchRequest(p, scenesOf(p)[1]!, "/proj");
    expect(more.params).toMatchObject({ more: 1, download: false });
    expect((more.params.scenes as { exclude: string[] }[])[0]!.exclude).toEqual(["wikimedia:1", "pexels:photo:5"]);
    p = markSceneJob(p, [s2!.id], "m2b", "media");
    p = applySceneJob(p, job("m2b", "media.search", more.params, { items: [{ id: s2!.id, candidates: [candidate("wikimedia:7")], chosen: null, error: null }] }))!;
    expect(scenesOf(p)[1]!.candidates.map((c) => c.id)).toEqual(["wikimedia:1", "pexels:photo:5", "wikimedia:7"]);
    expect([scenesOf(p)[1]!.search_page, scenesOf(p)[1]!.search_exhausted]).toEqual([1, false]);
    const again = moreSearchRequest(p, scenesOf(p)[1]!, "/proj");
    p = markSceneJob(p, [s2!.id], "m2c", "media");
    p = applySceneJob(p, job("m2c", "media.search", again.params, { items: [{ id: s2!.id, candidates: [], chosen: null, error: "nothing found" }] }))!;
    expect([scenesOf(p)[1]!.search_exhausted, scenesOf(p)[1]!.media_error]).toEqual([true, null]);

    // Picking another candidate downloads it; the same file reuses its asset.
    const pick = downloadRequest(scenesOf(p)[1]!, candidate("pexels:photo:5", { provider: "pexels", license: "Pexels" }), "/proj");
    p = markSceneJob(p, [s2!.id], "m3", "media");
    const downloaded = { candidate_id: "pexels:photo:5", path: "media/pexels_photo_5.jpg", kind: "image", width: 2560, height: 1707, duration_us: null };
    p = applySceneJob(p, job("m3", "media.download", pick.params, downloaded))!;
    const picked = scenesOf(p)[1]!;
    expect(picked.chosen_candidate).toBe("pexels:photo:5");
    expect((p.assets[picked.chosen!] as { origin: { type: string } }).origin.type).toBe("stock");
    const count = Object.keys(p.assets).length;
    p = markSceneJob(p, [scenes[2]!.id], "m4", "media");
    p = applySceneJob(p, job("m4", "media.download", pick.params, downloaded))!;
    expect(Object.keys(p.assets).length).toBe(count);
    expect(scenesOf(p)[2]!.chosen).toBe(picked.chosen);
  });

  it("generates pictures for scenes with prompts and keeps earlier ones as candidates", () => {
    let p = base();
    p = withScenes(p, (list) => list.map((s, i) => ({ ...s, image_prompt: i === 2 ? " " : `Prompt ${i}` })));
    const scenes = scenesOf(p);
    const [request] = generateRequests(scenes.slice(0, 3), "/proj");
    expect(request!.sceneIds).toEqual([scenes[0]!.id, scenes[1]!.id]); // scene 3 has no prompt
    expect(request!.params).toEqual({
      directory: "/proj",
      scenes: [
        { id: scenes[0]!.id, prompt: "Prompt 0" },
        { id: scenes[1]!.id, prompt: "Prompt 1" },
      ],
    });
    const [like] = generateRequests(scenes.slice(0, 1), "/proj", { reference: "media/a.png" });
    expect(like!.params.scenes).toEqual([{ id: scenes[0]!.id, prompt: "Prompt 0", reference: "media/a.png" }]);

    p = withScenes(p, (list) => list.map((s, i) => (i === 0 ? { ...s, candidates: [candidate("wikimedia:1")] } : s)));
    p = markSceneJob(p, request!.sceneIds, "g1", "media");
    const made = candidate("comfyui:abc", {
      provider: "comfyui",
      license: "Generated",
      author: "",
      attribution: "",
      thumb_url: "",
      prompt: "Prompt 0, documentary",
      seed: 42,
      model: "sdxl-lightning",
      path: "media/comfyui_abc.png",
    });
    const file = { candidate_id: "comfyui:abc", path: "media/comfyui_abc.png", kind: "image", width: 1344, height: 768, duration_us: null };
    const result = {
      items: [
        { id: scenes[0]!.id, candidates: [made], chosen: file, error: null },
        { id: scenes[1]!.id, candidates: [], chosen: null, error: "comfyui: bad_response: CUDA out of memory" },
      ],
    };
    p = applySceneJob(p, job("g1", "image.generate", request!.params, result))!;
    const [s1, s2] = scenesOf(p);
    expect(s1!.candidates.map((c) => c.id)).toEqual(["comfyui:abc", "wikimedia:1"]);
    expect([s1!.chosen_candidate, s1!.media_job_id, s1!.media_error]).toEqual(["comfyui:abc", null, null]);
    const asset = p.assets[s1!.chosen!] as { origin: { type: string; seed: number; model: string; license: string } };
    expect(asset.origin).toMatchObject({ type: "generated", seed: 42, model: "sdxl-lightning", license: "Generated" });
    expect([s2!.chosen, s2!.media_error, s2!.media_job_id]).toEqual([null, "comfyui: bad_response: CUDA out of memory", null]);
    // A generated picture needs no attribution.
    expect(attributionLines(p)).toEqual([]);
  });
});
