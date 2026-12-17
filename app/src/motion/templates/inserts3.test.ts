import { describe, expect, it } from "vitest";
import { frontAt, initials, insertTemplates3, latLon, winner } from "./inserts3";
import { TEMPLATES } from "../graphics";
import { defaultParams } from "../defaults";

describe("script inserts, third batch (ADR 0108)", () => {
  it("are registered", () => {
    for (const tpl of insertTemplates3) expect(TEMPLATES[tpl.id]).toBe(tpl);
  });
  it("reads coordinates", () => {
    expect(latLon("41.9 12.5")).toEqual([41.9, 12.5]);
    expect(latLon("-33.9, 151.2")).toEqual([-33.9, 151.2]);
    expect(latLon("Rome")).toBeNull();
    expect(latLon("120 10")).toBeNull();
  });
  it("makes initials", () => {
    expect(initials("Gaius Julius Caesar")).toBe("GC");
    expect(initials("Цезарь")).toBe("Ц");
    expect(initials("")).toBe("");
  });
  it("moves the front towards the loser", () => {
    expect(frontAt(0, 1)).toBe(0.5);
    expect(frontAt(1, 1)).toBeGreaterThan(0.5);
    expect(frontAt(1, -1)).toBeLessThan(0.5);
    expect(frontAt(1, 0)).toBe(0.5);
    expect(winner("Rome", "Rome", "Carthage")).toBe("a");
    expect(winner("carthage", "Rome", "Carthage")).toBe("b");
    expect(winner("", "Rome", "Carthage")).toBe("");
  });
  it("has texts in every language", () => {
    for (const lang of ["en", "ru", "es", "de"] as const)
      for (const tpl of insertTemplates3) expect(Object.values(defaultParams(tpl.id, lang)).some(Boolean)).toBe(true);
  });
});
