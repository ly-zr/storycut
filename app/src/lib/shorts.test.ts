import { describe, expect, it } from "vitest";
import { newProject } from "../web/project";
import { designBox } from "../motion/graphics";
import { presetSize } from "./exportVideo";
import { isShortProject, oriented } from "./frame";
import { longShotUs } from "./genres";
import { asShort, SHORT_VOICE_SPEED } from "./shorts";
import { SHOT_LENGTHS, shotLengthOf } from "./shotLength";
import { splitRanges, type LayoutWord } from "./storyboard";
import { styleOf, subtitleTrack } from "./subtitles";
import { voiceSettingsOf } from "./voice";
import { narrationOf, narrationWords } from "./wizard";
import { narrationWithGenre } from "./genres";

describe("shorts (ADR 0087)", () => {
  it("makes a new project a Short: frame, narration, voice and captions", () => {
    const long = newProject("Цепь", "ru");
    expect(isShortProject(long)).toBe(false);
    const short = asShort(long);
    expect(short.settings.resolution).toEqual([1080, 1920]);
    expect(isShortProject(short)).toBe(true);
    const n = narrationOf(short);
    expect(n.format).toBe("short");
    expect(n.duration_s).toBe(45);
    expect(n.shot_length).toBe("flash");
    expect(voiceSettingsOf(short).speed).toBe(SHORT_VOICE_SPEED);
    const track = subtitleTrack(short.timeline);
    if (track) expect(styleOf(track).preset).toBe("shorts");
    // Seconds, not minutes: 45 s at 165 words a minute.
    expect(narrationWords(n)).toBe(123);
    // A genre keeps the Short's quick scenes.
    expect(narrationWithGenre(n, "story").shot_length).toBe("flash");
  });

  it("turns render sizes to the frame", () => {
    expect(oriented([1920, 1080], [1080, 1920])).toEqual([1080, 1920]);
    expect(oriented([3840, 2160], [1080, 1920])).toEqual([2160, 3840]);
    expect(oriented([1920, 1080], [1920, 1080])).toEqual([1920, 1080]);
    const short = asShort(newProject("x", "en"));
    expect(presetSize("youtube_1440p", short)).toEqual([1440, 2560]);
    expect(presetSize("youtube_1440p", newProject("x", "en"))).toEqual([2560, 1440]);
  });

  it("lays graphics in a band of a tall frame, over the whole of a wide one", () => {
    expect(designBox(1920, 1080)).toEqual({ x: 0, y: 0, sx: 1, sy: 1 });
    const box = designBox(1080, 1920);
    expect(box.sx).toBeCloseTo(0.5625);
    expect(box.sy).toBe(box.sx);
    // The band (608 px tall) is a little above the middle, clear of the captions below.
    expect(box.y).toBe(503);
    expect(box.y + 1080 * box.sy).toBeLessThan(1920 * 0.73);
  });

  it("cuts scenes of 1.5–3 s, inside phrases when needed", () => {
    expect(shotLengthOf("flash")).toBe("flash");
    const words: LayoutWord[] = Array.from({ length: 30 }, (_, i) => ({
      text: i % 10 === 9 ? "w." : "w",
      start_us: i * 400_000,
      end_us: (i + 1) * 400_000,
      chapter_id: "c",
      paragraph_id: "p",
      index: i,
      boundary: i === 29 ? 4 : i % 10 === 9 ? 3 : 0,
    }));
    const ranges = splitRanges(words, SHOT_LENGTHS.flash);
    expect(ranges.length).toBeGreaterThanOrEqual(4);
    for (const [a, b] of ranges) {
      const length = words[b - 1]!.end_us - words[a]!.start_us;
      expect(length).toBeLessThanOrEqual(SHOT_LENGTHS.flash.max_us + 2_000_000);
    }
    expect(longShotUs("documentary", "flash")).toBe(4_000_000);
  });
});
