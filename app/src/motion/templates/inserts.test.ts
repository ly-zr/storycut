import { describe, expect, it } from "vitest";
import { accentWords, countFrom, insertTemplates } from "./inserts";
import { TEMPLATES } from "../graphics";
import { defaultParams } from "../defaults";

describe("script inserts (ADR 0106)", () => {
  it("are registered", () => {
    for (const tpl of insertTemplates) expect(TEMPLATES[tpl.id]).toBe(tpl);
  });
  it("marks the accent word whatever its case and punctuation", () => {
    expect(accentWords("The city would NEVER, be", "never").filter((w) => w.on).map((w) => w.word)).toEqual(["NEVER,"]);
    expect(accentWords("a b", "").some((w) => w.on)).toBe(false);
  });
  it("reads the countdown start", () => {
    expect(countFrom("10 days")).toBe(10);
    expect(countFrom("")).toBe(10);
    expect(countFrom("0")).toBe(1);
    expect(countFrom("5000")).toBe(999);
  });
  it("has texts in every language", () => {
    for (const lang of ["en", "ru", "es", "de"] as const)
      for (const tpl of insertTemplates) expect(Object.values(defaultParams(tpl.id, lang)).some(Boolean)).toBe(true);
  });
});
