import { describe, expect, it } from "vitest";
import { queryLanguage } from "./queryLanguage";

describe("query language", () => {
  it("tells the language of a typed query", () => {
    expect(queryLanguage("осада Константинополя")).toBe("ru");
    expect(queryLanguage("Belagerung von Konstantinopel, Mauern und Türme")).toBe("de");
    expect(queryLanguage("asedio de la ciudad, años")).toBe("es");
    expect(queryLanguage("siege of Constantinople")).toBe("en");
  });
});
