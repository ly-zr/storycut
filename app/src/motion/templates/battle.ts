// "Battle scheme" (ADR 0029): units of two or more sides on the map of a battlefield and the
// arrows of their attacks, phase after phase. Every unit is the theme's sign (`Theme.army.unit`)
// with the silhouette of its arm and the era; when it moves, the theme's route is drawn behind
// it in the colour of its side, without a head, and the sign goes in the theme's gait (as at the
// head of the route template). The map is the theme's map of the place, as close as a few
// kilometres across.

import { clamp01, inOut, tween } from "../keys";
import { kmPerUnit, kmToMap, parseBattle, phaseCount, phaseWindows, sideIndex, sidesOf, unitLegs, type Phase, type UnitLine } from "../army/battle";
import { ERA_CHOICE, resolveEra } from "../army/era";
import { silhouette, type Silhouette } from "../army/silhouettes";
import { findPlace, mapData, parsePlaceLine } from "../map/data";
import { emptyBounds, extend, fitView, isEmpty, latOf, mercY, toScreen, zoomBetween, type Bounds, type View } from "../map/geo";
import { smoothCurve, type Pt } from "../map/route";
import { drawText, type Layer } from "../scene";
import { pathHead, polylineShare } from "../themes/shared";
import type { Template } from "../types";
import { text } from "./layout";
import {
  baseLayer,
  choiceOf,
  easeInOut,
  fitName,
  legendLayers,
  placeLayer,
  stage,
  titleLayers,
  unitColor,
  type Camera,
  type LegendRow,
} from "./maps";

/** Design px across a unit sign on a battle scheme. */
const SIGN = 116;

/** A battlefield whose place is not known: open land in the middle of Europe. */
const FIELD: [number, number] = [24, mercY(50)];

/** The narrowest battlefield a scheme shows, km across. */
const NARROWEST_KM = 12;

/** A unit as the scheme draws it: its way across the map and when it runs each leg. */
interface Track {
  unit: UnitLine;
  side: number;
  sil: Silhouette;
  /** Its way through every place it reaches (map units). */
  curve: Pt[];
  /** Share 0..1 of the way at each place it reaches. */
  at: number[];
  /** For each phase, the place it leaves then (null: it holds). */
  legs: (number | null)[];
  /** When it comes on the map. */
  shows: number;
  /** Faces left before it moves (towards the enemy). */
  facesLeft: boolean;
  /** Its name goes above the sign: the enemy is below (names stay off the enemy's signs). */
  nameAbove: boolean;
}

/** Where a unit is on its way at time t, and how far through a leg it is (null between legs). */
function wayAt(tr: Track, phases: readonly Phase[], gait: (u: number) => number, t: number): { share: number; u: number | null } {
  let share = 0;
  let u: number | null = null;
  tr.legs.forEach((leg, k) => {
    const ph = phases[k];
    if (leg === null || !ph || t < ph.start) return;
    const p = clamp01((t - ph.start) / Math.max(0.01, ph.dur));
    const s0 = tr.at[leg]!;
    const s1 = tr.at[leg + 1]!;
    share = s0 + (s1 - s0) * gait(p);
    u = p < 1 ? p : null;
  });
  return { share, u };
}

/** When a routed unit breaks: after its last move, else after the last phase. */
function breaksAt(tr: Track, phases: readonly Phase[], fallback: number): number {
  let k = -1;
  tr.legs.forEach((leg, i) => {
    if (leg !== null && phases[i]) k = i;
  });
  const ph = phases[k] ?? phases[phases.length - 1];
  return ph ? ph.start + ph.dur : fallback;
}

