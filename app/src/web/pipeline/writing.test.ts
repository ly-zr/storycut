import { describe, expect, it } from "vitest";
import cases from "../../../../engine/tests/fixtures/prompt_cases.json";
import { extractPrompt, verifyPrompt, type ExtractedClaim } from "./facts";
import { momentsPrompt, planPrompt } from "./music";
import { ambiencePrompt, spotsPrompt } from "./sfx";
import { suggestPrompt } from "./overlays";
import { describePrompt } from "./storyboard";
import { youtubePrompt } from "./publish";
import { pickPrompt } from "./shorts";
import { translatePrompt } from "./translate";
import {
  chapterPrompt,
  extendPrompt,
  chapterRange,
  strictConcepts,
  conceptsPrompt,
  mergePrompt,
  messages,
  refinePrompt,
  rewritePrompt,
  toTopic,
  topicsPrompt,
  DEFAULT_NARRATION,
} from "./writing";

const builders: Record<string, (p: Record<string, unknown>) => string> = {
  topics: topicsPrompt,
  concepts: conceptsPrompt,
  refine: refinePrompt,
  merge: mergePrompt,
  chapter: (p) => chapterPrompt(p)[0],
  extend: (p) => extendPrompt(p)[0],
  rewrite: rewritePrompt,
  storyboard: describePrompt,
  overlays: suggestPrompt,
  music: planPrompt,
  music_moments: momentsPrompt,
  ambience: ambiencePrompt,
  spots: spotsPrompt,
  facts_extract: extractPrompt,
  facts_verify: (p) => verifyPrompt(String(p.language), p.claims as ExtractedClaim[]),
  translate: translatePrompt,
  youtube: youtubePrompt,
  shorts_pick: pickPrompt,
};

describe("prompts", () => {
  // The fixture is written by the Python engine (engine/tests/prompt_cases.py):
  // both engines must send the same prompts.
  it.each(cases.map((c) => [`${c.kind} ${c.language}`, c] as const))("match Python: %s", (_, c) => {
    const params = { ...c.params, language: c.language } as Record<string, unknown>;
    const prompt = builders[c.kind]!(params);
    expect(messages(c.language, prompt).map((m) => m.content)).toEqual(c.expected);
  });

  it("computes chapter ranges with integer math", () => {
    expect(chapterRange({ ...DEFAULT_NARRATION, duration_min: 60 })).toEqual([19, 20]);
    expect(chapterRange({ ...DEFAULT_NARRATION, duration_min: 10 })).toEqual([3, 5]);
    expect(chapterRange({ ...DEFAULT_NARRATION, duration_min: 13 })).toEqual([4, 6]);
    expect(chapterRange({ ...DEFAULT_NARRATION, duration_min: 30, chapters: 6 })).toEqual([6, 6]);
  });

  it("rejects concepts with too few chapters", () => {
    const concept = (n: number) => ({ title: "A", chapters: Array.from({ length: n }, () => ({ title: "x" })) });
    expect(() => strictConcepts(7, 9)({ concepts: [concept(3)] })).toThrow(/at least 7/);
    expect(strictConcepts(7, 9)({ concepts: [concept(8)] })).toHaveLength(1);
  });

  it("cleans topics", () => {
    expect(toTopic({ title: "T", visual_richness: "9" })).toEqual({
      title: "T",
      summary: "",
      hook: "",
      visual_richness: 5,
    });
    expect(() => toTopic({ summary: "no title" })).toThrow();
  });
});
