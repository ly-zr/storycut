import { describe, expect, it } from "vitest";
import type { ProvidersState } from "../engine/types";
import { billedSeconds, budgetFor, choiceParams, defaultChoice, generatorsOf, isPaid, likeChoice, priceOf } from "./generators";

const info = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: "image" as const,
  mode: "free_api" as const,
  name: id,
  license: "",
  needs_key: false,
  key_url: null,
  vram_mb: null,
  languages: null,
  default_model: null,
  has_key: false,
  ...extra,
});

const state = {
  settings: {
    image: [
      { id: "comfyui", enabled: false, model: "", base_url: "" },
      { id: "kie_image", enabled: true, model: "", base_url: "" },
      { id: "pollinations", enabled: true, model: "", base_url: "" },
    ],
  },
  providers: [
    info("comfyui", { mode: "local" }),
    info("pollinations"),
    info("kie_image", {
      mode: "user_key",
      needs_key: true,
      has_key: false,
      default_model: "google/nano-banana",
      prices: { "google/nano-banana": 0.02, "ideogram/v3-text-to-image": 0.0175 },
      price_unit: "image",
    }),
  ],
  keys_persistent: true,
} as unknown as ProvidersState;

describe("generators (ADR 0071)", () => {
  it("lists them in the settings' order and skips one without its key", () => {
    const list = generatorsOf(state, "image");
    expect(list.map((g) => [g.info.id, g.ready])).toEqual([
      ["comfyui", true],
      ["kie_image", false],
      ["pollinations", true],
    ]);
    expect(defaultChoice(list)).toEqual({ provider: "pollinations", model: "" });
  });

  it("prices paid models and gives a limit with a margin", () => {
    const kie = generatorsOf(state, "image")[1]!;
    expect(isPaid(kie.info)).toBe(true);
    expect(priceOf(kie.info, "")).toBe(0.02);
    expect(priceOf(kie.info, "ideogram/v3-text-to-image")).toBe(0.0175);
    expect(priceOf(kie.info, "unknown/model")).toBe(0.02);
    expect(budgetFor(1)).toBe(1.26);
    const params = choiceParams(generatorsOf(state, "image"), { provider: "kie_image", model: "google/nano-banana" }, 3);
    expect(params).toEqual({ provider: "kie_image", model: "google/nano-banana", budget_usd: budgetFor(0.06) });
    expect(choiceParams(generatorsOf(state, "image"), { provider: "pollinations", model: "" }, 1)).toEqual({ provider: "pollinations", model: "" });
  });

  it("bills video by 5 or 10 seconds", () => {
    expect(billedSeconds(4_000_000)).toBe(5);
    expect(billedSeconds(7_000_000)).toBe(10);
  });
});

describe("likeChoice", () => {
  const gens = generatorsOf(state as unknown as ProvidersState, "image");

  it("uses ComfyUI with SDXL whatever generator is picked", () => {
    expect(likeChoice(gens, { provider: "pollinations", model: "flux" })).toEqual({ provider: "comfyui", model: "sdxl-lightning" });
    expect(likeChoice(gens, { provider: "comfyui", model: "sdxl" })).toEqual({ provider: "comfyui", model: "sdxl" });
    expect(likeChoice(gens, { provider: "comfyui", model: "flux-schnell" })).toEqual({ provider: "comfyui", model: "sdxl-lightning" });
  });

  it("is null without ComfyUI", () => {
    expect(likeChoice(gens.filter((g) => g.info.id !== "comfyui"), null)).toBeNull();
  });
});