export const battleScheme: Template = {
  id: "battle_scheme",
  version: 1,
  category: "maps",
  durationUs: 12_000_000,
  thumbAt: 9.6,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "caption", kind: "text", max: 60 },
    { key: "battlefield", kind: "place", max: 80 },
    { key: "units", kind: "battle", max: 1200 },
    { key: "era", kind: "choice", max: 20, options: ERA_CHOICE },
  ],
  tall: true,
  build(params, env) {
    const { theme, duration: end } = env;
    const m = theme.motion;
    const army = theme.army;
    const d = mapData();
    const { label: placeName, query } = parsePlaceLine(text(params, "battlefield"));
    const found = d && query ? findPlace(d, query) : null;
    const at = found ?? FIELD;
    const lat = latOf(at[1]);
    const perUnit = kmPerUnit(lat);
    const units = parseBattle(text(params, "units"));
    const sides = sidesOf(units);
    const era = resolveEra(choiceOf(params, "era", ERA_CHOICE), [text(params, "caption"), text(params, "title")]);

    // Units come in side by side, one after another; then the phases run one after another.
    const perSide = new Map<number, number>();
    const tracks: Track[] = units.map((unit) => {
      const side = Math.max(0, sideIndex(sides, unit.side));
      const nth = perSide.get(side) ?? 0;
      perSide.set(side, nth + 1);
      const { stops, legs } = unitLegs(unit);
      const curve = smoothCurve(
        stops.map((p) => kmToMap(at, lat, p)),
        0.05 / perUnit,
      );
      const lens = [0];
      for (let i = 1; i < curve.pts.length; i++) lens.push(lens[i - 1]! + Math.hypot(curve.pts[i]![0] - curve.pts[i - 1]![0], curve.pts[i]![1] - curve.pts[i - 1]![1]));
      const total = lens[lens.length - 1]! || 1;
      return {
        unit,
        side,
        sil: silhouette(unit.arm, era),
        curve: curve.pts,
        at: curve.at.map((i) => lens[i]! / total),
        legs,
        shows: 0.7 + side * 0.45 + nth * 0.12,
        facesLeft: false,
        nameAbove: false,
      };
    });
    // Before it moves, a unit faces the middle of the other sides.
    for (const tr of tracks) {
      const others = tracks.filter((o) => o.side !== tr.side);
      if (!others.length) continue;
      const x = others.reduce((s, o) => s + o.unit.start[0], 0) / others.length;
      tr.facesLeft = x < tr.unit.start[0];
      const y = others.reduce((s, o) => s + o.unit.start[1], 0) / others.length;
      tr.nameAbove = y < tr.unit.start[1];
    }

    // The camera frames every place a unit reaches, with room for the signs, the title above
    // and the legend below; it pushes in slowly.
    const box: Bounds = emptyBounds();
    for (const tr of tracks) for (const p of tr.curve) extend(box, p[0], p[1]);
    if (found && placeName) extend(box, at[0], at[1]);
    let view: View;
    if (isEmpty(box)) view = { x: at[0], y: at[1], w: (NARROWEST_KM * 1.6) / perUnit };
    else {
      const r = 0.6 / perUnit;
      const tall = box.y1 - box.y0 + 2 * r;
      view = fitView({ x0: box.x0 - r, x1: box.x1 + r, y0: box.y0 - r - tall * 0.16, y1: box.y1 + r + tall * 0.08 }, 0.1, NARROWEST_KM / perUnit);
    }
    const from: View = { ...view, w: view.w * 1.1 };
    const camera: Camera = (t) => zoomBetween(from, view, easeInOut(clamp01(t / end)));
    const st = stage(d, camera, end, env.lang);
    const layers: Layer[] = [baseLayer(theme, st, end)];

    const shown = Math.max(0.7, ...tracks.map((tr) => tr.shows));
    const phases = phaseWindows(phaseCount(units), shown + 0.9, Math.max(shown + 1.5, end - 1.6));
    const gait = (u: number) => army.travel(u);
    const screen = (tr: Track, t: number) => {
      const v = st.frameAt(t).view;
      return tr.curve.map((p) => toScreen(v, p[0], p[1]));
    };
    /** Where the sign is at time t, and whether it faces left. */
    const signAt = (tr: Track, t: number) => {
      const pts = screen(tr, t);
      const way = wayAt(tr, phases, gait, t);
      const head = way.share > 0 ? pathHead(polylineShare(pts, way.share).path) : null;
      const facesLeft = !head || Math.abs(head.dx) < 0.2 ? tr.facesLeft : head.dx < 0;
      return { x: head?.x ?? pts[0]![0], y: head?.y ?? pts[0]![1], facesLeft, pts, way };
    };
    const dimOf = (tr: Track, t: number) => (tr.unit.routed ? 1 - 0.7 * clamp01((t - breaksAt(tr, phases, shown + 1)) / 0.8) : 1);

    // Arrows of the attacks under every sign: the theme's route in the colour of the side.
    for (const tr of tracks) {
      const first = tr.legs.findIndex((l) => l !== null);
      const ph = phases[first];
      if (first < 0 || !ph) continue;
      const color = unitColor(theme, tr.side);
      layers.push({
        // `share` tells the sound when the first move is drawn (ADR 0030); the drawing reads `wayAt`.
        props: { opacity: inOut(ph.start, end, 0.05, m.out, 0, 1, "linear", "in"), share: tween(ph.start, ph.start + ph.dur, 0, 1, "linear") },
        draw: (c, _p, f) => {
          const way = wayAt(tr, phases, gait, f.t);
          if (way.share > 0) theme.map.route(c, screen(tr, f.t), way.share, tr.side, { color, bare: true });
        },
      });
    }
    if (found && placeName) layers.push(...placeLayer(env, st, at, fitName(env, placeName, theme.map.placeLabel, 26), 0.5, end));
    tracks.forEach((tr, i) => {
      const color = unitColor(theme, tr.side);
      layers.push({
        props: { opacity: m.opacity(tr.shows, end), lift: tween(tr.shows, tr.shows + 0.35, 1, 0, "out") },
        draw: (c, p, f) => {
          const s = signAt(tr, f.t);
          c.save();
          c.globalAlpha *= dimOf(tr, f.t);
          army.unit(c, tr.sil, s.x, s.y, SIGN, {
            color,
            enemy: tr.side === 1,
            flip: s.facesLeft,
            t: f.t,
            seed: i + 1,
            lift: Math.max(p.lift!, s.way.u === null ? 0 : army.lift(s.way.u)),
          });
          c.restore();
        },
      });
    });
    // Names under the signs (above them when the enemy is below), over every sign.
    tracks.forEach((tr) => {
      if (!tr.unit.label) return;
      const name = fitName(env, tr.unit.label, theme.map.placeLabel, 24);
      const line = name.lines[0] ?? "";
      layers.push({
        props: { opacity: m.opacity(tr.shows + m.stagger * 0.6, end) },
        draw: (c, _p, f) => {
          const s = signAt(tr, f.t);
          c.save();
          c.globalAlpha *= dimOf(tr, f.t);
          const y = tr.nameAbove ? s.y - SIGN * 0.56 - name.px * 0.3 : s.y + SIGN * 0.56 + name.px * 0.9;
          drawText(c, line, s.x, y, theme.map.placeLabel, name.px, { align: "center" });
          c.restore();
        },
      });
    });
    layers.push(...titleLayers(env, text(params, "title"), text(params, "caption"), end));
    const keys: LegendRow[] = sides.map((name, i) => ({ name, color: i, start: Math.min(...tracks.filter((tr) => tr.side === i).map((tr) => tr.shows)) }));
    layers.push(...legendLayers(env, keys, end, true));
    return { layers };
  },
};
