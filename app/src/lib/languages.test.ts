import { describe, expect, it } from "vitest";
import type { Job, Paragraph, Project, Scene, ScriptChapter } from "../engine/types";
import {
  applyTranslateJob,
  chapterCuts,
  chapterRequest,
  createVersion,
  deleteVersion,
  fitScenes,
  graphicsRequest,
  graphicsWanted,
  mergeGlossary,
  nextChapterToTranslate,
  rescale,
  retranslate,
  splitAtWords,
  switchLanguage,
  titleRequest,
  translationProgress,
  untranslatedGraphics,
  versionLanguages,
  versionsOf,
} from "./languages";
import { framedTimes } from "./retime";
import { buildScenes, paragraphWords, scenesOf } from "./storyboard";
import { applyJob, pendingJobIds, scriptOf } from "./wizard";

const words = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

function makeProject(): Project {
  const paragraph = (id: string, text: string): Paragraph => ({ id, text, stale: false });
  const base = {
    id: "p",
    title: "Падение",
    language: "ru",
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    voices: { narrator: { provider: "edge", voice: "ru-RU-DmitryNeural" } },
    assets: {},
    brief: { narration: { pace: "medium" } },
    facts: [{ id: "f1" }],
    publish: { title: "ru" },
    variants: {},
    script: {
      chapters: [
        {
          id: "c1",
          title: "Штурм",
          beats: ["b"],
          music: { mood: "epic" },
          paragraphs: [paragraph("p1", `${words("a", 20)}. ${words("b", 20)}.`), paragraph("p2", `${words("c", 12)}.`)],
        },
        { id: "c2", title: "Пусто", beats: [], paragraphs: [] },
      ],
    },
    scenes: [],
    timeline: {
      duration_us: 0,
      markers: [],
      tracks: ["main_video", "voice", "subtitles", "music"].map((kind) => ({
        id: `track_${kind}`,
        kind,
        name: "",
        muted: false,
        locked: false,
        hidden: false,
        volume_db: 0,
        clips: [{ id: `${kind}1`, asset_id: "a", start_us: 0, in_us: 0, out_us: 1 }],
      })),
    },
  } as unknown as Project;
  const scenes = buildScenes(base).map((s, i) => ({ ...s, id: `s${i}`, chosen: `img${i}` }));
  return { ...base, scenes: scenes as unknown as Project["scenes"] };
}

const job = (id: string, result: Record<string, unknown> | null, status: Job["status"] = "done"): Job =>
  ({ id, kind: "script.translate", status, result, error: status === "failed" ? "boom" : null, params: {} }) as unknown as Job;

const chapter = (p: Project, id: string): ScriptChapter => scriptOf(p).chapters.find((c) => c.id === id)!;

