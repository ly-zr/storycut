import { describe, expect, it } from "vitest";
import { customId, moveItem } from "./ProvidersCard";

describe("provider chains", () => {
  it("move a dragged provider to its new place", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
    const same = ["a", "b"];
    expect(moveItem(same, 1, 1)).toBe(same);
    expect(moveItem(same, 0, 5)).toBe(same);
  });

  it("give a new service a free id", () => {
    expect(customId("LM Studio", ["custom_lm_studio"])).toBe("custom_lm_studio_2");
  });
});
