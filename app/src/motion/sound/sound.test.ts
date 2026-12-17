import { describe, expect, it, vi } from "vitest";
import type { Clip, Project, Timeline, TrackKind, Track } from "../../engine/types";
import { dbToGain, mixItems } from "../../lib/audioMix";
import { move, remove } from "../../lib/edit";
import { defaultParams } from "../defaults";
import { insertGraphic, setSoundSettings } from "../edit";
import { TEMPLATE_IDS, TEMPLATES, THEME_IDS, THEMES } from "../graphics";
import { inOut, tween } from "../keys";
import type { Ctx2D, Layer } from "../scene";
import { fallOf, layerCue, mergeCues, riseOf, sceneCues, type Cue } from "./cues";
import { RATE } from "./dsp";
import {
  DEFAULT_SOUND_DB,
  encodeWav,
  graphicCues,
  graphicOf,
  isSoundPath,
  renderCues,
  soundSettings,
  soundSource,
  textKey,
} from "./sound";
import { SOUND_SETS } from "./themes";

const track = (kind: TrackKind, clips: Clip[] = [], extra: Partial<Track> = {}): Track => ({
  id: `track_${kind}`,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const timeline = (sfx: Partial<Track> = {}, sfxClips: Clip[] = []): Timeline => ({
  duration_us: 0,
  tracks: [track("graphics"), track("main_video"), track("voice"), track("sfx", sfxClips, sfx)],
  markers: [],
});

const project = (tl: Timeline): Project =>
  ({
    schema_version: 1,
    id: "p",
    title: "t",
    language: "en",
    created_at: 0,
    updated_at: 0,
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    assets: {},
    timeline: tl,
  }) as unknown as Project;

/** A context that accepts every call and measures letters as half the font size. */
function anyCtx(): Ctx2D {
  const state: Record<string | symbol, unknown> = { font: "10px x", globalAlpha: 1 };
  return new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 0.5 * Number(/([\d.]+)px/.exec(String(target.font))![1]) });
      if (key === "createRadialGradient" || key === "createLinearGradient") return () => ({ addColorStop() {} });
      return () => undefined;
    },
    set(target, key, v) {
      target[key] = v;
      return true;
    },
    has: () => true,
  }) as unknown as Ctx2D;
}

