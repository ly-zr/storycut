import { describe, expect, it } from "vitest";
import type { Clip, Project, Track } from "../engine/types";
import {
  contrastRatio,
  defaultFrame,
  fitText,
  frameCandidates,
  luminance,
  MAX_FONT,
  meanLuminance,
  MIN_FONT,
  MIN_SMALL_PX,
  smallTextPx,
  stepFrame,
  textBox,
  thumbnailFileName,
  thumbnailFont,
  thumbnails,
  thumbProblems,
  thumbText,
  withThumbnail,
} from "./thumbnail";
import { withYoutube, youtubeOf } from "./youtube";

const S = 1_000_000;
const clip = (id: string, asset_id: string, start_s: number, params: Record<string, unknown> = {}): Clip =>
  ({ id, asset_id, start_us: start_s * S, in_us: 2 * S, out_us: 8 * S, params }) as Clip;
const asset = (id: string, kind: "image" | "video" | "audio", height = 1080) => ({
  id,
  kind,
  path: `media/${id}`,
  proxy_path: null,
  width: Math.round((height * 16) / 9),
  height,
  duration_us: kind === "image" ? null : 20 * S,
});

function project(clips: Clip[], assets: ReturnType<typeof asset>[]): Project {
  return {
    title: "Fall",
    language: "en",
    publish: {},
    assets: Object.fromEntries(assets.map((a) => [a.id, a])),
    timeline: { tracks: [{ id: "v", kind: "main_video", clips } as unknown as Track], markers: [], duration_us: 600 * S },
  } as unknown as Project;
}

/** Every letter is 0.6 of the size wide, a space too. */
const measure = (text: string, size: number) => text.length * size * 0.6;

describe("frame candidates", () => {
  it("takes each picture or video of the main track once, in timeline order, without bookends", () => {
    const p = project(
      [clip("b", "img2", 20), clip("a", "img1", 0), clip("c", "img1", 40), clip("d", "vid", 60), clip("e", "intro", 0, { bookend: "intro" })],
      [asset("img1", "image"), asset("img2", "image"), asset("vid", "video"), asset("intro", "image")],
    );
    const frames = frameCandidates(p);
    expect(frames.map((f) => f.asset_id)).toEqual(["img1", "img2", "vid"]);
    expect(frames[2]!.at_us).toBe(5 * S); // middle of the clip's source range
    expect(frames[0]!.at_us).toBe(0);
  });

  it("spreads the default frames over the video, sharp pictures first", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const p = project(
      ids.map((id, i) => clip(id, id, i * 10)),
      ids.map((id) => asset(id, "image", id === "b" ? 300 : 1080)),
    );
    const frames = frameCandidates(p);
    const picks = [0, 1, 2].map((i) => defaultFrame(frames, i)!.asset_id);
    expect(picks).not.toContain("b");
    expect(new Set(picks).size).toBe(3);
    expect(defaultFrame([], 0)).toBeNull();
  });

  it("steps through the frames and wraps", () => {
    const p = project([clip("a", "a", 0), clip("b", "b", 10)], [asset("a", "image"), asset("b", "image")]);
    const frames = frameCandidates(p);
    expect(stepFrame(frames, frames[1]!, 1)!.asset_id).toBe("a");
    expect(stepFrame(frames, frames[0]!, -1)!.asset_id).toBe("b");
    expect(stepFrame([], null, 1)).toBeNull();
  });
});

