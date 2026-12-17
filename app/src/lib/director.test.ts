import { describe, expect, it } from "vitest";
import type { Scene } from "../engine/types";
import { directorArea, directorCamera, directorMotion } from "./director";

const scene = (params: Record<string, unknown>) => ({ motion: { type: "ken_burns", params } }) as unknown as Scene;

describe("director", () => {
  it("gives nothing where the storyboard gave no camera", () => {
    expect(directorCamera(scene({}))).toBeNull();
    expect(directorCamera(scene({ director: { move: "fly" } }))).toBeNull();
  });
  it("zooms towards the named detail", () => {
    const camera = directorCamera(scene({ director: { move: "zoom_in", focus: "top_left" } }))!;
    const motion = directorMotion(camera, 6e6, 1920, 1080, 16 / 9, () => 0.5);
    expect(motion.pattern).toBe("zoom_in");
    expect(motion.to.zoom).toBeGreaterThan(motion.from.zoom);
    expect(motion.to.cx).toBeLessThan(0.5);
    expect(motion.to.cy).toBeLessThan(0.5);
    expect(directorArea(camera)).toBeNull();
  });
  it("darkens around a highlighted detail, always zooming in", () => {
    const camera = directorCamera(scene({ director: { move: "pan_left", focus: "right", highlight: true } }))!;
    expect(directorMotion(camera, 6e6, 1920, 1080, 16 / 9, () => 0.5).pattern).toBe("zoom_in");
    expect(directorArea(camera)?.type).toBe("area");
  });
});
