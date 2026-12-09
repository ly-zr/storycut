import { describe, expect, it } from "vitest";
import {
  ACUTE,
  applyPronunciation,
  canStress,
  entryOf,
  mergedDictionary,
  normalizeStress,
  stressIndex,
  stripStress,
  tokens,
  withEntry,
  withStress,
} from "./pronunciation";

const zamok1 = `за${ACUTE}мок`;
const zamok2 = `замо${ACUTE}к`;

describe("stress marks", () => {
  it("turn + before a vowel into the accent after it", () => {
    expect(normalizeStress("з+амок")).toBe(zamok1);
    expect(normalizeStress("замо+к")).toBe("замо+к");
    expect(normalizeStress("2+2 и +а")).toBe(`2+2 и а${ACUTE}`);
    expect(normalizeStress(`за${ACUTE}${ACUTE}мок`)).toBe(zamok1);
  });

  it("are found, moved and removed by letter index", () => {
    expect(stressIndex(zamok1)).toBe(1);
    expect(stressIndex("з+амок")).toBe(1);
    expect(stressIndex("замок")).toBe(-1);
    expect(withStress(zamok1, 3)).toBe(zamok2);
    expect(withStress(zamok1, -1)).toBe("замок");
    expect(withStress("замок", 0)).toBe("замок"); // a consonant takes no stress
    expect(stripStress(zamok2)).toBe("замок");
    expect(canStress("дом")).toBe(false);
    expect(canStress("замок")).toBe(true);
  });
});

describe("applyPronunciation", () => {
  it("replaces whole words and phrases, longest first", () => {
    const dict = { "Людовик XIV": "Людовик Четырнадцатый", XIV: "четырнадцать", пар: "ПАР" };
    expect(applyPronunciation("Людовик XIV и XIV век. Паром.", dict)).toBe("Людовик Четырнадцатый и четырнадцать век. Паром.");
  });

  it("matches lowercase keys in any case and keeps the capital", () => {
    expect(applyPronunciation("Замок стоял. Старый замок.", { замок: "з+амок" })).toBe(`За${ACUTE}мок стоял. Старый ${zamok1}.`);
  });

  it("matches keys with capitals exactly", () => {
    expect(applyPronunciation("Рим и рим", { Рим: "Р+им" })).toBe(`Ри${ACUTE}м и рим`);
  });

  it("does not replace inside a replacement", () => {
    expect(applyPronunciation("XIV", { XIV: "четырнадцать 1", "1": "один" })).toBe("четырнадцать 1");
  });

  it("does not treat a stressed word as a word boundary", () => {
    expect(applyPronunciation(zamok1, { за: "ЗА" })).toBe(zamok1);
  });
});

describe("dictionaries", () => {
  it("merge with the narrower level winning, whatever the key's case", () => {
    const merged = mergedDictionary({ Замок: "a" }, { замок: "b" }, undefined, { "Людовик XIV": "c" });
    expect(merged).toEqual({ замок: "b", "Людовик XIV": "c" });
  });

  it("store entries with normalized stress and drop empty or unchanged ones", () => {
    let dict = withEntry({}, " замок ", "з+амок");
    expect(dict).toEqual({ замок: zamok1 });
    expect(entryOf(dict, "Замок")).toBe(zamok1);
    dict = withEntry(dict, "Замок", "замок");
    expect(dict).toEqual({});
    expect(withEntry({ a: "b" }, "a", null)).toEqual({});
  });
});

describe("tokens", () => {
  it("split text into words and the rest", () => {
    expect(tokens("Северо-западный замок, 1453.")).toEqual([
      { text: "Северо-западный", word: true },
      { text: " ", word: false },
      { text: "замок", word: true },
      { text: ", ", word: false },
      { text: "1453", word: false },
      { text: ".", word: false },
    ]);
  });
});
