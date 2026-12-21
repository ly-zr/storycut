// Atmosphere by the words of the script (ADR 0111): snow when the narrator speaks of winter,
// embers when a city burns, smoke over a battle, darkness at night. Every scene gets the layer
// its words call for; when the ambience beds (ADR 0036) were chosen by the text model, their
// kind decides first, since the model read the whole chapter. Same layers in a row join into
// one clip. Layers laid here are marked and replaced on the next run; layers laid by hand stay.
// No model is needed: the word lists cover English, Russian, Spanish and German.

import type { Clip, Project, Timeline } from "../engine/types";
import { ambienceOf } from "../lib/ambience";
import { narrationStartUs } from "../lib/assembly";
import { clipEnd } from "../lib/compositor";
import { finish } from "../lib/edit";
import { narrationLayout, retimeScenes } from "../lib/storyboard";
import { scriptOf } from "../lib/wizard";
import { atmosphereTrackOf, withAtmosphereTrack } from "./graphics";
import type { AtmosphereKind } from "./templates/atmosphere";

/** The kind of layer an ambience bed brings. */
export const LAYER_BY_AMBIENCE: Readonly<Record<string, AtmosphereKind>> = {
  snow: "snow",
  fire: "embers",
  battle: "smoke",
  gunfire: "smoke",
  factory: "smoke",
  night: "night",
  storm: "fog",
  rain: "fog",
  desert: "dust",
  church: "glints",
};

/**
 * Word stems that call for a layer, in the four languages of content. Checked in this order:
 * fire before smoke (a fire smokes), night before fog.
 */
const WORDS: readonly [AtmosphereKind, RegExp][] = [
  ["snow", /\b(snow|blizzard|frost|frozen|winter|icy)|(снег|снеж|метел|вьюг|мороз|зим[аеуоы]|зимн|стуж)|\b(nieve|nevad|helad|invierno|ventisca)|\b(schnee|winter|frost|eisig|gefror)/iu],
  ["embers", /\b(fire|flame|blaz|burn|ablaze|inferno|torch)|(пожар|огн[ейюя]|огонь|пламя|пламен|горел|горит|сожж|сожг|подожг|факел)|\b(fuego|llama|incendi|ardi|quem|antorch)|\b(feuer|flamm|brand|brann|brenn|fackel)/iu],
  ["night", /\b(night|midnight|darkness|moonlight|nightfall)|(ноч[ьиюн]|полноч|темнот|мрак|лун[аеыуо]|лунн)|\b(noche|medianoche|oscuridad|luna)|\b(nacht|mitternacht|dunkelheit|mond)/iu],
  ["smoke", /\b(battle|cannon|artillery|smoke|gunpowder|siege)|(битв|сражен|бо[йя](?=[^а-яё]|$)|пушк|артиллер|дым|порох|осад)|\b(batalla|cañon|artiller|humo|pólvora|asedio)|\b(schlacht|kanon|artiller|rauch|pulver|belager)/iu],
  ["fog", /\b(fog|mist|haze|storm|rain)|(туман|дымк|мгл|гроз[аыуе]|бур[яиюе]|ливн|дожд)|\b(niebla|bruma|tormenta|lluvia)|\b(nebel|dunst|sturm|gewitter|regen)/iu],
  ["dust", /\b(desert|dust|sand|drought)|(пустын|пыль|пыли|песок|песк|засух)|\b(desierto|polvo|arena|sequía)|\b(wüste|staub|sand|dürre)/iu],
  ["glints", /\b(candle|cathedral|altar|golden|treasure)|(свеч|собор|алтар|золот|сокровищ)|\b(vela|catedral|altar|dorad|tesoro)|\b(kerze|kathedrale|altar|golden|schatz)/iu],
];

/** The layer the words of a scene call for, or null. */
export function layerForText(text: string): AtmosphereKind | null {
  for (const [kind, re] of WORDS) if (re.test(text)) return kind;
  return null;
}

/** Amount of a layer laid by words: quieter than the default, it only tints the scene. */
export const AUTO_AMOUNT = "45";
/** Layers shorter than this are not laid: a flash of snow distracts. */
export const MIN_LAYER_US = 3_000_000;
/** Scenes of the same layer closer than this become one clip. */
const JOIN_GAP_US = 1_000_000;
const FADE_US = 1_000_000;

