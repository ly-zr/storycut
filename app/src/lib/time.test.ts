import { describe, expect, it } from "vitest";
import { formatDuration, formatTimecode, seconds } from "./time";

describe("time", () => {
  it("formats timecodes with frames", () => {
    expect(formatTimecode(0, 30)).toBe("00:00:00:00");
    expect(formatTimecode(seconds(1.5), 30)).toBe("00:00:01:15");
    expect(formatTimecode(seconds(3600 + 62), 25)).toBe("01:01:02:00");
  });

  it("formats durations", () => {
    expect(formatDuration(seconds(5))).toBe("0:05");
    expect(formatDuration(seconds(47 * 60 + 5))).toBe("47:05");
    expect(formatDuration(seconds(3600 + 61))).toBe("1:01:01");
  });

  it("never goes negative", () => {
    expect(formatTimecode(-5, 30)).toBe("00:00:00:00");
  });
});
