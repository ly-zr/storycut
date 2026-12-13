import { describe, expect, it } from "vitest";
import { NARRATION_OPTIONS, DEFAULT_NARRATION, SHORT_GENRES } from "./wizard";
import { GENRES, genreTheme, longShotUs, musicLine, narrationWithGenre, scriptLines, transitionPools } from "./genres";
import { CHAPTER_POOL, pickTransitions, SOFT_POOL, TRANSITION_TYPES } from "./transitions";

describe("genre templates", () => {
  it("has a template for every genre of the wizard, with known values", () => {
    expect(Object.keys(GENRES).sort()).toEqual([...NARRATION_OPTIONS.genre, ...SHORT_GENRES].sort());
    for (const id of SHORT_GENRES) expect(GENRES[id]!.format).toBe("short");
    for (const id of NARRATION_OPTIONS.genre) expect(GENRES[id]!.format).toBeUndefined();
    for (const g of Object.values(GENRES)) {
      expect(g.structure && g.opening && g.ending && g.music).toBeTruthy();
      expect(genreTheme(g.id)).toBe(g.theme);
      const n = g.narration;
      if (n.style) expect(NARRATION_OPTIONS.style).toContain(n.style);
      if (n.mood) expect(NARRATION_OPTIONS.mood).toContain(n.mood);
      if (n.pace) expect(NARRATION_OPTIONS.pace).toContain(n.pace);
      if (n.audience) expect(NARRATION_OPTIONS.audience).toContain(n.audience);
      for (const pool of [g.transitions.soft, g.transitions.chapter]) {
        for (const name of Object.keys(pool)) expect(["cut", ...TRANSITION_TYPES]).toContain(name);
      }
      // Chapter joints have no cuts, so the no-repeat rule needs enough types.
      expect(Object.keys(g.transitions.chapter).length).toBeGreaterThan(3);
    }
  });

  it("keeps the old transitions for documentaries and unknown genres", () => {
    expect(transitionPools("documentary")).toEqual({ soft: SOFT_POOL, chapter: CHAPTER_POOL });
    expect(transitionPools("custom")).toEqual({ soft: SOFT_POOL, chapter: CHAPTER_POOL });
  });

  it("gives the LLM the genre's structure and music, nothing for an unknown genre", () => {
    expect(scriptLines("top_n")[0]).toMatch(/^- structure: a countdown list/);
    expect(scriptLines("custom")).toEqual([]);
    expect(musicLine("investigation")).toMatch(/^Music for this genre: suspenseful.*\.\n$/);
    expect(musicLine("custom")).toBe("");
  });

  it("fills in the narration defaults and keeps the duration", () => {
    const n = narrationWithGenre({ ...DEFAULT_NARRATION, duration_min: 42 }, "top_n");
    expect(n).toEqual({ genre: "top_n", style: "conversational", mood: "epic", pace: "fast", audience: "general", duration_min: 42, shot_length: "short", media: "video" });
    expect(narrationWithGenre(DEFAULT_NARRATION, "story").shot_length).toBe("long");
    expect(narrationWithGenre(DEFAULT_NARRATION, "custom")).toEqual({ ...DEFAULT_NARRATION, genre: "custom" });
  });

  it("sets the long-shot limit of the pace map", () => {
    expect(longShotUs("top_n")).toBe(8_000_000);
    expect(longShotUs("story")).toBe(12_000_000);
    expect(longShotUs("custom")).toBe(10_000_000);
    // Longer scenes are not long shots: the limit grows with them.
    expect(longShotUs("top_n", "medium")).toBe(14_000_000);
    expect(longShotUs("story", "long")).toBe(17_000_000);
  });

  it("uses the genre's transitions and never repeats within a small set", () => {
    const joints = Array.from({ length: 40 }, () => ({ beforeUs: 7_000_000, afterUs: 7_000_000, chapterBreak: true }));
    const pools = transitionPools("investigation");
    const picks = pickTransitions(joints, (i) => {
      let x = (i * 7919) % 1000;
      return () => ((x = (x * 9301 + 49297) % 233280) / 233280);
    }, pools);
    for (const pick of picks) expect(pick && Object.keys(pools.chapter)).toContain(pick!.type);
    // A pool with one type and no cuts still gives a transition at every joint.
    const one = pickTransitions(joints.slice(0, 5), () => () => 0.5, { soft: SOFT_POOL, chapter: { fadeblack: 1 } });
    expect(one.every((p) => p?.type === "fadeblack")).toBe(true);
  });
});