describe("language versions", () => {
  it("creates a version and swaps the language parts", () => {
    const ru = makeProject();
    const en = createVersion(ru, "en");
    expect(en.language).toBe("en");
    expect(versionLanguages(en)).toEqual(["en", "ru"]);
    expect(en.translation).toMatchObject({ from: "ru", glossary: [], title_done: false });
    expect(en.voices).toEqual({});
    expect(en.facts).toEqual([]);
    // Shared: the storyboard's pictures and the chapter's music and beats.
    expect(scenesOf(en).map((s) => s.chosen)).toEqual(scenesOf(ru).map((s) => s.chosen));
    expect(chapter(en, "c1")).toMatchObject({ title: "Штурм", paragraphs: [], translated: false, music: { mood: "epic" }, beats: ["b"] });
    expect(chapter(en, "c2").translated).toBe(true);
    expect(scenesOf(en).every((s) => s.text === "" && s.word_count === 0)).toBe(true);
    // The voice-over and subtitles are the source's: the translation has none yet.
    const clips = (p: Project, kind: string) => p.timeline.tracks.find((t) => t.kind === kind)!.clips.length;
    expect([clips(en, "voice"), clips(en, "subtitles"), clips(en, "main_video")]).toEqual([0, 0, 1]);

    const back = switchLanguage(en, "ru");
    expect(back).toMatchObject({ language: "ru", title: "Падение", voices: ru.voices, facts: ru.facts, publish: ru.publish, translation: null });
    expect(scriptOf(back).chapters).toEqual(scriptOf(ru).chapters);
    expect(scenesOf(back)).toEqual(scenesOf(ru));
    expect(back.timeline).toBe(ru.timeline);
    expect(Object.keys(back.variants)).toEqual(["en"]);
    // And forth again: the version comes back as it was.
    expect(switchLanguage(back, "en")).toEqual(en);
    expect(() => createVersion(en, "ru")).toThrow();
    expect(() => switchLanguage(en, "de")).toThrow();
    expect(versionsOf(deleteVersion(back, "en"))).toEqual({});
    expect(() => deleteVersion(back, "ru")).toThrow();
  });

  it("cuts paragraphs where scenes begin", () => {
    const scenes = [
      { id: "x", first_word: { paragraph_id: "p1", index: 0 }, word_count: 5 },
      { id: "y", first_word: { paragraph_id: "p1", index: 5 }, word_count: 7 },
      { id: "z", first_word: { paragraph_id: "p2", index: 2 }, word_count: 3 },
    ];
    const cuts = chapterCuts(
      [
        { id: "p1", text: words("a", 10) },
        { id: "p2", text: words("b", 5) },
        { id: "p3", text: "[[pause:500]]" },
      ],
      scenes,
    );
    expect(cuts.map((c) => [c.starts, c.counts, c.scenes])).toEqual([
      [[0, 5], [5, 5], ["x", "y"]],
      [[0, 2], [2, 3], ["y", "z"]],
      [[], [], []],
    ]);
  });

  it("splits text at words, markup going with the word it opens", () => {
    const text = "Он сказал: [[voice:quote:tense]]Вперёд, братья![[/voice]] [[pause:600]] И [[visual: a ship at sea]] пошли.";
    expect(paragraphWords(text)).toEqual(["Он", "сказал:", "Вперёд,", "братья!", "И", "пошли."]);
    expect(splitAtWords(text, [0, 2, 4])).toEqual(["Он сказал:", "[[voice:quote:tense]]Вперёд, братья![[/voice]] [[pause:600]]", "И [[visual: a ship at sea]] пошли."]);
    expect(splitAtWords("a b", [0])).toEqual(["a b"]);
    // A cut past the end cannot be made: the paragraph stays whole.
    expect(splitAtWords("a b", [0, 5])).toEqual(["a b"]);
  });

  it("rescales counts by the largest remainders", () => {
    expect(rescale([5, 5], 12)).toEqual([6, 6]);
    expect(rescale([10, 2, 2], 7)).toEqual([4, 2, 1]);
    expect(rescale([1, 1, 1], 2)).toEqual([1, 1, 0]);
    expect(rescale([3, 0], 4)).toEqual([3, 1]);
    expect(rescale([], 4)).toEqual([]);
  });

  it("translates chapter by chapter and fits the scenes to the translation", () => {
    const ru = makeProject();
    let en = createVersion(ru, "en");
    const next = nextChapterToTranslate(en)!;
    expect(next.id).toBe("c1");
    const request = chapterRequest(en, next)!;
    expect(request).toMatchObject({ source_language: "ru", language: "en", kind: "chapter", context: "Падение", title: "Штурм" });
    const items = request.items as { id: string; parts: string[] }[];
    // Parts of the source join into its paragraphs; each lies within one scene.
    expect(items.map((i) => i.parts.join(" "))).toEqual(scriptOf(ru).chapters[0]!.paragraphs.map((p) => p.text));
    expect(items.flatMap((i) => i.parts).length).toBeGreaterThan(items.length);
    expect(titleRequest(en)).toMatchObject({ kind: "texts", items: [{ id: "title", parts: ["Падение"] }] });

    en = { ...en, script: { chapters: scriptOf(en).chapters.map((c) => (c.id === "c1" ? { ...c, job_id: "j1" } : c)) } };
    expect(pendingJobIds(en)).toContain("j1");
    expect(nextChapterToTranslate(en)).toBeNull();
    // Each part twice as long in the translation; the second paragraph comes back unsplit.
    const translated = items.map((i, k) => ({
      id: i.id,
      parts: k === 0 ? i.parts.map((p) => `${p} ${p}`.toUpperCase()) : [i.parts.join(" ").toUpperCase()],
    }));
    const done = applyJob(en, job("j1", { title: "Assault", items: translated, terms: [{ source: "Штурм", target: "Assault" }] }))!;
    expect(chapter(done, "c1")).toMatchObject({ title: "Assault", translated: true, job_id: null });
    expect(done.translation!.glossary).toEqual([{ source: "Штурм", target: "Assault" }]);
    expect(translationProgress(done)).toEqual({ done: 2, total: 2, failed: 0 });
    expect(nextChapterToTranslate(done)).toBeNull();

    // Every scene has the translated words of its parts, in order, and none is lost.
    const scenes = scenesOf(done);
    expect(scenes.every((s) => s.word_count > 0)).toBe(true);
    const all = chapter(done, "c1").paragraphs.flatMap((p) => paragraphWords(p.text));
    expect(scenes.flatMap((s) => s.text.split(" "))).toEqual(all);
    expect(scenes.map((s) => s.chosen)).toEqual(scenesOf(ru).map((s) => s.chosen));
    const first = scenesOf(ru)[0]!;
    expect(scenes[0]!.word_count).toBe(first.word_count * 2);
    // Fitting again changes nothing.
    expect(fitScenes(done)).toBe(done);

    // An edited paragraph: the scenes follow its new words in proportion.
    const p2 = chapter(done, "c1").paragraphs[1]!;
    const edited = {
      ...done,
      script: {
        chapters: scriptOf(done).chapters.map((c) =>
          c.id === "c1" ? { ...c, paragraphs: c.paragraphs.map((p) => (p.id === p2.id ? { ...p, text: `${p.text} MORE WORDS` } : p)) } : c,
        ),
      },
    } as Project;
    const refit = fitScenes(edited);
    expect(scenesOf(refit).flatMap((s) => s.text.split(" ")).slice(-2)).toEqual(["MORE", "WORDS"]);

    // The source keeps its own scenes.
    const back = switchLanguage(refit, "ru");
    expect(scenesOf(back).map((s) => s.text)).toEqual(scenesOf(ru).map((s) => s.text));
  });

  it("reports failed jobs and translates again", () => {
    let en = createVersion(makeProject(), "en");
    en = { ...en, script: { chapters: scriptOf(en).chapters.map((c) => (c.id === "c1" ? { ...c, job_id: "j1" } : c)) } };
    const failed = applyJob(en, job("j1", null, "failed"))!;
    expect(chapter(failed, "c1")).toMatchObject({ error: "boom", job_id: null, translated: false });
    expect(translationProgress(failed).failed).toBe(1);
    // A failure stops the translation until it is retried.
    expect(nextChapterToTranslate(failed)).toBeNull();
    const again = retranslate(failed, ["c1"]);
    expect(chapter(again, "c1").error).toBeNull();
    expect(nextChapterToTranslate(again)!.id).toBe("c1");

    const titled = applyTranslateJob(
      { ...again, translation: { ...again.translation!, texts_job_id: "t1" } },
      job("t1", { items: [{ id: "title", parts: ["The Fall"] }], terms: [] }),
    )!;
    expect(titled.title).toBe("The Fall");
    expect(titled.translation).toMatchObject({ title_done: true, texts_job_id: null });
    expect(retranslate(titled, null).translation!.title_done).toBe(false);
    // The source's projects know nothing of translation jobs.
    expect(applyTranslateJob(makeProject(), job("j1", {}))).toBeNull();
  });

  it("merges glossary terms, the first translation of a term winning", () => {
    expect(
      mergeGlossary(
        [{ source: "Мехмед", target: "Mehmed" }],
        [
          { source: "мехмед", target: "Mehmet" },
          { source: "Галата", target: "Galata" },
          { source: "галата", target: "Galatа" },
        ],
      ),
    ).toEqual([
      { source: "Мехмед", target: "Mehmed" },
      { source: "Галата", target: "Galata" },
    ]);
  });
});

