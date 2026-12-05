import { describe, expect, it } from "vitest";
import en from "./en.json";
import ru from "./ru.json";

function keys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

// Plural forms differ by language (ru: one/few/many, en: one/other): compare base keys.
const base = (value: unknown) => [...new Set(keys(value).map((k) => k.replace(/_(zero|one|two|few|many|other)$/, "")))].sort();

describe("translations", () => {
  it("ru and en have the same keys", () => {
    expect(base(ru)).toEqual(base(en));
  });
});
