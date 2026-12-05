import { describe, expect, it } from "vitest";
import en from "./en.json";
import ru from "./ru.json";

function keys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe("translations", () => {
  it("ru and en have the same keys", () => {
    expect(keys(ru).sort()).toEqual(keys(en).sort());
  });
});