describe("graphics of a translation", () => {
  const graphic = (id: string, params: Record<string, unknown>) => ({ id, asset_id: null, template_id: "years_later", start_us: 0, in_us: 0, out_us: 4_500_000, speed: 1, params });
  function withGraphics(): Project {
    const p = makeProject();
    const track = { id: "track_graphics", kind: "graphics", name: "", muted: false, locked: false, hidden: false, volume_db: 0 };
    const clips = [graphic("clip_g1", { text: "Год спустя", caption: "Рим" }), graphic("clip_g2", { text: "", caption: "" })];
    return { ...p, timeline: { ...p.timeline, tracks: [{ ...track, clips } as unknown as Project["timeline"]["tracks"][number], ...p.timeline.tracks] } };
  }

  it("marks the texts of graphics and translates them after the chapters", () => {
    let en = createVersion(withGraphics(), "en");
    // The timeline remembers the scene times its graphics and music were laid for.
    expect(Object.keys(framedTimes(en.timeline) ?? {}).length).toBe(scenesOf(en).length);
    expect(untranslatedGraphics(en).map((c) => c.id)).toEqual(["clip_g1"]);
    expect(graphicsWanted(en)).toBe(false); // chapters first
    en = { ...en, script: { chapters: scriptOf(en).chapters.map((c) => ({ ...c, translated: true })) } };
    expect(graphicsWanted(en)).toBe(true);
    const request = graphicsRequest(en)!;
    expect(request.ids).toEqual(["clip_g1"]);
    expect(request.params).toMatchObject({ kind: "texts", source_language: "ru", language: "en", items: [{ id: "clip_g1", parts: ["Год спустя", "Рим"] }] });

    en = { ...en, translation: { ...en.translation!, graphics_job_id: "g1", graphics_ids: request.ids } };
    expect(pendingJobIds(en)).toContain("g1");
    const done = applyJob(en, job("g1", { items: [{ id: "clip_g1", parts: ["A year later", "Rome"] }], terms: [{ source: "Рим", target: "Rome" }] }))!;
    const clip = done.timeline.tracks[0]!.clips[0]!;
    expect(clip.params).toEqual({ text: "A year later", caption: "Rome" });
    expect(untranslatedGraphics(done)).toEqual([]);
    expect(done.translation!.glossary).toContainEqual({ source: "Рим", target: "Rome" });
    expect(graphicsWanted(done)).toBe(false);
  });

  it("keeps the source's texts when the answer leaves a graphic out, and stops on failure", () => {
    let en = createVersion(withGraphics(), "en");
    en = { ...en, script: { chapters: scriptOf(en).chapters.map((c) => ({ ...c, translated: true })) } };
    en = { ...en, translation: { ...en.translation!, graphics_job_id: "g1", graphics_ids: ["clip_g1"] } };
    const failed = applyJob(en, job("g1", null, "failed"))!;
    expect(failed.translation!.graphics_error).toBe("boom");
    expect(graphicsWanted(failed)).toBe(false);
    const empty = applyJob(en, job("g1", { items: [], terms: [] }))!;
    expect(empty.timeline.tracks[0]!.clips[0]!.params).toEqual({ text: "Год спустя", caption: "Рим" });
    expect(untranslatedGraphics(empty)).toEqual([]);
  });
});

// Keeps the Scene import used for readers of the fixtures.
export type { Scene };
