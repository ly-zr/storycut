import { describe, expect, it } from "vitest";
import { tickStep } from "./Timeline";

describe("tickStep", () => {
  it("keeps ruler labels apart at any zoom", () => {
    expect(tickStep(100)).toBe(1);
    expect(tickStep(8)).toBe(10);
    expect(tickStep(1)).toBe(120);
  });
});