describe("cues", () => {
  it("finds rises and falls of keys", () => {
    expect(riseOf(inOut(1, 5, 0.5, 0.5, 0, 1))).toEqual({ t0: 1, t1: 1.5 });
    expect(fallOf(inOut(1, 5, 0.5, 0.5, 0, 1))).toBe(4.5);
    expect(riseOf(1)).toBeNull();
    expect(riseOf([{ t: 0, v: 1 }])).toBeNull();
  });

  it("tells drawing from appearing", () => {
    const draw: Layer = { props: { opacity: inOut(0.5, 6, 0.2, 0.5, 0, 1), grow: tween(0.6, 2.4, 0, 1) }, draw() {} };
    expect(layerCue(draw, false)).toMatchObject({ kind: "draw", t: 0.6, dur: expect.closeTo(1.8, 5) });
    const quick: Layer = { props: { reveal: tween(1, 1.4, 0, 1) }, draw() {} };
    expect(layerCue(quick, false)).toMatchObject({ kind: "appear", t: 1 });
    const backdrop: Layer = { props: { amount: inOut(0, 6, 0.8, 0.5, 0, 1) }, draw() {} };
    expect(layerCue(backdrop, true)?.kind).toBe("swell");
    expect(layerCue(backdrop, false)?.kind).toBe("appear");
    expect(layerCue({ props: { opacity: inOut(1, 4, 0.3, 0.3, 0, 1) }, sound: "hit", draw() {} }, false)?.kind).toBe("hit");
    expect(layerCue({ props: { opacity: inOut(1, 4, 0.3, 0.3, 0, 1) }, sound: "none", draw() {} }, false)).toBeNull();
    expect(layerCue({ draw() {} }, false)).toBeNull();
    expect(layerCue({ from: 2, draw() {} }, false)).toMatchObject({ kind: "appear", t: 2 });
  });

  it("merges close cues and thins crowds", () => {
    const c = (t: number, kind: Cue["kind"]): Cue => ({ t, kind, dur: 0, gain: 0.5 });
    const merged = mergeCues([c(1, "appear"), c(1.02, "appear"), c(1.05, "hit")]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.kind).toBe("hit");
    const crowd = mergeCues(Array.from({ length: 12 }, (_, i) => c(i * 0.1, "appear")));
    expect(crowd.length).toBeLessThan(12);
    expect(crowd.length).toBeGreaterThan(3);
    // Overlapping strokes become one longer stroke.
    const strokes = mergeCues([0, 0.3, 0.6].map((t) => ({ t, kind: "draw" as const, dur: 1, gain: 0.45 })));
    expect(strokes).toHaveLength(1);
    expect(strokes[0]!.dur).toBeCloseTo(1.6);
    // A swell covers what comes in with it.
    expect(mergeCues([c(0, "swell"), c(0.2, "appear")])).toHaveLength(1);
  });

  it("ends with one quiet exit", () => {
    const layers: Layer[] = [1, 2, 3].map((i) => ({ props: { opacity: inOut(i * 0.5, 6, 0.3, 0.5, 0, 1) }, draw() {} }));
    const cues = sceneCues({ layers }, 6);
    expect(cues.map((q) => q.kind)).toEqual(["appear", "appear", "appear", "out"]);
    expect(cues[3]!.t).toBe(5.5);
    const map = sceneCues({ layers: [] }, 6, true);
    expect(map).toEqual([{ t: 0, kind: "swell", dur: 0, gain: expect.any(Number) }]);
  });

  it("gives every template sounds in every theme", () => {
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() {
        return anyCtx();
      }
    });
    // Atmosphere layers are silent (ADR 0103).
    for (const id of TEMPLATE_IDS.filter((i) => !TEMPLATES[i]!.atmosphere)) {
      const tpl = TEMPLATES[id]!;
      const graphic: Clip = { ...insertGraphic(timeline(), id, 0, defaultParams(id, "en"), "g")!.timeline.tracks[0]!.clips[0]! };
      for (const theme of THEME_IDS) {
        const cues = graphicCues(graphic, THEMES[theme], "en");
        expect(cues.length, `${id} in ${theme}`).toBeGreaterThan(0);
        for (const cue of cues) {
          expect(cue.t).toBeGreaterThanOrEqual(0);
          expect(cue.t).toBeLessThan(tpl.durationUs / 1e6);
        }
      }
    }
    vi.unstubAllGlobals();
  });
});

describe("theme sounds", () => {
  const peak = (b: Float32Array) => b.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

  it("are finite, not silent, normalized and the same every time", () => {
    for (const theme of THEME_IDS) {
      const set = SOUND_SETS[theme];
      const sounds = [set.appear(3), set.draw(3, 1.2), set.hit(3), set.swell(3), set.out(3)];
      for (const s of sounds) {
        expect(s.every(Number.isFinite), theme).toBe(true);
        expect(peak(s)).toBeCloseTo(1, 5);
        expect(s.length).toBeLessThan(RATE * 3);
      }
      expect(set.appear(3)).toEqual(sounds[0]);
      expect(set.draw(3, 2.5).length).toBeGreaterThan(RATE * 2.4);
    }
  });

  it("differ between themes", () => {
    const first = THEME_IDS.map((id) => SOUND_SETS[id].appear(1).slice(0, 2000).join(","));
    expect(new Set(first).size).toBe(THEME_IDS.length);
  });

  it("are mixed at a quiet peak and fade at the end", () => {
    const cues: Cue[] = [
      { t: 0, kind: "swell", dur: 0, gain: 1.5 },
      { t: 0.01, kind: "hit", dur: 0, gain: 1.5 },
      { t: 1, kind: "draw", dur: 1, gain: 0.5 },
    ];
    for (const theme of THEME_IDS) {
      const out = renderCues(cues, theme, 2_000_000);
      expect(out.length).toBe(2 * RATE);
      expect(peak(out)).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(peak(out)).toBeGreaterThan(0.05);
      expect(Math.abs(out[out.length - 1]!)).toBe(0);
    }
  });

  it("are written as 16-bit mono WAV", () => {
    const wav = new DataView(encodeWav(new Float32Array([0, 1, -1, 0.5])));
    expect(String.fromCharCode(...new Uint8Array(wav.buffer.slice(0, 4)))).toBe("RIFF");
    expect(wav.getUint16(22, true)).toBe(1);
    expect(wav.getUint32(24, true)).toBe(RATE);
    expect(wav.getUint32(40, true)).toBe(8);
    expect(wav.getInt16(46, true)).toBe(32767);
    expect(wav.getInt16(48, true)).toBe(-32767);
  });
});

