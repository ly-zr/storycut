import { describe, expect, it } from "vitest";
import { joinPath, safeFolderName } from "./platform";

describe("paths", () => {
  it("joins using the parent's separator", () => {
    expect(joinPath("C:\\Videos\\", "My film")).toBe("C:\\Videos\\My film");
    expect(joinPath("/home/u/videos", "x")).toBe("/home/u/videos/x");
  });

  it("makes safe folder names", () => {
    expect(safeFolderName('Битва: "Креси" 1346?')).toBe("Битва Креси 1346");
    expect(safeFolderName("name...")).toBe("name");
    expect(safeFolderName("  ")).toBe("StoryCut project");
  });
});
