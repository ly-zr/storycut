import { describe, expect, it } from "vitest";
import { fieldCounts, insertTemplates2, leafYears, numberIn, pairs, shareOf } from "./inserts2";
import { TEMPLATES } from "../graphics";
import { defaultParams } from "../defaults";

describe("script inserts, second batch (ADR 0107)", () => {
  it("are registered", () => {
    for (const tpl of insertTemplates2) expect(TEMPLATES[tpl.id]).toBe(tpl);
  });
  it("reads label — value lines", () => {
    expect(pairs("1453 — Fall\nplain\nRepublic - 509 BC")).toEqual([
      { label: "1453", value: "Fall" },
      { label: "plain", value: "" },
      { label: "Republic", value: "509 BC" },
    ]);
  });
  it("leafs through at most twelve years, ending on the last", () => {
    expect(leafYears(1914, 1918)).toEqual([1914, 1915, 1916, 1917, 1918]);
    const long = leafYears(1000, 2000);
    expect(long.length).toBeLessThanOrEqual(12);
    expect(long[long.length - 1]).toBe(2000);
    expect(leafYears(1918, 1914)[4]).toBe(1914);
    expect(numberIn("44 BC", 0)).toBe(44);
  });
  it("counts icons and shares", () => {
    expect(fieldCounts(100, 12)).toEqual({ icons: 100, marked: 12 });
    expect(fieldCounts(5000, 10).icons).toBe(100);
    expect(shareOf("70%")).toBe(70);
    expect(shareOf("3 of 4")).toBe(75);
    expect(shareOf("0.5")).toBe(50);
  });
  it("has texts in every language", () => {
    for (const lang of ["en", "ru", "es", "de"] as const)
      for (const tpl of insertTemplates2) expect(Object.values(defaultParams(tpl.id, lang)).some(Boolean)).toBe(true);
  });
});
