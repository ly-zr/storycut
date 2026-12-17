import { describe, expect, it } from "vitest";
import type { Clip } from "../engine/types";
import { bareClip } from "./bareClip";

const clip: Clip = {
  id: "c", asset_id: "a", template_id: null, start_us: 5, in_us: 1, out_us: 9, speed: 2,
  transform: { scale: 1.5, x: 0.1, y: 0, rotation: 10, crop: [0.1, 0, 0, 0] },
  motion: { type: "ken_burns" }, opacity: 0.5, fade_in_us: 3, fade_out_us: 3,
  filters: [{ type: "lut", params: {} }], transition_in: { type: "fade", duration_us: 2 },
  audio: null, params: { x: 1 },
};

describe("bareClip", () => {
  it("drops effects and keeps timing", () => {
    const bare = bareClip(clip);
    expect(bare.filters).toEqual([]);
    expect(bare.motion).toBeNull();
    expect(bare.transform.scale).toBe(1);
    expect(bare.opacity).toBe(1);
    expect(bare.transition_in).toBeNull();
    expect([bare.start_us, bare.in_us, bare.out_us, bare.speed]).toEqual([5, 1, 9, 2]);
    expect(clip.filters.length).toBe(1);
  });
});
