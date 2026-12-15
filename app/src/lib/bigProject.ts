// A synthetic 60-minute project for performance tests (docs/timeline.md, "Performance for a
// 60-minute project"): ~8400 voiced words in 10 chapters, ~600 scenes with pictures, the
// timeline assembled by the real assembly, subtitles, graphics, music, effects and a second
// language version. Nothing here touches files: the assets point at paths that do not exist.

import type { Clip, MediaCandidate, Paragraph, Project, Scene, Track, TrackKind } from "../engine/types";
import { applyAssembly } from "./assembly";
import { buildScenes } from "./storyboard";
import { styleOf, subtitleClips } from "./subtitles";

const KEY = "edge|en-US-GuyNeural|1|sentence";
const WORD_US = 420_000;
const SYLLABLES = ["ka", "lo", "mer", "tis", "an", "dor", "vel", "ru", "sen", "tha", "mi", "gor"];

/** Deterministic pseudo-random numbers, so every run measures the same project. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const word = (rnd: () => number): string =>
  Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => SYLLABLES[Math.floor(rnd() * SYLLABLES.length)]).join("");

function sentence(rnd: () => number, words: number): string {
  const w = Array.from({ length: words }, () => word(rnd));
  w[0] = w[0]!.charAt(0).toUpperCase() + w[0]!.slice(1);
  return `${w.join(" ")}.`;
}

function paragraph(id: string, rnd: () => number): Paragraph {
  const parts = Array.from({ length: 4 }, () => sentence(rnd, 12 + Math.floor(rnd() * 5)));
  const text = parts.join(" ");
  return {
    id,
    text,
    stale: false,
    audio: {
      source_text: text,
      voice_key: KEY,
      segments: parts.map((part, i) => {
        const words = part.split(" ");
        return {
          id: `${id}s${i}`,
          text: part,
          asset_id: `voice_${id}_${i}`,
          duration_us: words.length * WORD_US,
          pause_after_us: 150_000,
          words: words.map((w, j) => ({ text: w, start_us: j * WORD_US, end_us: (j + 1) * WORD_US - 40_000 })),
          words_match: 0.97,
        };
      }),
    },
  };
}

const origin = (type: string, license: string | null) => ({
  type,
  provider: type === "archive" ? "wikimedia" : null,
  url: type === "archive" ? "https://commons.wikimedia.org/wiki/File:Example.jpg" : null,
  author: type === "archive" ? "Unknown photographer" : null,
  license,
  attribution: null,
  prompt: null,
  seed: null,
  model: null,
});

function candidate(scene: number, i: number): MediaCandidate {
  return {
    id: `wikimedia:${scene}_${i}`,
    provider: "wikimedia",
    kind: "image",
    title: `Archive photo ${scene}-${i}`,
    page_url: `https://commons.wikimedia.org/wiki/File:Photo_${scene}_${i}.jpg`,
    thumb_url: `https://upload.wikimedia.org/thumb/${scene}_${i}.jpg`,
    download_url: `https://upload.wikimedia.org/${scene}_${i}.jpg`,
    width: 2400,
    height: 1600,
    duration_us: null,
    author: "Unknown",
    license: "Public domain",
    license_url: null,
    attribution: "",
    rank: 1 - i / 10,
  };
}

function extraClip(id: string, start_us: number, length_us: number, fields: Partial<Clip>): Clip {
  return {
    id,
    asset_id: null,
    template_id: null,
    start_us,
    in_us: 0,
    out_us: length_us,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {},
    ...fields,
  };
}

const EMPTY_TRACKS: TrackKind[] = ["graphics", "overlay_video", "main_video", "voice", "music", "sfx", "subtitles"];

/**
 * The project of a 60-minute video, assembled as the wizard would leave it. `chapters` scales it
 * (10 chapters ≈ 60 minutes).
 */
