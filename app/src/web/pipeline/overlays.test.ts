import { describe, expect, it } from "vitest";
import { TEMPLATES } from "../../motion/graphics";
import { catalogText, cleanSuggestions, OVERLAY_CATALOG, overlaysHandlers } from "./overlays";
import type { LlmChain } from "../providers/llm";

describe("overlays.suggest", () => {
  it("suggests only templates that exist, with their texts", () => {
    for (const tpl of Object.values(OVERLAY_CATALOG)) {
      const keys = TEMPLATES[tpl.template ?? tpl.id]?.params.map((p) => p.key);
      expect(keys, tpl.id).toBeDefined();
      for (const key of [...Object.keys(tpl.params), ...Object.keys(tpl.fixed ?? {})]) expect(keys, `${tpl.id}.${key}`).toContain(key);
    }
    expect(catalogText().split("\n")).toHaveLength(Object.keys(OVERLAY_CATALOG).length);
  });

  it("turns an alias entry into its template with the fixed texts", () => {
    const [step] = cleanSuggestions([{ scene: 1, template: "steps_list", anchor: "first", params: { title: "How", items: "Dig\nPour" } }], ["s1"]);
    expect(step).toMatchObject({ template_id: "bullet_list", kind: "steps", params: { title: "How", items: "Dig\nPour", style: "numbers" } });
  });

  // Same cases as engine/tests/test_overlays.py.
  it("keeps valid suggestions, one per scene", () => {
    const items: unknown[] = [
      { scene: 2, template: "Stat-Counter", anchor: " 80,000\n men ", params: { value: 80000, caption: "men", extra: "x" } },
      { scene: "1", template: "big_date", anchor: "29 May 1453", params: { date: "29 May 1453" } },
      { scene: 1, template: "quote", params: { quote: "second for scene 1" } },
      { scene: 4, template: "quote", params: { quote: "no such scene" } },
      { scene: 3, template: "unknown", params: { x: "y" } },
      { scene: 3, template: "key_term", params: { term: "  ", definition: null } },
      "junk",
      { scene: true, template: "quote", params: { quote: "bool scene" } },
    ];
    expect(cleanSuggestions(items, ["a", "b", "c"])).toEqual([
      { scene_id: "a", kind: "date", template_id: "big_date", anchor: "29 May 1453", params: { date: "29 May 1453", caption: "" } },
      { scene_id: "b", kind: "number", template_id: "stat_counter", anchor: "80,000 men", params: { value: "80000", caption: "men" } },
    ]);
  });

  it("keeps the indent of multiline texts", () => {
    const out = cleanSuggestions(
      [
        { scene: 1, template: "family_tree", params: { title: "T", people: "Manuel II — 1350–1425  \r\n\n  John VIII\n  Thomas" } },
        { scene: 2, template: "bar_chart", params: { items: ["A — 1", "B — 2.0"], title: " Ranks\n" } },
      ],
      ["a", "b"],
    );
    expect(out[0]!.params.people).toBe("Manuel II — 1350–1425\n  John VIII\n  Thomas");
    expect(out[1]!.params).toEqual({ title: "Ranks", items: "A — 1\nB — 2.0", unit: "" });
  });

  it("runs as a job", async () => {
    const answer = { overlays: [{ scene: 1, template: "quote", anchor: "veni", params: { quote: "Veni, vidi, vici", author: "Caesar" } }] };
    const chain = { generate: async () => [JSON.stringify(answer), "fake"] } as unknown as LlmChain;
    const ctx = {
      params: { language: "en", topic: { title: "Rome" }, scenes: [{ id: "s1", text: "He wrote: veni, vidi, vici." }] },
      progress: () => undefined,
      signal: new AbortController().signal,
    };
    const result = await overlaysHandlers(chain)["overlays.suggest"]!(ctx as never);
    expect(result).toEqual({
      overlays: [{ scene_id: "s1", kind: "quote", template_id: "quote", anchor: "veni", params: { quote: "Veni, vidi, vici", author: "Caesar" } }],
      provider: "fake",
    });
  });
});
