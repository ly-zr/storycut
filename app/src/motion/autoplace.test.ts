import { describe, expect, it } from "vitest";
import type { Job, OverlaySuggestion, Paragraph, Project, Scene, Timeline } from "../engine/types";
import { applyAssembly, LEAD_IN_US } from "../lib/assembly";
import { markOverlaysJob, suggestRequests, unreadScenes, forgetSuggestions, SUGGEST_BATCH } from "../lib/overlays";
import { buildScenes, scenesOf } from "../lib/storyboard";
import { applyJobs, pendingJobIds } from "../lib/wizard";
import {
  acceptSuggestions,
  anchorIndex,
  autoGap,
  clearSuggestions,
  DEFAULT_GAP_S,
  listTimes,
  mapNames,
  namedTimes,
  nextMapView,
  pendingSuggestions,
  placeSuggestions,
  setAutoGap,
  suggestionOf,
} from "./autoplace";
import { setGraphicParams } from "./edit";
import { graphicsTrack, TEMPLATES } from "./graphics";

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

/** 13-word sentences; `special` puts words at given indexes of the paragraph. */
function paragraphText(sentences: number, special: Record<number, string>): string {
  const words: string[] = [];
  for (let s = 0; s < sentences; s++) for (let i = 0; i < 13; i++) words.push(`w${s}x${i}${i === 12 ? "." : ""}`);
  for (const [at, word] of Object.entries(special)) words[Number(at)] = words[Number(at)]!.endsWith(".") ? `${word}.` : word;
  return words.join(" ");
}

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
        { id: "c1", title: "One", beats: [], paragraphs: [voiced("p1", paragraphText(8, { 3: "1453-м", 20: "80", 21: "000", 30: "Константинополя", 70: "Цезарь" }))] },
        { id: "c2", title: "Two", beats: [], paragraphs: [voiced("p2", paragraphText(2, {}))] },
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
        clips: [],
      })),
    },
  } as unknown as Project;
  const scenes = buildScenes(base).map((s, i) => ({ ...s, id: `s${i}` }));
  return applyAssembly({ ...base, scenes: scenes as unknown as Record<string, unknown>[] });
}

/** Puts a suggestion into the scene whose text has `word`. */
function suggest(project: Project, word: string, s: Omit<OverlaySuggestion, "id" | "anchor">): Project {
  const scenes = scenesOf(project).map((scene) =>
    scene.text.split(" ").includes(word) ? { ...scene, overlays_checked: true, overlays: [{ id: `ov_${scene.id}`, anchor: word, ...s }] } : scene,
  );
  return { ...project, scenes: scenes as unknown as Record<string, unknown>[] };
}

let counter = 0;
const ids = () => `id${counter++}`;
const graphics = (tl: Timeline) => graphicsTrack(tl)!.clips;
const sfx = (tl: Timeline) => tl.tracks.find((t) => t.kind === "sfx")!.clips;

describe("map views", () => {
  it("takes turns: from above first, then tilted", () => {
    const map = (start_us: number, view: string) => ({ start_us, template_id: "map_route", params: { view } });
    expect(nextMapView([], 0)).toBe("flat");
    expect(nextMapView([map(1, "flat")], 5)).toBe("tilt");
    expect(nextMapView([map(1, "flat"), map(3, "tilt")], 5)).toBe("flat");
    // Only maps before the place count, and other graphics do not.
    expect(nextMapView([map(9, "flat"), { start_us: 2, template_id: "quote", params: {} }], 5)).toBe("flat");
  });
});

describe("list items", () => {
  it("times each item at the words that name it", () => {
    const words = ["Причин", "было", "три:", "пустая", "казна,", "гражданские", "войны", "и", "потеря", "Анатолии"].map((text, i) => ({ text, atUs: 10_000_000 + i * 500_000 }));
    expect(listTimes("Пустая казна\nГражданские войны\n- Потеря Анатолии", words, 10_000_000)).toBe("1.5,2.5,4.0");
    // An item the narrator does not say: the template spreads the items itself.
    expect(listTimes("Пустая казна\nЧума", words, 10_000_000)).toBe("");
  });
});