export interface LayerSpan {
  kind: AtmosphereKind;
  startUs: number;
  endUs: number;
}

/** Where the layers fall on the timeline, scene by scene, same layers in a row joined. */
export function atmosphereSpans(project: Project): LayerSpan[] {
  const { scenes, stale } = retimeScenes(project, narrationLayout(project));
  const order = new Map(scenes.map((s, i) => [s.id, i]));
  // The kind each scene gets from the ambience beds.
  const byBed = new Map<string, AtmosphereKind>();
  for (const chapter of scriptOf(project).chapters) {
    for (const bed of ambienceOf(chapter).beds) {
      const kind = LAYER_BY_AMBIENCE[bed.kind];
      const from = order.get(bed.from_scene_id);
      const to = order.get(bed.to_scene_id);
      if (!kind || from === undefined || to === undefined) continue;
      for (let i = from; i <= to; i++) byBed.set(scenes[i]!.id, kind);
    }
  }
  const offset = narrationStartUs(project);
  const spans: LayerSpan[] = [];
  for (const scene of scenes) {
    if (stale.has(scene.id) || scene.end_us <= scene.start_us) continue;
    const kind = byBed.get(scene.id) ?? layerForText(scene.text);
    if (!kind) continue;
    const startUs = offset + scene.start_us;
    const endUs = offset + scene.end_us;
    const prev = spans[spans.length - 1];
    if (prev && prev.kind === kind && startUs - prev.endUs <= JOIN_GAP_US) prev.endUs = endUs;
    else spans.push({ kind, startUs, endUs });
  }
  return spans.filter((s) => s.endUs - s.startUs >= MIN_LAYER_US);
}

export const isAutoAtmosphere = (clip: Clip): boolean => clip.params?.atmosphere_auto === true;

export interface AtmospherePlacement {
  timeline: Timeline;
  placed: number;
  /** Layers left out: a layer laid by hand is there. */
  skipped: number;
}

/**
 * Lays the layers on the atmosphere track (made when missing), replacing the ones laid before;
 * layers laid by hand stay, and spans they meet are left out. Null when the track is locked.
 */
export function placeAtmosphere(project: Project, timeline: Timeline, newId: () => string): AtmospherePlacement | null {
  const spans = atmosphereSpans(project);
  const existing = atmosphereTrackOf(timeline);
  if (existing?.locked) return null;
  if (!existing && !spans.length) return { timeline, placed: 0, skipped: 0 };
  const withTrack = withAtmosphereTrack(timeline);
  const track = atmosphereTrackOf(withTrack)!;
  const manual = track.clips.filter((c) => !isAutoAtmosphere(c));
  const clips: Clip[] = [...manual];
  let placed = 0;
  let skipped = 0;
  for (const span of spans) {
    if (manual.some((c) => c.start_us < span.endUs && clipEnd(c) > span.startUs)) {
      skipped++;
      continue;
    }
    const length = span.endUs - span.startUs;
    const fade = Math.min(FADE_US, Math.floor(length / 4));
    clips.push({
      id: newId(),
      asset_id: null,
      template_id: `atmo_${span.kind}`,
      start_us: Math.round(span.startUs),
      in_us: 0,
      out_us: Math.round(length),
      speed: 1,
      transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
      motion: null,
      opacity: 1,
      fade_in_us: fade,
      fade_out_us: fade,
      filters: [],
      transition_in: null,
      audio: null,
      params: { amount: AUTO_AMOUNT, atmosphere_auto: true },
    });
    placed++;
  }
  const before = track.clips.filter(isAutoAtmosphere).length;
  if (!placed && !before) return { timeline, placed, skipped };
  clips.sort((a, b) => a.start_us - b.start_us);
  const result = finish(
    withTrack,
    withTrack.tracks.map((t) => (t === track ? { ...t, clips } : t)),
  );
  return result ? { timeline: result, placed, skipped } : null;
}

/** Removes the layers laid by words (layers laid by hand stay). */
export function clearAtmosphere(timeline: Timeline): Timeline | null {
  const track = atmosphereTrackOf(timeline);
  if (!track || track.locked || !track.clips.some(isAutoAtmosphere)) return null;
  return finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips: t.clips.filter((c) => !isAutoAtmosphere(c)) } : t)),
  );
}
