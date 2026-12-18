import { describe, expect, it } from "vitest";
import { chapterPrompt, fullPrompt, plainChapters, showableRewrites } from "./writing";

const PARAMS = {
  language: "ru",
  topic: { title: "1453" },
  narration: { duration_min: 9 },
  concept: {
    title: "Fall",
    hook: "Walls",
    stakes: "An empire",
    question: "Why did they fall?",
    ring: "The walls today",
    chapters: [{ title: "A", beats: ["a"] }, { title: "B" }, { title: "C" }],
  },
};

describe("script craft", () => {
  it("gives the ring and the open question to the first and last chapters", () => {
    const [first] = chapterPrompt({ ...PARAMS, chapter_index: 0 });
    const [middle] = chapterPrompt({ ...PARAMS, chapter_index: 1 });
    const [last] = chapterPrompt({ ...PARAMS, chapter_index: 2 });
    expect(first).toContain("Stakes (say them within the first 30 seconds): An empire");
    expect(last).toContain("close the ring");
    expect(middle).not.toContain("Ring image");
  });

  it("keeps valid showable rewrites only", () => {
    expect(showableRewrites([{ n: 2, text: "new" }, { n: 9, text: "x" }, { n: 1, text: "a" }], ["a", "b"])).toEqual([{ index: 1, text: "new" }]);
  });

  it("builds the whole-script prompt and splits a pasted script into chapters", () => {
    const [prompt, words] = fullPrompt(PARAMS);
    expect(prompt).toContain("all 3 chapters");
    expect(words).toBe(9 * 145);
    const chapters = plainChapters("# A\nOne.\n\nTwo.\n\nГлава 2\nThree.\n\n**C**\nFour.").chapters;
    expect(chapters.map((c) => c.paragraphs)).toEqual([["One.", "Two."], ["Three."], ["Four."]]);
  });
});