export function bigProject(chapters = 10): Project {
  const rnd = random(42);
  const assets: Record<string, unknown> = {};
  const script = {
    chapters: Array.from({ length: chapters }, (_, c) => ({
      id: `ch${c}`,
      title: `Chapter ${c + 1}: ${sentence(rnd, 3).slice(0, -1)}`,
      beats: [sentence(rnd, 8)],
      paragraphs: Array.from({ length: 15 }, (_, p) => paragraph(`ch${c}p${p}`, rnd)),
    })),
  };
  for (const chapter of script.chapters) {
    for (const p of chapter.paragraphs) {
      for (const s of p.audio!.segments) {
        assets[s.asset_id!] = {
          id: s.asset_id,
          kind: "audio",
          path: `audio/${s.asset_id}.wav`,
          proxy_path: null,
          width: null,
          height: null,
          duration_us: s.duration_us,
          origin: { ...origin("generated", null), provider: "edge" },
        };
      }
    }
  }
  const base = {
    schema_version: 1,
    id: "big",
    title: "A sixty-minute documentary",
    language: "en",
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    brief: {
      topic: { title: "History", summary: "", hook: "", visual_richness: 5 },
      concept: { title: "A sixty-minute documentary", logline: "", angle: "", chapters: script.chapters.map((c) => ({ title: c.title, beats: c.beats })) },
      narration: { pace: "medium", shot_length: "short", duration_min: 60 },
    },
    style_bible: {},
    script,
    facts: [],
    pronunciation: {},
    voices: { narrator: { provider: "edge", voice: "en-US-GuyNeural", speed: 1, split: "sentence" } },
    scenes: [],
    assets,
    timeline: {
      duration_us: 0,
      markers: [],
      tracks: EMPTY_TRACKS.map((kind) => ({ id: `track_${kind}`, kind, name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips: [] })),
    },
    variants: {},
    publish: {},
  } as unknown as Project;

  const scenes: Scene[] = buildScenes(base).map((s, i) => {
    const id = `img${i}`;
    assets[id] = {
      id,
      kind: "image",
      path: `media/${id}.jpg`,
      proxy_path: `proxies/${id}.jpg`,
      width: i % 3 ? 2400 : 1200,
      height: i % 3 ? 1600 : 1600,
      duration_us: null,
      origin: origin(i % 7 ? "archive" : "user", i % 7 ? "Public domain" : null),
    };
    return {
      ...s,
      id: `scene${i}`,
      visual_description: sentence(rnd, 20),
      search_queries: [sentence(rnd, 3), sentence(rnd, 3)],
      image_prompt: sentence(rnd, 25),
      candidates: Array.from({ length: 8 }, (_, k) => candidate(i, k)),
      chosen: id,
      chosen_candidate: `wikimedia:${i}_0`,
      overlays: [],
      overlays_checked: true,
    };
  });
  const assembled = applyAssembly({ ...base, assets, scenes: scenes as unknown as Record<string, unknown>[] });
  const duration = assembled.timeline.duration_us;

  // Graphics, music under each chapter and effects, as steps 8 and 9 lay them.
  const extra: Partial<Record<TrackKind, Clip[]>> = {
    graphics: Array.from({ length: 80 }, (_, i) =>
      extraClip(`g${i}`, Math.floor((duration / 80) * i), 5_000_000, {
        template_id: i % 2 ? "date_card" : "lower_third",
        params: { title: sentence(rnd, 3), subtitle: sentence(rnd, 4) },
      }),
    ),
    music: Array.from({ length: chapters * 2 }, (_, i) => {
      const id = `music${i}`;
      const length = Math.floor(duration / (chapters * 2));
      assets[id] = { id, kind: "audio", path: `music/${id}.mp3`, proxy_path: null, width: null, height: null, duration_us: length + 10_000_000, origin: { ...origin("stock", "CC0"), provider: "freepd" } };
      return extraClip(`mc${i}`, i * length, length, {
        asset_id: id,
        audio: { volume_db: -18, fade_in_us: 2_000_000, fade_out_us: 3_000_000, ducking: true, envelope: [{ at_us: 0, gain_db: 0 }, { at_us: 5_000_000, gain_db: -3 }] },
      });
    }),
    sfx: Array.from({ length: 200 }, (_, i) => {
      const id = `sfx${i % 25}`;
      assets[id] ??= { id, kind: "audio", path: `sfx/${id}.wav`, proxy_path: null, width: null, height: null, duration_us: 2_000_000, origin: { ...origin("stock", "CC0"), provider: "freesound" } };
      return extraClip(`fx${i}`, Math.floor((duration / 200) * i), 2_000_000, { asset_id: id, audio: { volume_db: -6, fade_in_us: 0, fade_out_us: 200_000, ducking: false } });
    }),
    overlay_video: Array.from({ length: 30 }, (_, i) => {
      const id = `ov${i}`;
      assets[id] = { id, kind: "video", path: `media/${id}.mp4`, proxy_path: `proxies/${id}.mp4`, width: 1920, height: 1080, duration_us: 8_000_000, origin: origin("stock", "Pexels") };
      return extraClip(`ovc${i}`, Math.floor((duration / 30) * i) + 1_000_000, 4_000_000, { asset_id: id, transform: { scale: 0.4, x: 0.25, y: -0.2, rotation: 0, crop: [0, 0, 0, 0] } });
    }),
  };
  // Subtitles made with "Subtitles" in the editor (assembly makes none, ADR 0091).
  const voiceClips = assembled.timeline.tracks.find((t) => t.kind === "voice")?.clips ?? [];
  const subtitleTrack = assembled.timeline.tracks.find((t) => t.kind === "subtitles");
  if (subtitleTrack) extra.subtitles = subtitleClips(assembled, voiceClips, styleOf(subtitleTrack).max_chars).clips;
  const tracks: Track[] = assembled.timeline.tracks.map((t) => (extra[t.kind] ? { ...t, clips: extra[t.kind]! } : t));
  const project: Project = { ...assembled, assets, timeline: { ...assembled.timeline, tracks } };

  // A second language version keeps its own timeline and texts (ADR 0063): about the same size.
  project.variants = {
    ru: {
      title: "Документальный фильм на шестьдесят минут",
      chapters: Object.fromEntries(script.chapters.map((c) => [c.id, { title: c.title, beats: c.beats, paragraphs: c.paragraphs }])),
      scenes: Object.fromEntries(scenes.map((s) => [s.id, { text: s.text, first_word: s.first_word, word_count: s.word_count, start_us: s.start_us, end_us: s.end_us, paragraph_ids: s.paragraph_ids }])),
      voices: project.voices,
      facts: [],
      timeline: project.timeline,
      publish: {},
      translation: null,
    },
  };
  return project;
}
