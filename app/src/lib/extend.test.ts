import { describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { applyExtension, middleChapters, needsExtension, planExtension, shortfall } from "./extend";
import { scriptOf } from "./wizard";

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

function project(chapterWords: number[], voicedS: number, minutes = 10): Project {
  const total = chapterWords.reduce((a, b) => a + b, 0);
  return {
    language: "ru",
    title: "T",
    voices: {},
    brief: { narration: { duration_min: minutes, pace: "medium", words_per_minute: 120 } },
    script: {
      chapters: chapterWords.map((w, c) => ({
        id: `c${c}`,
        title: `Ch ${c}`,
        beats: [],
        paragraphs: [0, 1, 2].map((k) => {
          const text = words(Math.round(w / 3));
          const us = Math.round(((w / 3) / total) * voicedS * 1_000_000);
          return { id: `c${c}p${k}`, text, stale: false, audio: { source_text: text, voice_key: "k", segments: [{ id: "s", text, asset_id: "a", duration_us: us, pause_after_us: 0 }] } };
        }),
      })),
    },
  } as unknown as Project;
}

describe("extend to duration", () => {
  it("measures the shortfall of a finished voice-over", () => {
    const p = project([300, 300, 300], 454);
    const gap = shortfall(p);
    expect(gap.complete).toBe(true);
    expect(Math.round(gap.missingS)).toBe(146);
    expect(needsExtension(gap)).toBe(true);
    expect(needsExtension(shortfall(project([300, 300, 300], 595)))).toBe(false);
  });

  it("grows the middle chapters for a small shortfall and keeps the finale", () => {
    const p = project([300, 300, 300, 300], 540);
    const plan = planExtension(p);
    expect(plan.mode).toBe("paragraphs");
    expect(plan.missingWords).toBe(120);
    const ids = plan.steps.map((s) => (s.kind === "paragraphs" ? s.chapterIndex : -1));
    expect(ids).toEqual([1, 2]);
    expect(middleChapters(scriptOf(p).chapters)).toEqual([1, 2]);
  });

  it("inserts new chapters between existing ones for a large shortfall", () => {
    const p = project([300, 300, 300], 360);
    const plan = planExtension(p);
    expect(plan.mode).toBe("chapters");
    for (const step of plan.steps) expect(step.kind === "chapter" && step.afterChapterIndex < 2).toBe(true);
    const out = applyExtension(p, plan.steps[0]!, { paragraphs: ["Новый абзац."], title: "Новая", beats: [] });
    const chapters = scriptOf(out.project).chapters;
    expect(chapters).toHaveLength(4);
    expect(chapters.at(-1)!.id).toBe("c2");
    expect(out.paragraphIds).toHaveLength(1);
  });

  it("puts new paragraphs inside a chapter, after the planned paragraph", () => {
    const p = project([300, 300, 300], 540);
    const out = applyExtension(p, { kind: "paragraphs", chapterId: "c1", chapterIndex: 1, afterParagraphId: "c1p0", count: 1, words: 90 }, { paragraphs: ["A.", "B."] });
    const ids = scriptOf(out.project).chapters[1]!.paragraphs.map((x) => x.id);
    expect(ids[0]).toBe("c1p0");
    expect(ids.slice(1, 3)).toEqual(out.paragraphIds);
  });
});