describe("map places and routes", () => {
  const words = ["Армия", "вышла", "из", "Вильно", "к", "Смоленску,", "а", "потом", "на", "Москву"].map((text, i) => ({ text, atUs: 4_000_000 + i * 500_000 }));
  it("times places at their names, by label or by lookup", () => {
    const names = mapNames("map_places", { places: "Вильно — Вильнюс\nСмоленск\n\nМосква" });
    expect(names).toEqual([["Вильно", "Вильнюс"], ["Смоленск", "Смоленск"], ["Москва", "Москва"]]);
    expect(namedTimes(names, words, 4_000_000)).toBe("1.5,2.5,4.5");
    expect(namedTimes([["Париж"]], words, 4_000_000)).toBe("");
  });
  it("times a route at its name or at a stop after the first", () => {
    const names = mapNames("map_route", { routes: "Наполеон: Вильно > Смоленск > Москва" });
    expect(names[0]).toEqual(["Наполеон", "Смоленск", "Смоленск", "Москва", "Москва"]);
    // The earliest name the narrator says: Smolensk, not the starting point.
    expect(namedTimes(names, words, 4_000_000)).toBe("2.5");
  });
});

describe("anchors", () => {
  it("finds the words of the anchor, in any form", () => {
    expect(anchorIndex(["В", "1453-м", "году"], "1453")).toBe(1);
    expect(anchorIndex(["стены", "Константинополя,", "пали"], "Константинополь")).toBe(1);
    expect(anchorIndex(["Рим", "и", "Рима", "легионы"], "Рима легионы")).toBe(2);
    expect(anchorIndex(["одно", "другое"], "ничего")).toBe(0);
    expect(anchorIndex(["одно", "80", "000", "воинов"], "80 000 воинов")).toBe(1);
  });
});

describe("placing suggestions", () => {
  it("puts graphics at their words, by the rules", () => {
    let p = makeProject();
    p = suggest(p, "1453-м", { kind: "date", template_id: "big_date", params: { date: "1453", caption: "" } });
    p = suggest(p, "80", { kind: "number", template_id: "stat_counter", params: { value: "80 000", caption: "воинов" } });
    p = suggest(p, "Константинополя", { kind: "person", template_id: "lower_third", params: { name: "Мехмед II", role: "султан" } });
    p = suggest(p, "Цезарь", { kind: "quote", template_id: "quote", params: { quote: "Пришёл, увидел, победил", author: "Цезарь" } });
    const result = placeSuggestions(p, p.timeline, ids)!;
    const clips = graphics(result.timeline);
    const at = (word: number) => LEAD_IN_US + word * WORD_US;
    // No gap by default (ADR 0084): the number follows the date, the person comes while the number is still on screen.
    expect(result).toMatchObject({ placed: 3, skipped: 1 });
    expect(clips.map((c) => [c.template_id, c.start_us])).toEqual([
      ["big_date", at(3)],
      ["stat_counter", at(20)],
      ["quote", at(70)],
    ]);
    expect(clips.every((c) => suggestionOf(c)?.pending)).toBe(true);
    expect(clips[2]!.params).toMatchObject({ quote: "Пришёл, увидел, победил", author: "Цезарь" });
    // Each graphic brings its sound.
    expect(sfx(result.timeline)).toHaveLength(3);
  });

  it("puts quotations and dates first", () => {
    let p = makeProject();
    p = suggest(p, "1453-м", { kind: "number", template_id: "stat_counter", params: { value: "1453" } });
    p = suggest(p, "80", { kind: "quote", template_id: "quote", params: { quote: "Q" } });
    const gapped = setAutoGap(p.timeline, 20)!;
    const result = placeSuggestions(p, gapped, ids)!;
    expect(graphics(result.timeline).map((c) => c.template_id)).toEqual(["quote"]);
    // No gap (the default) lets both in.
    expect(autoGap(gapped)).toBe(20);
    expect(autoGap(p.timeline)).toBe(DEFAULT_GAP_S);
    expect(DEFAULT_GAP_S).toBe(0);
    expect(placeSuggestions(p, p.timeline, ids)!.placed).toBe(2);
  });

  it("fills choices with their first option", () => {
    const p = suggest(makeProject(), "1453-м", { kind: "comparison", template_id: "army_compare", params: { title: "T", forces: "A — 1\nB — 2" } });
    const clip = graphics(placeSuggestions(p, p.timeline, ids)!.timeline)[0]!;
    const arm = TEMPLATES.army_compare!.params.find((s) => s.key === "arm")!;
    expect(clip.params.arm).toBe(arm.options![0]);
  });

  it("replaces only suggestions not accepted", () => {
    let p = makeProject();
    p = suggest(p, "1453-м", { kind: "date", template_id: "big_date", params: { date: "1453" } });
    p = suggest(p, "Цезарь", { kind: "quote", template_id: "quote", params: { quote: "Q" } });
    const first = placeSuggestions(p, p.timeline, ids)!.timeline;
    const date = graphics(first).find((c) => c.template_id === "big_date")!;
    const accepted = acceptSuggestions(first, new Set([date.id]))!;
    expect(pendingSuggestions(accepted)).toHaveLength(1);
    const again = placeSuggestions(p, accepted, ids)!;
    // The accepted date stays as it was; the quote is placed anew (with a new sound).
    expect(again.placed).toBe(1);
    expect(graphics(again.timeline).find((c) => c.template_id === "big_date")).toEqual(graphics(accepted).find((c) => c.id === date.id));
    expect(graphics(again.timeline)).toHaveLength(2);
    expect(sfx(again.timeline)).toHaveLength(2);
    // Removing suggestions takes their sounds too.
    const cleared = clearSuggestions(again.timeline)!;
    expect(graphics(cleared).map((c) => c.id)).toEqual([date.id]);
    expect(sfx(cleared)).toHaveLength(1);
    expect(clearSuggestions(cleared)).toBeNull();
  });

  it("accepts a suggestion when its texts are edited", () => {
    const p = suggest(makeProject(), "Цезарь", { kind: "quote", template_id: "quote", params: { quote: "Q" } });
    const tl = placeSuggestions(p, p.timeline, ids)!.timeline;
    const clip = graphics(tl)[0]!;
    const edited = setGraphicParams(tl, clip.id, { quote: "Veni" })!;
    expect(suggestionOf(graphics(edited)[0]!)).toMatchObject({ pending: false, kind: "quote" });
    expect(acceptSuggestions(edited)).toBeNull();
  });

  it("leaves the timeline alone when there is nothing to place", () => {
    const p = makeProject();
    const result = placeSuggestions(p, p.timeline, ids)!;
    expect(result.timeline).toBe(p.timeline);
    expect(result.placed).toBe(0);
  });
});