describe("thumbnail settings", () => {
  it("uses the AI texts and three different layouts by default, and keeps the author's changes", () => {
    let p = project([clip("a", "a", 0), clip("b", "b", 10)], [asset("a", "image"), asset("b", "image")]);
    p = withYoutube(p, (s) => ({ ...s, thumbnail_texts: ["One", "Two", "Three"] }));
    let list = thumbnails(p);
    expect(list.map((t) => t.text)).toEqual(["One", "Two", "Three"]);
    expect(new Set(list.map((t) => t.layout)).size).toBe(3);

    p = withYoutube(p, (s) => withThumbnail(s, 1, { text: "Mine", asset_id: "b", layout: "center" }));
    list = thumbnails(p);
    expect(list[1]).toMatchObject({ text: "Mine", layout: "center" });
    expect(list[1]!.frame!.asset_id).toBe("b");
    expect(list[0]!.text).toBe("One");
    expect(youtubeOf(p).thumbnails).toHaveLength(2);
  });

  it("falls back to the title without AI texts, and to a default frame when the chosen one is gone", () => {
    let p = project([clip("a", "a", 0)], [asset("a", "image")]);
    p = withYoutube(p, (s) => withThumbnail(s, 0, { asset_id: "removed" }));
    const [first] = thumbnails(p);
    expect(first!.text).toBe("Fall");
    expect(first!.frame!.asset_id).toBe("a");
  });

  it("names the files thumbnail_1..3.png", () => {
    expect([0, 1, 2].map(thumbnailFileName)).toEqual(["thumbnail_1.png", "thumbnail_2.png", "thumbnail_3.png"]);
  });
});

describe("text fitting", () => {
  it("sets the text in capitals at the biggest size that fits in three lines", () => {
    const fitted = fitText("the  last   day", textBox("left"), measure);
    expect(fitted.overflow).toBe(false);
    expect(fitted.lines.join(" ")).toBe("THE LAST DAY");
    expect(fitted.size).toBeLessThanOrEqual(MAX_FONT);
    for (const line of fitted.lines) expect(measure(line, fitted.size)).toBeLessThanOrEqual(textBox("left").w);
    expect(fitted.lines.length).toBeLessThanOrEqual(3);
  });

  it("makes short texts bigger than long ones", () => {
    const short = fitText("Rome", textBox("bottom"), measure);
    const long = fitText("The night the walls of the city fell", textBox("bottom"), measure);
    expect(short.size).toBeGreaterThan(long.size);
  });

  it("never goes below the size that stays readable small, and reports the overflow", () => {
    const fitted = fitText(Array(30).fill("word").join(" "), textBox("left"), measure);
    expect(fitted.overflow).toBe(true);
    expect(fitted.size).toBe(MIN_FONT);
    expect(fitted.lines.length).toBeLessThanOrEqual(3);
    expect(smallTextPx(MIN_FONT)).toBeGreaterThanOrEqual(MIN_SMALL_PX);
  });

  it("keeps letters of other languages in capitals", () => {
    expect(thumbText(" падение  города ")).toBe("ПАДЕНИЕ ГОРОДА");
  });
});

describe("readability", () => {
  it("counts luminance and contrast as WCAG does", () => {
    expect(luminance(255, 255, 255)).toBeCloseTo(1);
    expect(luminance(0, 0, 0)).toBe(0);
    expect(contrastRatio(1, 0)).toBeCloseTo(21);
    const white = new Uint8ClampedArray(4 * 16).fill(255);
    expect(meanLuminance(white, 1)).toBeCloseTo(1);
  });

  it("warns about a bright background, a long text, too many words and a missing frame", () => {
    const thumb = { text: "one two three four five six seven eight", layout: "left" as const, frame: null };
    const fitted = fitText(thumb.text, textBox("left"), measure);
    const problems = thumbProblems(thumb, fitted, 0.8);
    expect(problems).toContain("contrast");
    expect(problems).toContain("noFrame");
    expect(problems.some((p) => p === "wordy" || p === "tooLong")).toBe(true);
    expect(thumbProblems({ ...thumb, text: "Rome" }, fitText("Rome", textBox("left"), measure), 0.05)).toEqual(["noFrame"]);
  });
});

describe("font", () => {
  it("takes the theme's display face at its heaviest weight", () => {
    const fonts = [
      { family: "SC Oswald", url: "", weight: "200 700" },
      { family: "SC Inter", url: "", weight: "100 900" },
    ];
    expect(thumbnailFont(fonts, '"SC Oswald", sans-serif')).toEqual({ family: "SC Oswald", stack: '"SC Oswald", sans-serif', weight: 700 });
    expect(thumbnailFont([{ family: "Mono", url: "", weight: "400" }], "Mono").weight).toBe(400);
  });
});
