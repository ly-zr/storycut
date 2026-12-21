import { describe, expect, it } from "vitest";
import { durationText, youtubeAnswer } from "./publish";

// The same answer as engine/tests/test_publish.py: both engines must clean it alike.
const ANSWER = {
  titles: ["Как пал Константинополь", "как пал константинополь", "Почему?", "1453", ""],
  description: "Первый  абзац\nпродолжается.\n\n\n  Второй <b>абзац</b>.  ",
  tags: ["#византия", "Мехмед II", "a, b", "x".repeat(80)],
  thumbnail_texts: ["Город пал", "Город пал", "1453"],
};

describe("publish.youtube", () => {
  it("cleans the answer like the Python engine", () => {
    expect(youtubeAnswer(ANSWER)).toEqual({
      titles: ["Как пал Константинополь", "Почему?", "1453"],
      description: "Первый абзац продолжается.\n\nВторой bабзац/b.",
      tags: ["византия", "Мехмед II", "a b"],
      thumbnail_texts: ["Город пал", "1453"],
    });
  });

  it("refuses an answer without titles, description or tags", () => {
    expect(() => youtubeAnswer({ ...ANSWER, titles: ["one", "two"] })).toThrow(/titles/);
    expect(() => youtubeAnswer({ ...ANSWER, description: " <> " })).toThrow(/description/);
    expect(() => youtubeAnswer({ ...ANSWER, tags: [] })).toThrow(/tags/);
  });

  it("rounds the length to minutes", () => {
    expect(durationText(20_000_000)).toBe("about 1 minute");
    expect(durationText(90_000_000)).toBe("about 2 minutes");
    expect(durationText(125 * 60_000_000)).toBe("about 125 minutes");
  });
});
