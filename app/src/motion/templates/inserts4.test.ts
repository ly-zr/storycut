import { describe, expect, it } from "vitest";
import { insertTemplates4, portraitTurn, wipeAt } from "./inserts4";
import { picturesOf, TEMPLATES } from "../graphics";
import { defaultParams } from "../defaults";
import { coverRect, pictureOf, settlePictures } from "../pictures";
import type { Clip } from "../../engine/types";
import { fillPictures } from "../autoplace";

describe("script inserts over a picture (ADR 0110)", () => {
  it("are registered and take a picture", () => {
    for (const tpl of insertTemplates4) {
      expect(TEMPLATES[tpl.id]).toBe(tpl);
      expect(tpl.params.some((p) => p.kind === "picture")).toBe(true);
    }
  });
  it("wipes from then to now, slowly in the middle", () => {
    expect(wipeAt(0, 1, 5)).toBe(0);
    expect(wipeAt(9, 1, 5)).toBe(1);
    expect(wipeAt(3, 1, 5)).toBeCloseTo(0.5);
    expect(wipeAt(3.4, 1, 5) - wipeAt(3, 1, 5)).toBeLessThan(wipeAt(1.4, 1, 5) - wipeAt(1, 1, 5));
  });
  it("turns the portrait a little and back", () => {
    expect(portraitTurn(0, 6)).toBe(0);
    for (let t = 0; t < 6; t += 0.25) expect(Math.abs(portraitTurn(t, 6))).toBeLessThanOrEqual(0.16);
  });
  it("covers a box with the picture around a point", () => {
    expect(coverRect(2000, 1000, 1000, 1000)).toEqual([500, 0, 1000, 1000]);
    // Zoomed 2× on the top-left corner: clamped inside the picture.
    expect(coverRect(1000, 1000, 500, 500, 0, 0, 2)).toEqual([0, 0, 500, 500]);
  });
  it("lists the pictures a render must wait for", () => {
    const clip = { id: "g", template_id: "then_now", params: { picture: "media/a.jpg", picture_now: " media/b.jpg " } } as unknown as Clip;
    expect(picturesOf([clip])).toEqual(["media/a.jpg", "media/b.jpg"]);
  });
  it("takes the pictures under the insert for the AI director", () => {
    const one: Record<string, string> = { picture: "", picture_now: "", then_label: "1900" };
    expect(fillPictures("then_now", one, ["a.jpg"])).toBe(false);
    const two: Record<string, string> = { picture: "", picture_now: "" };
    expect(fillPictures("then_now", two, ["a.jpg", "b.jpg"])).toBe(true);
    expect(two).toEqual({ picture: "a.jpg", picture_now: "b.jpg" });
    const own: Record<string, string> = { picture: "mine.jpg" };
    expect(fillPictures("portrait_alive", own, [])).toBe(true);
    expect(fillPictures("big_date", {}, [])).toBe(true);
  });
  it("draws a placeholder without a picture source", async () => {
    expect(pictureOf("media/a.jpg")).toBeNull();
    expect(await settlePictures(["media/a.jpg"])).toEqual([]);
  });
  it("has texts in every language", () => {
    for (const lang of ["en", "ru", "es", "de"] as const)
      for (const tpl of insertTemplates4) expect(Object.values(defaultParams(tpl.id, lang)).some(Boolean)).toBe(true);
  });
});
