import { describe, expect, it } from "vitest";
import type { Paragraph, Project } from "../engine/types";
import { applyAutoStress, applyPronunciation, stressedWord } from "./pronunciation";
import {
  autoStressOn,
  autoStressWords,
  openHomographs,
  scriptWords,
  uncheckedWords,
  withAutoStress,
  withStressAnswer,
  wordsOf,
} from "./stress";
import { spokenText, voiceContext } from "./voice";

const A = "́";

const paragraph = (id: string, text: string, extra: Partial<Paragraph> = {}): Paragraph => ({ id, text, stale: false, ...extra });

const project = (paragraphs: Paragraph[], language = "ru"): Project =>
  ({
    language,
    voices: {},
    pronunciation: {},
    assets: {},
    brief: {},
    script: { chapters: [{ id: "c1", title: "C", beats: [], paragraphs }] },
  }) as unknown as Project;

const voiced = (p: Paragraph): Paragraph => ({
  ...p,
  audio: { source_text: p.text, voice_key: "k", segments: [{ id: "s", text: p.text, asset_id: "a", duration_us: 1, pause_after_us: 0 }] },
});

describe("stress marks on words", () => {
  it("keeps the case of the written word", () => {
    expect(stressedWord("Замок", `за${A}мок`)).toBe(`За${A}мок`);
    expect(stressedWord("ЧЕРНЫЙ", "чёрный")).toBe("ЧЁРНЫЙ");
    expect(stressedWord("Москва", `москва${A}`)).toBe(`Москва${A}`);
    expect(stressedWord("дом", `до${A}мик`)).toBeNull();
  });

  it("marks only words of the table and leaves marked words alone", () => {
    const table = { москва: `москва${A}`, черный: "чёрный", "русско-турецкая": `ру${A}сско-туре${A}цкая` };
    expect(applyAutoStress(`Москва, черный и Русско-турецкая. Мо${A}сква!`, table)).toBe(
      `Москва${A}, чёрный и Ру${A}сско-туре${A}цкая. Мо${A}сква!`,
    );
  });

  it("does not touch words a dictionary replaced", () => {
    const text = applyPronunciation("Замок и Москва", { замок: `замо${A}к` }, { замок: `за${A}мок`, москва: `москва${A}` });
    expect(text).toBe(`Замо${A}к и Москва${A}`);
  });
});

describe("automatic stress in a project", () => {
  it("collects Russian words of the script without markup and marks", () => {
    expect(wordsOf(`[[voice:quote]]Замок[[/voice]] — London, за${A}мок 1812 -черный-`)).toEqual(["замок", "замок", "черный"]);
    const p = project([paragraph("p1", "Москва и замок."), paragraph("p2", "Замок [[pause:300]] стоял.")]);
    expect([...scriptWords(p)]).toEqual(["москва", "и", "замок", "стоял"]);
  });

  it("is on until the user decides, unless the project is voiced already", () => {
    expect(autoStressOn(project([paragraph("p1", "Слово")]))).toBe(true);
    expect(autoStressOn(project([voiced(paragraph("p1", "Слово"))]))).toBe(false);
    expect(autoStressOn(withAutoStress(project([voiced(paragraph("p1", "Слово"))]), true))).toBe(true);
    expect(autoStressOn(project([paragraph("p1", "Word")], "en"))).toBe(false);
  });

  it("keeps the engine's answer for words of the script only", () => {
    let p = project([paragraph("p1", "Москва, замок и абырвалг.")]);
    expect(uncheckedWords(p)).toEqual(["москва", "замок", "и", "абырвалг"]);
    p = withStressAnswer(p, {
      words: { москва: `москва${A}`, и: "и", лишнее: "x" },
      homographs: { замок: [`за${A}мок`, `замо${A}к`] },
      missing: ["абырвалг"],
      source: "ruaccent@b78ae5e",
    });
    expect(p.stress?.ru).toEqual({
      auto: true,
      words: { москва: `москва${A}`, и: "и" },
      homographs: { замок: [`за${A}мок`, `замо${A}к`] },
      missing: ["абырвалг"],
      source: "ruaccent@b78ae5e",
    });
    expect(uncheckedWords(p)).toEqual([]);
    expect(autoStressWords(p)).toEqual({ москва: `москва${A}`, и: "и" });
    expect(autoStressWords(withAutoStress(p, false))).toBeUndefined();
  });

  it("lists homographs no dictionary settles, most frequent first", () => {
    let p = project([
      paragraph("p1", "Замок и стрелки."),
      paragraph("p2", "Замок стоял.", { pronunciation: { стрелки: `стре${A}лки` } }),
      paragraph("p3", "Стрелки и замок."),
    ]);
    p = withStressAnswer(p, { homographs: { замок: ["a", "b"], стрелки: ["c", "d"] } });
    expect(openHomographs(p, {})).toEqual([
      { word: "замок", variants: ["a", "b"], paragraphs: 3 },
      { word: "стрелки", variants: ["c", "d"], paragraphs: 2 },
    ]);
    expect(openHomographs(p, { Замок: `за${A}мок` }).map((h) => h.word)).toEqual(["стрелки"]);
  });

  it("is read by the voice once on", () => {
    const p = withStressAnswer(project([paragraph("p1", "Москва ждала.")]), { words: { москва: `москва${A}`, ждала: `ждала${A}` } });
    const ctx = voiceContext(p, "dir", null);
    expect(spokenText("Москва ждала.", ctx)).toBe(`Москва${A} ждала${A}.`);
    expect(spokenText("Москва ждала.", voiceContext(withAutoStress(p, false), "dir", null))).toBe("Москва ждала.");
  });
});
