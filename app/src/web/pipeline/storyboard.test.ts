import { describe, expect, it } from "vitest";
import { seconds, storyboardAnswer, toSceneVisual } from "./storyboard";

describe("storyboard answer", () => {
  it("cleans a scene like the Python engine", () => {
    expect(
      toSceneVisual({
        visual_description: " Стены\n города ",
        search_queries: ["Walls", "walls", " ", "a", "b", "c", "d"],
        entities: [" Julius  Caesar ", "julius caesar", "Rome", "Senate", "Forum"],
        shot_type: "Archive photo",
        motion: "zoom",
      }),
    ).toEqual({
      camera: null,
      visual_description: "Стены города",
      search_queries: ["Walls", "a", "b", "c"],
      entities: ["Julius Caesar", "Rome", "Senate"],
      image_prompt: "",
      shot_type: "archive_photo",
      motion: "ken_burns",
    });
    expect(() => toSceneVisual({ visual_description: "x", search_queries: [] })).toThrow();
  });

  it("needs as many scenes as were sent and drops extra ones", () => {
    const scene = { visual_description: "x", search_queries: ["q"] };
    expect(storyboardAnswer(1)({ scenes: [scene, scene] })).toHaveLength(1);
    expect(() => storyboardAnswer(2)({ scenes: [scene] })).toThrow();
    expect(seconds(6_449_999)).toBe("6.4");
  });
});
