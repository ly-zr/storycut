import { describe, expect, it } from "vitest";
import type { MediaAsset, Project } from "../engine/types";
import { manualPrompt, manualService, markManual, pastedPicture } from "./manualAi";

describe("manual web generators", () => {
  it("builds a 16:9 prompt from the scene", () => {
    const prompt = manualPrompt({ image_prompt: " a Roman legion at dawn ", visual_description: "x", text: "y" });
    expect(prompt).toContain("Generate an image: a Roman legion at dawn");
    expect(prompt).toContain("16:9");
  });

  it("falls back to the visual description", () => {
    expect(manualPrompt({ image_prompt: "", visual_description: "old map", text: "t" })).toContain("old map");
  });

  it("takes the first picture and names a pasted one", () => {
    const text = new File(["a"], "a.txt", { type: "text/plain" });
    const pasted = new File(["b"], "image.png", { type: "image/png" });
    expect(pastedPicture([text, pasted], () => 7)?.name).toBe("pasted-7.png");
    expect(pastedPicture([new File(["c"], "rome.jpg", { type: "image/jpeg" })])?.name).toBe("rome.jpg");
    expect(pastedPicture([text])).toBeNull();
  });

  it("marks the asset with the service and prompt", () => {
    const asset = { id: "a", kind: "image", path: "media/own_x.png", origin: { type: "user" } } as unknown as MediaAsset;
    const project = { assets: { a: asset } } as unknown as Project;
    const marked = markManual(project, "a", manualService("grok"), "p").assets.a as MediaAsset;
    expect(marked.origin).toMatchObject({ type: "manual_ai", provider: "grok", prompt: "p", license: "Grok terms" });
    expect(markManual(project, "none", manualService("grok"), "p")).toBe(project);
  });
});
