import i18n from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import ru from "../i18n/ru.json";
import { jobMessage, jobTitle } from "./jobText";

beforeAll(async () => {
  await i18n.init({ resources: { ru: { translation: ru }, en: { translation: en } }, lng: "ru", interpolation: { escapeValue: false } });
});

describe("job text", () => {
  it("names a chapter job with its number and the chapter count", () => {
    const job = { kind: "script.chapter", params: { chapter_index: 1, concept: { chapters: [{}, {}, {}] } } };
    expect(jobTitle(job, i18n.getFixedT("ru"))).toBe("Глава сценария 2 из 3");
    expect(jobTitle(job, i18n.getFixedT("en"))).toBe("Script chapter 2 of 3");
  });

  it("falls back to the kind for an unknown job", () => {
    expect(jobTitle({ kind: "x.unknown", params: {} }, i18n.getFixedT("ru"))).toBe("x.unknown");
    expect(jobTitle({ kind: "voice.synthesize", params: {} }, i18n.getFixedT("ru"))).toBe("Озвучка");
  });

  it("translates progress messages and keeps unknown ones", () => {
    const ru = i18n.getFixedT("ru");
    expect(jobMessage("ready", ru)).toBe("готово");
    expect(jobMessage("reading 5 scene(s)", ru)).toBe("читаю 5 сцен");
    expect(jobMessage("2/5 · fragment 1/3", ru)).toBe("2/5 · фрагмент 1 из 3");
    expect(jobMessage("Groq whisper", ru)).toBe("Groq whisper");
    expect(jobMessage("RUAccent: 3 word(s)", ru)).toBe("RUAccent: слов: 3");
  });
});
