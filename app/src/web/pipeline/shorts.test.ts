import { describe, expect, it } from "vitest";
import { checkedPicks, clock, tenths } from "./shorts";

describe("shorts.pick in the web engine (ADR 0088)", () => {
  it("writes times as the Python engine does", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(61_999_999)).toBe("1:01");
    expect(tenths(6_649_999)).toBe("6.6");
    expect(tenths(6_650_000)).toBe("6.7");
  });

  it("checks the picks against the scenes, as the Python engine does", () => {
    const picks = checkedPicks(
      {
        shorts: [
          { first: 3, last: 1, title: " A  b ", hashtags: "#war history #war" },
          { first: 0, last: 2 },
          { first: 2, last: 9 },
          { first: 2, last: 2, hashtags: [{ x: 1 }, "two words"] },
        ],
      },
      5,
      5,
    );
    expect(picks.map((p) => [p.first, p.last])).toEqual([
      [0, 2],
      [1, 1],
    ]);
    expect(picks[0]!.title).toBe("A b");
    expect(picks[0]!.hashtags).toEqual(["war", "history"]);
    expect(picks[1]!.hashtags).toEqual(["twowords"]);
    expect(() => checkedPicks({ shorts: [{ first: 7, last: 8 }] }, 5, 3)).toThrow();
  });
});
