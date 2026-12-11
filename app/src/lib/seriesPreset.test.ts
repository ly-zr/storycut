import { describe, expect, it } from "vitest";
import type { Clip, Project } from "../engine/types";
import { newProject } from "../web/project";
import { transitionPools } from "./genres";
import {
  applyPreset,
  assemblyLook,
  assemblyPools,
  measureLook,
  measureTransitions,
  parsePreset,
  presetFromProject,
  presetSummary,
  seriesOf,
} from "./seriesPreset";

const LOOK = [
  { type: "lut", params: { path: "luts/Film.cube", intensity: 0.8 } },
  { type: "eq", params: { contrast: 1.1 } },
];

function clip(i: number, sceneId: string, transition: string | null, filters = LOOK): Clip {
  return {
    id: `main_${i}`,
    asset_id: `img${i}`,
    template_id: null,
    start_us: i * 6_000_000,
    in_us: 0,
    out_us: 6_000_000,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: JSON.parse(JSON.stringify(filters)) as Clip["filters"],
    transition_in: transition ? { type: `xfade:${transition}`, duration_us: 400_000 } : null,
    audio: null,
    params: { scene_ids: [sceneId] },
  } as Clip;
}

/** A finished video: 8 scenes in two chapters, a LUT look, a theme, subtitles and a character. */
function finished(): Project {
  const p = newProject("Империя I", "ru");
  const scenes = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, chapter_id: i < 4 ? "c1" : "c2" }));
  const transitions = [null, "fade", null, "fade", "circleopen", "fade", null, "smoothleft"];
  const clips = scenes.map((s, i) => clip(i, s.id, transitions[i]!, i === 7 ? [] : LOOK));
  return {
    ...p,
    brief: { narration: { genre: "biography", style: "dramatic", mood: "epic", pace: "slow", audience: "general", duration_min: 30 } },
    voices: { narrator: { provider: "edge", voice: "ru-RU-DmitryNeural", speed: 1.05 }, quote: { provider: "edge", voice: "ru-RU-SvetlanaNeural" } },
    style_bible: {
      technique: "oil painting",
      era: "Rome, 50 BC",
      palette: "",
      negative: "",
      characters: [
        { id: "k1", name: "Цезарь", aliases: "", appearance: "bald man", reference: "media/caesar.png", seed: 7 },
        { id: "k2", name: "Брут", aliases: "", appearance: "young man", reference: null, seed: null },
      ],
    },
    pronunciation: { ru: { Цезарь: "Це́зарь" } },
    script: { chapters: [], sfx_density: "minimal" },
    scenes: scenes as unknown as Project["scenes"],
    timeline: {
      ...p.timeline,
      tracks: p.timeline.tracks.map((t) => {
        if (t.kind === "main_video") return { ...t, clips };
        if (t.kind === "graphics") return { ...t, params: { theme: "legend", auto_gap_s: 40, other: 1 } };
        if (t.kind === "subtitles") return { ...t, params: { style: { preset: "bold", font: "serif" } } };
        if (t.kind === "music") return { ...t, volume_db: -4, params: { duck: { on: true, depth_db: -14 }, accents: false } };
        return t;
      }),
    },
  };
}

describe("series presets", () => {
  it("counts the transitions inside chapters and between them", () => {
    expect(measureTransitions(finished())).toEqual({
      soft: { cut: 2, fade: 3, smoothleft: 1 },
      chapter: { circleopen: 1 },
    });
    // Too few joints say nothing: the genre's transitions stay.
    const short = finished();
    short.timeline.tracks.find((t) => t.kind === "main_video")!.clips.splice(3);
    expect(measureTransitions(short)).toBeNull();
  });

  it("takes the most common look of the main video", () => {
    expect(measureLook(finished())).toEqual(LOOK);
    expect(measureLook(newProject("x", "ru"))).toEqual([]);
  });

  it("takes what a series keeps from a finished project", () => {
    const preset = presetFromProject(finished(), "  Империи  ", "imp");
    expect(preset.id).toBe("imp");
    expect(preset.name).toBe("Империи");
    expect(preset.narration.genre).toBe("biography");
    expect(preset.voices.narrator!.voice).toBe("ru-RU-DmitryNeural");
    expect(preset.tracks.graphics).toEqual({ volume_db: 0, params: { theme: "legend", auto_gap_s: 40 } });
    expect(preset.tracks.music).toEqual({ volume_db: -4, params: { duck: { on: true, depth_db: -14 }, accents: false } });
    expect(preset.tracks.subtitles!.params.style).toEqual({ preset: "bold", font: "serif" });
    expect(preset.sfx_density).toBe("minimal");
    expect(preset.files).toEqual(["luts/Film.cube", "media/caesar.png"]);
    expect(presetSummary(preset)).toMatchObject({
      genre: "biography",
      voice: "ru-RU-DmitryNeural",
      roles: 1,
      theme: "legend",
      characters: 2,
      filters: 2,
      lut: true,
      transitions: true,
      subtitles: true,
      music: true,
      words: 1,
    });
    // The engine sends the preset back as JSON.
    expect(parsePreset(JSON.parse(JSON.stringify(preset)))).toEqual(preset);
    expect(parsePreset({ id: 3 })).toBeNull();
  });

  it("sets up the next video of the series", () => {
    const preset = presetFromProject(finished(), "Империи", "imp");
    const fresh = newProject("Империя II", "ru");
    const next = applyPreset(fresh, preset, ["luts/Film.cube"]);
    expect(next.title).toBe("Империя II");
    expect(next.id).toBe(fresh.id);
    expect((next.brief as { narration: { genre: string } }).narration.genre).toBe("biography");
    expect(next.voices).toEqual(preset.voices);
    expect(next.pronunciation).toEqual({ ru: { Цезарь: "Це́зарь" } });
    expect((next.script as { sfx_density?: string }).sfx_density).toBe("minimal");
    // The reference picture was not copied: the character keeps its look but loses the picture.
    const characters = (next.style_bible as { characters: { reference: string | null }[] }).characters;
    expect(characters.map((c) => c.reference)).toEqual([null, null]);
    const graphics = next.timeline.tracks.find((t) => t.kind === "graphics")!;
    expect(graphics.params).toEqual({ theme: "legend", auto_gap_s: 40 });
    expect(next.timeline.tracks.find((t) => t.kind === "music")!.volume_db).toBe(-4);
    expect(seriesOf(next)).toMatchObject({ id: "imp", name: "Империи" });
    // Assembly takes the series' transitions and look.
    expect(assemblyPools(next)).toEqual({ soft: { cut: 2, fade: 3, smoothleft: 1 }, chapter: { circleopen: 1 } });
    expect(assemblyLook(next)).toEqual(LOOK);
  });

  it("drops a LUT the project did not get and keeps voices of another language", () => {
    const preset = presetFromProject(finished(), "Империи", "imp");
    const next = applyPreset(newProject("Empire II", "en"), preset, []);
    expect(assemblyLook(next)).toEqual([LOOK[1]]);
    expect(next.voices).toEqual({});
  });

  it("falls back to the genre's transitions without measured ones", () => {
    const preset = { ...presetFromProject(finished(), "x", "imp"), transitions: null };
    const next = applyPreset(newProject("y", "ru"), preset, []);
    expect(assemblyPools(next)).toEqual(transitionPools("biography"));
    expect(assemblyPools(newProject("z", "ru"))).toEqual(transitionPools("documentary"));
  });
});