describe("overlays.suggest jobs", () => {
  const job = (id: string, result: Record<string, unknown> | null, status: Job["status"] = "done"): Job =>
    ({ id, kind: "overlays.suggest", status, params: {}, result, error: status === "failed" ? "boom" : null }) as unknown as Job;

  it("reads the script by chapter and keeps the suggestions in the scenes", () => {
    let p = makeProject();
    const scenes = scenesOf(p);
    const requests = suggestRequests(p, unreadScenes(p));
    expect(requests.map((r) => r.params.chapter_title)).toEqual(["One", "Two"]);
    expect(requests.flatMap((r) => r.sceneIds)).toEqual(scenes.map((s) => s.id));
    expect(requests[0]!.params.scenes).toEqual(
      scenes.filter((s) => s.chapter_id === "c1").map((s) => ({ id: s.id, text: s.text })),
    );
    expect(SUGGEST_BATCH).toBeLessThanOrEqual(40);

    p = markOverlaysJob(p, requests[0]!.sceneIds, "j1");
    p = markOverlaysJob(p, requests[1]!.sceneIds, "j2");
    expect(pendingJobIds(p)).toEqual(expect.arrayContaining(["j1", "j2"]));
    expect(unreadScenes(p)).toHaveLength(0);
    const first = scenes[0]!.id;
    const result = { overlays: [{ scene_id: first, kind: "date", template_id: "big_date", anchor: "1453-м", params: { date: "1453" } }] };
    p = applyJobs(p, { j1: job("j1", result), j2: job("j2", null, "failed") })!;
    const after = scenesOf(p);
    expect(after[0]!.overlays).toEqual([{ id: `ov_${first}`, kind: "date", template_id: "big_date", anchor: "1453-м", params: { date: "1453" } }]);
    expect(after[0]!.overlays_checked).toBe(true);
    expect(after[1]!).toMatchObject({ overlays: [], overlays_checked: true, overlays_job_id: null });
    const failed = after.filter((s) => s.chapter_id === "c2");
    expect(failed.every((s: Scene) => s.overlays_error === "boom" && !s.overlays_checked)).toBe(true);
    // Failed scenes are read again; "read again" forgets everything.
    expect(unreadScenes(p).map((s) => s.id)).toEqual(failed.map((s) => s.id));
    expect(unreadScenes(forgetSuggestions(p))).toHaveLength(after.length);
  });
});
