import { describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { batches, readerLanguage, readerTranslation, textKey, withReaderTranslations } from "./readerTranslation";

describe("reader translation", () => {
  it("keys a text by its content, ignoring outer spaces", () => {
    expect(textKey(" Город держится. ")).toBe(textKey("Город держится."));
    expect(textKey("a")).not.toBe(textKey("b"));
  });

  it("keeps translations by text and language", () => {
    let p = { reader_translations: {} } as unknown as Project;
    p = withReaderTranslations(p, "en", [["Город держится.", "The city holds."], ["", "x"]]);
    p = withReaderTranslations(p, "ru", [["The city holds.", "Город держится."]]);
    expect(readerTranslation(p, "Город держится.", "en")).toBe("The city holds.");
    expect(readerTranslation(p, "Город держится.", "ru")).toBeUndefined();
    expect(Object.keys(p.reader_translations!)).toHaveLength(2);
  });

  it("splits many texts into jobs of limited size", () => {
    const texts = Array.from({ length: 130 }, () => "слово ".repeat(10));
    const parts = batches(texts);
    expect(parts.map((b) => b.length)).toEqual([60, 60, 10]);
    expect(batches(Array.from({ length: 4 }, () => "x".repeat(9000))).map((b) => b.length)).toEqual([3, 1]);
  });

  it("maps the interface language", () => {
    expect(readerLanguage("ru-RU")).toBe("ru");
    expect(readerLanguage("en")).toBe("en");
  });
});
