import { describe, expect, it } from "vitest";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { TEMPLATES } from "./graphics";
import { carryParams, nextVariant, replaceGraphic, replacementsFor } from "./replace";

const track = (kind: TrackKind, clips: Clip[] = []): Track => ({ id: kind, kind, name: kind, muted: false, locked: false, hidden: false, volume_db: 0, clips });

const clip = (template_id: string, params: Record<string, unknown>): Clip => ({
  id: "g1",
  asset_id: null,
  template_id,
  start_us: 2_000_000,
  in_us: 0,
  out_us: 5_000_000,
  speed: 1,
  transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
  motion: null,
  opacity: 1,
  fade_in_us: 300_000,
  fade_out_us: 300_000,
  filters: [],
  transition_in: null,
  audio: null,
  params,
});

const timeline = (c: Clip): Timeline => ({ duration_us: 0, tracks: [track("graphics", [c]), track("main_video")], markers: [] });

describe("insert replacement (ADR 0120)", () => {
  it("carries the same key, then texts in order", () => {
    const { params, carried } = carryParams(TEMPLATES.quote!, { quote: "To be\nor not", author: "Hamlet" }, TEMPLATES.key_term!, "en");
    expect(params.term).toBe("To be — or not");
    expect(params.definition).toBe("Hamlet");
    expect(carried).toBe(2);
  });

  it("lists kinds of the same category first and never atmosphere", () => {
    const list = replacementsFor("big_date", { date: "1453", caption: "The fall" }, "en");
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]!.sameCategory).toBe(true);
    expect(list.some((r) => TEMPLATES[r.id]!.atmosphere)).toBe(false);
    expect(list.some((r) => r.id === "big_date")).toBe(false);
  });

  it("keeps time and fades, changes the kind, accepts a suggestion", () => {
    const before = clip("quote", { quote: "Veni", author: "Caesar", suggestion: { pending: true } });
    const next = replaceGraphic(timeline(before), "g1", "lower_third", "en")!;
    const after = next.tracks[0]!.clips[0]!;
    expect(after.template_id).toBe("lower_third");
    expect(after.start_us).toBe(before.start_us);
    expect(after.out_us).toBe(before.out_us);
    expect(after.fade_in_us).toBe(before.fade_in_us);
    expect((after.params as Record<string, unknown>).suggestion).toEqual({ pending: false });
    expect(Object.values(after.params ?? {})).toContain("Veni");
    expect(replaceGraphic(timeline(before), "g1", "nope", "en")).toBeNull();
  });

  it("walks the style choices of an insert", () => {
    const tpl = TEMPLATES.bullet_list!;
    const style = tpl.params.find((p) => p.key === "style")!;
    const v = nextVariant("bullet_list", { style: style.options![0] }, "en");
    expect(v).toEqual({ patch: { style: style.options![1] } });
  });
});
