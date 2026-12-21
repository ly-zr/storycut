import { describe, expect, it } from "vitest";
import type { Clip, Project, Track } from "../engine/types";
import { envelopeAt, mixItems, type MixItem } from "./audioMix";
import { envelopePoints } from "./audioMixer";

const clip = (id: string, asset: string, start: number, extra: Partial<Clip> = {}): Clip => ({
  id,
  asset_id: asset,
  template_id: null,
  start_us: start,
  in_us: 0,
  out_us: 2_000_000,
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
  ...extra,
});

const track = (kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}): Track => ({
  id: kind,
  kind,
  name: kind,
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const project = (tracks: Track[]): Project =>
  ({
    timeline: { duration_us: 10_000_000, tracks, markers: [] },
    assets: {
      pic: { kind: "image", path: "media/a.jpg" },
      vid: { kind: "video", path: "media/v.mp4", proxy_path: "proxies/v.mp4" },
      voice: { kind: "audio", path: "voice/1.wav" },
      song: { kind: "audio", path: "music/s.mp3" },
    },
  }) as unknown as Project;

describe("mix items", () => {
  it("takes audio tracks and video clips with their own sound, like the export", () => {
    const items = mixItems(
      project([
        track("main_video", [
          clip("p", "pic", 0),
          clip("v1", "vid", 2_000_000),
          clip("v2", "vid", 4_000_000, { audio: { volume_db: -6, fade_in_us: 0, fade_out_us: 0, ducking: false } }),
        ]),
        track("voice", [clip("a", "voice", 1_000_000)], { volume_db: -6 }),
        track("music", [clip("m", "song", 0)], { muted: true }),
      ]),
    );
    expect(items.map((i) => i.id)).toEqual(["a", "v2"]);
    // Stems: the voice track's clip is voice, a video's own sound counts as effects.
    expect(items.map((i) => i.stem)).toEqual(["voice", "effects"]);
    expect(items[0]!.gain).toBeCloseTo(0.501, 3);
    // The preview plays the proxy of a video (it keeps the sound); the export the original.
    expect(items[1]!.previewPath).toBe("proxies/v.mp4");
    expect(items[1]!.path).toBe("media/v.mp4");
  });

  it("ducks music clips that ask for it, by their track's depth; voice and graphics sounds never", () => {
    const audio = (ducking: boolean) => ({ audio: { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking } });
    const items = mixItems(
      project([
        track("voice", [clip("a", "voice", 0, audio(true))]),
        track("music", [clip("m", "song", 0, audio(true)), clip("n", "song", 2_000_000, audio(false))], { params: { duck: { on: true, depth_db: 20 } } }),
      ]),
    );
    const duck = Object.fromEntries(items.map((i) => [i.id, i.duck]));
    expect(duck.a).toBe(1);
    expect(duck.m).toBeCloseTo(0.1, 6);
    expect(duck.n).toBe(1);
  });
});

describe("envelope", () => {
  const item: MixItem = {
    id: "a",
    kind: "audio",
    path: "a",
    previewPath: "a",
    startUs: 0,
    inUs: 0,
    lengthUs: 10_000_000,
    speed: 1,
    gain: 0.5,
    duck: 1,
    envelope: [],
    fadeInUs: 1_000_000,
    fadeOutUs: 2_000_000,
  };

  it("ramps in and out", () => {
    expect(envelopeAt(item, 0)).toBe(0);
    expect(envelopeAt(item, 500_000)).toBeCloseTo(0.25);
    expect(envelopeAt(item, 5_000_000)).toBe(0.5);
    expect(envelopeAt(item, 9_000_000)).toBeCloseTo(0.25);
    expect(envelopeAt(item, 10_000_000)).toBe(0);
  });

  it("gives the corners Web Audio ramps between, from any point of the clip", () => {
    expect(envelopePoints(item, 0)).toEqual([
      { at: 0, gain: 0 },
      { at: 1_000_000, gain: 0.5 },
      { at: 8_000_000, gain: 0.5 },
      { at: 10_000_000, gain: 0 },
    ]);
    const late = envelopePoints(item, 9_000_000);
    expect(late[0]!.at).toBe(9_000_000);
    expect(late[0]!.gain).toBeCloseTo(0.25);
    expect(late).toHaveLength(2);
  });
});