describe("sound clips", () => {
  const inserted = (tl = timeline()) => insertGraphic(tl, "big_date", 2_000_000, { date: "1453", caption: "x" }, "g1", "s1")!.timeline;

  it("come with a new graphic, linked to it", () => {
    const tl = inserted();
    const sound = tl.tracks[3]!.clips[0]!;
    expect(sound).toMatchObject({ id: "s1", template_id: "motion_sound", start_us: 2_000_000, in_us: 0, out_us: 6_000_000, params: { link: "g1" } });
    expect(sound.audio?.volume_db).toBe(0);
    expect(graphicOf(tl, sound)?.id).toBe("g1");
    // No free effects track: the graphic comes without a sound.
    const busy = insertGraphic(timeline({ locked: true }), "big_date", 0, {}, "g", "s")!.timeline;
    expect(busy.tracks[3]!.clips).toEqual([]);
    expect(busy.tracks[0]!.clips).toHaveLength(1);
  });

  it("move and go away with their graphic", () => {
    const tl = inserted();
    const moved = move(tl, new Set(["g1"]), 1_000_000)!;
    expect(moved.tracks[3]!.clips[0]!.start_us).toBe(3_000_000);
    // The sound alone moves alone.
    expect(move(tl, new Set(["s1"]), 500_000)!.tracks[0]!.clips[0]!.start_us).toBe(2_000_000);
    const removed = remove(tl, new Set(["g1"]), false)!;
    expect(removed.tracks[3]!.clips).toEqual([]);
    // A locked effects track keeps its sound and does not stop the graphic.
    const locked = { ...tl, tracks: tl.tracks.map((t) => (t.kind === "sfx" ? { ...t, locked: true } : t)) };
    expect(move(locked, new Set(["g1"]), 1_000_000)!.tracks[3]!.clips[0]!.start_us).toBe(2_000_000);
  });

  it("are mixed at the project's level, unless switched off", () => {
    const tl = inserted();
    expect(soundSettings(tl)).toEqual({ on: true, db: DEFAULT_SOUND_DB });
    const items = mixItems(project(tl));
    expect(items).toHaveLength(1);
    expect(isSoundPath(items[0]!.path)).toBe(true);
    expect(items[0]!.gain).toBeCloseTo(dbToGain(DEFAULT_SOUND_DB));
    const louder = setSoundSettings(tl, { db: -12 })!;
    expect(mixItems(project(louder))[0]!.gain).toBeCloseTo(dbToGain(-12));
    expect(soundSettings(setSoundSettings(tl, { db: 40 })!).db).toBe(-6);
    expect(mixItems(project(setSoundSettings(tl, { on: false })!))).toEqual([]);
    // A sound whose graphic is gone is silent.
    const orphan = { ...tl, tracks: tl.tracks.map((t) => (t.kind === "graphics" ? { ...t, clips: [] } : t)) };
    expect(mixItems(project(orphan))).toEqual([]);
  });

  it("are keyed by what they depend on", () => {
    const tl = inserted();
    const sound = tl.tracks[3]!.clips[0]!;
    const a = soundSource(tl, "en", sound)!;
    expect(a.key).toMatch(/^[0-9a-f]{24}$/);
    expect(soundSource(tl, "en", sound)!.key).toBe(a.key);
    expect(soundSource(tl, "ru", sound)!.key).not.toBe(a.key);
    const restyled = { ...tl, tracks: tl.tracks.map((t) => (t.kind === "graphics" ? { ...t, params: { theme: "staff" } } : t)) };
    expect(soundSource(restyled, "en", sound)!.key).not.toBe(a.key);
    // Moving it does not change the sound.
    expect(soundSource(tl, "en", { ...sound, start_us: 9_000_000 })!.key).toBe(a.key);
    expect(textKey("a")).not.toBe(textKey("b"));
  });
});
