import { describe, expect, it } from "vitest";
import { LAYER_BY_AMBIENCE, layerForText } from "./autoAtmosphere";
import { ATMOSPHERE_KINDS } from "./templates/atmosphere";

describe("atmosphere by words", () => {
  it("finds the layer in the four languages", () => {
    expect(layerForText("The winter of 1812 was merciless")).toBe("snow");
    expect(layerForText("Москва горела три дня, пожар не стихал")).toBe("embers");
    expect(layerForText("Ночью армия переправилась через реку")).toBe("night");
    expect(layerForText("La batalla comenzó al amanecer")).toBe("smoke");
    expect(layerForText("Der Nebel lag über dem Fluss")).toBe("fog");
    expect(layerForText("Бой длился до вечера")).toBe("smoke");
  });

  it("leaves plain scenes alone", () => {
    expect(layerForText("The treaty changed the borders of Europe.")).toBeNull();
    expect(layerForText("Бойкот длился месяц")).toBeNull();
  });

  it("maps ambience only to layers that exist", () => {
    for (const kind of Object.values(LAYER_BY_AMBIENCE)) expect(ATMOSPHERE_KINDS).toContain(kind);
  });
});
