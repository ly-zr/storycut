import { describe, expect, it } from "vitest";
import { sceneWindow } from "./sceneWindow";

describe("sceneWindow", () => {
  it("centres on the moment", () => expect(sceneWindow(10e6, 60e6)).toEqual({ start: 7.5e6, end: 12.5e6 }));
  it("stays inside the video", () => {
    expect(sceneWindow(1e6, 60e6)).toEqual({ start: 0, end: 5e6 });
    expect(sceneWindow(59e6, 60e6)).toEqual({ start: 55e6, end: 60e6 });
    expect(sceneWindow(1e6, 3e6)).toEqual({ start: 0, end: 3e6 });
  });
});
