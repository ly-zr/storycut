import { describe, expect, it } from "vitest";
import { STYLE_TAIL } from "../web/pipeline/images";
import { manualPrompt } from "./manualAi";
import { bibleOf, bibleStyle, charactersIn, scenePaint, styleOrDefault, type StyleBible } from "./styleBible";

const napoleon = {
  id: "n1",
  name: "Наполеон",
  aliases: "Bonaparte, император",
  appearance: "short man, grey greatcoat, bicorne hat",
  reference: "media/napoleon.png",
  seed: 42,
};
const bible: StyleBible = {
  technique: " oil painting, ",
  era: "Europe, 1805",
  palette: "",
  negative: "wristwatches, plastic",
  characters: [napoleon, { id: "j", name: "Josephine", aliases: "", appearance: "elegant woman, empire dress", reference: null, seed: null }],
};

describe("style bible", () => {
  it("reads older projects and drops broken characters", () => {
    expect(bibleOf({ style_bible: {} })).toEqual({ technique: "", era: "", palette: "", negative: "", characters: [] });
    expect(bibleOf({ style_bible: { characters: [{ name: "x" }, napoleon] } }).characters).toEqual([napoleon]);
  });

  it("joins the look and falls back to the default", () => {
    expect(bibleStyle(bible)).toBe("oil painting, Europe, 1805");
    expect(styleOrDefault(bibleOf({ style_bible: {} }))).toBe(STYLE_TAIL);
  });

  it("finds characters by any name, as whole words", () => {
    const scene = { text: "Император вошёл в зал.", visual_description: "", image_prompt: "a palace hall" };
    expect(charactersIn(scene, bible).map((c) => c.id)).toEqual(["n1"]);
    expect(charactersIn({ ...scene, text: "Бонапартизм" }, bible)).toEqual([]);
    expect(charactersIn({ ...scene, text: "the wedding", image_prompt: "Bonaparte and Josephine" }, bible)).toHaveLength(2);
  });

  it("paints a scene with its characters' appearance, picture and seed", () => {
    const paint = scenePaint({ text: "Наполеон в Тюильри", visual_description: "", image_prompt: "a man at a desk." }, bible);
    expect(paint).toEqual({
      prompt: "a man at a desk, Наполеон: short man, grey greatcoat, bicorne hat",
      reference: "media/napoleon.png",
      seed: 42,
    });
    expect(scenePaint({ text: "a field", visual_description: "", image_prompt: "a field" }, bible)).toEqual({
      prompt: "a field",
      reference: null,
      seed: null,
    });
  });

  it("goes into the manual-mode prompt", () => {
    const prompt = manualPrompt({ text: "Josephine", visual_description: "", image_prompt: "a garden" }, bible);
    expect(prompt).toContain("a garden, Josephine: elegant woman, empire dress");
    expect(prompt).toContain("Style: oil painting, Europe, 1805.");
    expect(prompt).toContain("Avoid: wristwatches, plastic.");
  });
});
