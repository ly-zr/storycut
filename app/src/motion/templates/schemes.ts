// Templates of the "Schemes" category (ADR 0022): a family tree, a hierarchy and a chain of
// causes and effects. Layout and timing live here; the card of a node, the link and its
// arrowhead are the theme's (Theme.scheme), the texts use the theme's plate styles.
//
// Trees are written as an outline: one person or unit per line, indented under its parent.
// A chain is written one step per line (or "A → B → C"); causes of one step are joined by " + ".

import { clamp01, tween } from "../keys";
import { DESIGN_W, drawText, fitText, type Ctx2D, type Layer } from "../scene";
import type { BuildEnv, Box, ChartPoint, Template, TemplateParams, Theme } from "../types";
import { appear, backdropLayer, heading, text } from "./layout";

// -- texts ---------------------------------------------------------------------------------------

/** A node as written: its name, a note under it (years, a role) and whether it stands out. */
export interface SchemeEntry {
  text: string;
  note: string;
  emphasis: boolean;
}

export interface SchemeNode extends SchemeEntry {
  children: SchemeNode[];
}

/**
 * Reads one node: "* " in front marks the main node, list bullets are dropped; the note follows
 * the first spaced dash ("Constantine XI — 1405–1453") or stands in closing brackets.
 */
export function parseEntry(raw: string): SchemeEntry {
  let s = raw.trim();
  let emphasis = false;
  if (s.startsWith("*")) {
    emphasis = true;
    s = s.slice(1).trim();
  } else s = s.replace(/^[-–—•·]\s+/, "");
  let note = "";
  const dash = /\s[—–-]\s/.exec(s);
  if (dash) {
    note = s.slice(dash.index + dash[0].length).trim();
    s = s.slice(0, dash.index).trim();
  } else {
    const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(s);
    if (m) {
      s = m[1]!;
      note = m[2]!.trim();
    }
  }
  return { text: s, note, emphasis };
}

/** Width of a line's indent: a space counts 1, a tab 4. */
function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === " " || ch === " ") n += 1;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
}

export const MAX_NODES = 15;
export const MAX_DEPTH = 4;

/**
 * Reads an outline into trees: a line indented deeper than the one above is its child. At most
 * `maxNodes` nodes and `maxDepth` levels; deeper lines are left out.
 */
export function parseOutline(s: string, maxNodes = MAX_NODES, maxDepth = MAX_DEPTH): SchemeNode[] {
  const roots: SchemeNode[] = [];
  const stack: { indent: number; node: SchemeNode }[] = [];
  let count = 0;
  for (const line of s.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseEntry(line);
    if (!entry.text) continue;
    const indent = indentOf(line);
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    if (stack.length >= maxDepth) continue;
    if (count >= maxNodes) break;
    const node: SchemeNode = { ...entry, children: [] };
    (stack.length ? stack[stack.length - 1]!.node.children : roots).push(node);
    stack.push({ indent, node });
    count++;
  }
  return roots;
}

export const MAX_STEPS = 5;
export const MAX_PER_STEP = 3;

/** Reads a chain: steps one per line or split by arrows, several causes of a step joined by " + ". */
export function parseSteps(s: string, maxSteps = MAX_STEPS, maxPerStep = MAX_PER_STEP): SchemeEntry[][] {
  return s
    .split("\n")
    .flatMap((line) => line.split(/\s*(?:→|⟶|->|=>)\s*/))
    .map((step) =>
      step
        .split(/\s\+\s/)
        .map(parseEntry)
        .filter((e) => e.text)
        .slice(0, maxPerStep),
    )
    .filter((step) => step.length)
    .slice(0, maxSteps);
}

// -- nodes -----------------------------------------------------------------------------------------

const PAD_X = 20;
const PAD_Y = 14;
const NAME_LH = 1.18;
const NOTE_LH = 1.25;
const NOTE_GAP = 6;

interface NodeText {
  name: string[];
  note: string[];
}

interface FittedNodes {
  px: number;
  notePx: number;
  texts: NodeText[];
  /** Height of every card (the same for all, so rows line up). */
  h: number;
}

const blockH = (t: NodeText, px: number, notePx: number): number =>
  t.name.length * px * NAME_LH + (t.note.length ? NOTE_GAP + t.note.length * notePx * NOTE_LH : 0);

/**
 * One text size for all cards of a scheme: the largest from `maxPx` down at which every name
 * takes at most `nameLines` lines, every note two, and the cards stay within `maxH`.
 */
function fitNodes(env: BuildEnv, entries: readonly SchemeEntry[], innerW: number, maxH: number, maxPx: number, nameLines = 2): FittedNodes {
  const { theme, lang, ctx } = env;
  const minPx = 14;
  let px = maxPx;
  for (;;) {
    const notePx = Math.max(13, px * 0.78);
    const texts = entries.map((e) => ({
      name: fitText(ctx, e.text || "·", theme.text.label, lang, innerW, nameLines + 1, px, px).lines,
      note: e.note ? fitText(ctx, e.note, theme.text.caption, lang, innerW, 3, notePx, notePx).lines : [],
    }));
    const h = Math.max(px * NAME_LH, ...texts.map((t) => blockH(t, px, notePx))) + PAD_Y * 2;
    const short = texts.every((t) => t.name.length <= nameLines && t.note.length <= 2);
    if ((short && h <= maxH) || px <= minPx) return { px, notePx, texts, h };
    px = Math.max(minPx, px * 0.92);
  }
}

/** Time a card takes to come in, by the character of the theme's motion. */
const nodeIn = (theme: Theme): number => Math.max(0.25, Math.min(1.2, theme.motion.in));

/** The texts of a card, centred in its box. */
function drawNodeText(ctx: Ctx2D, theme: Theme, box: Box, t: NodeText, fit: FittedNodes): void {
  const cx = box.x + box.w / 2;
  let y = box.y + (box.h - blockH(t, fit.px, fit.notePx)) / 2;
  t.name.forEach((line, i) => drawText(ctx, line, cx, y + fit.px * (0.86 + i * NAME_LH), theme.text.label, fit.px, { align: "center" }));
  y += t.name.length * fit.px * NAME_LH + NOTE_GAP;
  t.note.forEach((line, i) => drawText(ctx, line, cx, y + fit.notePx * (0.88 + i * NOTE_LH), theme.text.caption, fit.notePx, { align: "center" }));
}

/** A card with its texts, brought in by the theme from `start`; the texts follow the card. */
function nodeLayer(theme: Theme, box: Box, t: NodeText, fit: FittedNodes, emphasis: boolean, start: number, end: number): Layer {
  return {
    props: { ...appear(theme.motion, start, end), reveal: tween(start, start + nodeIn(theme), 0, 1, "out") },
    draw: (c, p) => {
      theme.scheme.node(c, box, p.reveal!, emphasis);
      c.save();
      c.globalAlpha *= clamp01(p.reveal! * 1.6 - 0.35);
      drawNodeText(c, theme, box, t, fit);
      c.restore();
    },
  };
}

/** A link drawn from t0 to t1. */
const linkLayer = (theme: Theme, pts: readonly ChartPoint[], t0: number, t1: number, arrow: boolean, end: number): Layer => ({
  props: { opacity: theme.motion.opacity(t0, end), share: tween(t0, Math.max(t0 + 0.05, t1), 0, 1, "inOut") },
  draw: (c, p) => theme.scheme.link(c, pts, p.share!, arrow),
});

// -- trees ---------------------------------------------------------------------------------------

interface Placed {
  node: SchemeNode;
  depth: number;
  /** Place along the row of leaves, in slots (a parent stands over the middle of its children). */
  pos: number;
  parent: number;
}

/** Places every node of the trees: leaves one slot apart, parents centred over their children. */
export function placeTree(roots: readonly SchemeNode[]): { placed: Placed[]; leaves: number; depths: number } {
  const placed: Placed[] = [];
  let leaf = 0;
  const visit = (node: SchemeNode, depth: number, parent: number): number => {
    const i = placed.length;
    placed.push({ node, depth, pos: 0, parent });
    if (!node.children.length) placed[i]!.pos = leaf++;
    else {
      const at = node.children.map((child) => visit(child, depth + 1, i));
      placed[i]!.pos = (at[0]! + at[at.length - 1]!) / 2;
    }
    return placed[i]!.pos;
  };
  roots.forEach((root) => visit(root, 0, -1));
  return { placed, leaves: Math.max(1, leaf), depths: Math.max(1, ...placed.map((p) => p.depth + 1)) };
}

const LEFT = 110;
const RIGHT = DESIGN_W - 110;
const BOTTOM = 995;

/**
 * A tree of cards: top-down with generations in rows (a family tree), or left to right with
 * levels in columns (a hierarchy). Generations appear one after another, each joined to its
 * parent by the theme's link: a stem, a bar over the children and a drop to each of them.
 */
function buildTree(params: TemplateParams, env: BuildEnv, key: string, across: boolean, emphasiseRoots: boolean): Layer[] {
  const { theme, duration: end } = env;
  const head = heading(env, text(params, "title"), "", end);
  const top = head.layers.length ? 265 : 110;
  const { placed, leaves, depths } = placeTree(parseOutline(text(params, key)));
  const marked = placed.some((p) => p.node.emphasis);
  const emphasis = placed.map((p) => p.node.emphasis || (!marked && emphasiseRoots && p.depth === 0));
  const boxes: Box[] = [];
  let fit: FittedNodes;
  if (!across) {
    const slot = Math.min(360, (RIGHT - LEFT) / leaves);
    const w = Math.min(400, slot - 26);
    fit = fitNodes(env, placed.map((p) => p.node), w - PAD_X * 2, Math.min(180, (BOTTOM - top) / depths - 46), 34);
    const pitch = depths > 1 ? Math.min(fit.h + 150, (BOTTOM - top - fit.h) / (depths - 1)) : 0;
    const y0 = top + (BOTTOM - top - fit.h - pitch * (depths - 1)) / 2;
    for (const p of placed) boxes.push({ x: DESIGN_W / 2 + (p.pos - (leaves - 1) / 2) * slot - w / 2, y: y0 + p.depth * pitch, w, h: fit.h });
  } else {
    const col = Math.min(500, (RIGHT - LEFT) / depths);
    const w = Math.max(160, Math.min(400, col - 90));
    const slot = Math.min(160, (BOTTOM - top) / leaves);
    fit = fitNodes(env, placed.map((p) => p.node), w - PAD_X * 2, slot - 30, 34);
    const x0 = DESIGN_W / 2 - (col * (depths - 1) + w) / 2;
    const midY = (top + BOTTOM) / 2;
    for (const p of placed) boxes.push({ x: x0 + p.depth * col, y: midY + (p.pos - (leaves - 1) / 2) * slot - fit.h / 2, w, h: fit.h });
  }

  // Timing: a generation every `gap` seconds, cards of one generation a little apart.
  const start = head.done + 0.1;
  const gap = Math.min(1.8, Math.max(0.8, (end - start - 2.2) / depths));
  const perDepth = new Map<number, number>();
  const seen = new Map<number, number>();
  placed.forEach((p) => perDepth.set(p.depth, (perDepth.get(p.depth) ?? 0) + 1));
  const at: number[] = [];
  const linkLen = Math.max(0.35, gap * 0.55);
  const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
  const links: Layer[] = [];
  placed.forEach((p, i) => {
    const rank = seen.get(p.depth) ?? 0;
    seen.set(p.depth, rank + 1);
    const stagger = Math.min(0.08, 0.3 / (perDepth.get(p.depth) ?? 1));
    const scheduled = start + p.depth * gap + rank * stagger;
    // A card never comes before the link that leads to it.
    at[i] = p.parent < 0 ? scheduled : Math.max(scheduled, at[p.parent]! + 0.3 + linkLen - 0.05);
  });
  placed.forEach((_p, i) => {
    const kids = placed.flatMap((q, k) => (q.parent === i ? [k] : []));
    if (!kids.length) return;
    const b = boxes[i]!;
    const t0 = at[i]! + 0.3;
    const [s1, s2] = [t0 + linkLen * 0.35, t0 + linkLen * 0.65];
    // Along the tree's axis: `main` runs from parent to child, `side` across the generation.
    const pt = (main: number, side: number): ChartPoint => (across ? [main, side] : [side, main]);
    const from = across ? b.x + b.w : b.y + b.h;
    const childEdge = across ? boxes[kids[0]!]!.x : boxes[kids[0]!]!.y;
    const mid = (from + childEdge) / 2;
    const centre = (k: number): number => (across ? boxes[k]!.y + boxes[k]!.h / 2 : boxes[k]!.x + boxes[k]!.w / 2);
    const own = centre(i);
    links.push(linkLayer(theme, [pt(from, own), pt(mid, own)], t0, s1, false, end));
    const sides = kids.map(centre);
    const lo = Math.min(...sides);
    const hi = Math.max(...sides);
    if (lo < own - 1) links.push(linkLayer(theme, [pt(mid, own), pt(mid, lo)], s1, s2, false, end));
    if (hi > own + 1) links.push(linkLayer(theme, [pt(mid, own), pt(mid, hi)], s1, s2, false, end));
    kids.forEach((_k, n) => links.push(linkLayer(theme, [pt(mid, sides[n]!), pt(childEdge, sides[n]!)], s2, t0 + linkLen, false, end)));
  });
  layers.push(...links);
  placed.forEach((_p, i) => layers.push(nodeLayer(theme, boxes[i]!, fit.texts[i]!, fit, emphasis[i]!, at[i]!, end)));
  return layers;
}

// -- templates -----------------------------------------------------------------------------------

export const familyTree: Template = {
  id: "family_tree",
  version: 1,
  category: "schemes",
  durationUs: 10_000_000,
  fullFrame: true,
  thumbAt: 7,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "people", kind: "multiline", max: 600 },
  ],
  build: (params, env) => ({ layers: buildTree(params, env, "people", false, false) }),
};

export const hierarchy: Template = {
  id: "hierarchy",
  version: 1,
  category: "schemes",
  durationUs: 9_000_000,
  fullFrame: true,
  thumbAt: 6.5,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "outline", kind: "multiline", max: 600 },
  ],
  build: (params, env) => ({ layers: buildTree(params, env, "outline", true, true) }),
};

export const causeEffect: Template = {
  id: "cause_effect",
  version: 1,
  category: "schemes",
  durationUs: 9_000_000,
  fullFrame: true,
  thumbAt: 7,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "steps", kind: "multiline", max: 500 },
  ],
  build(params, env) {
    const { theme, duration: end } = env;
    const head = heading(env, text(params, "title"), "", end);
    const top = head.layers.length ? 265 : 110;
    const steps = parseSteps(text(params, "steps"));
    const n = Math.max(1, steps.length);
    const col = (RIGHT - LEFT) / n;
    const w = Math.min(440, col - 100);
    const most = Math.max(1, ...steps.map((s) => s.length));
    const slot = Math.min(300, (BOTTOM - top) / most);
    const fit = fitNodes(env, steps.flat(), w - PAD_X * 2, Math.min(260, slot - 40), 40, 3);
    const pitch = Math.min(slot, fit.h + 60);
    const midY = (top + BOTTOM) / 2;
    const marked = steps.flat().some((e) => e.emphasis);
    const start = head.done + 0.1;
    const gap = Math.min(1.8, Math.max(0.9, (end - start - 2.2) / n));
    const boxes = steps.map((step, i) =>
      step.map((_e, k) => ({ x: LEFT + col * (i + 0.5) - w / 2, y: midY + (k - (step.length - 1) / 2) * pitch - fit.h / 2, w, h: fit.h })),
    );
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    // Arrows from every cause of a step to every effect of the next.
    for (let i = 0; i + 1 < steps.length; i++) {
      const t0 = start + i * gap + 0.35;
      const t1 = start + (i + 1) * gap - 0.05;
      for (const a of boxes[i]!)
        for (const b of boxes[i + 1]!) {
          const pts: ChartPoint[] = [
            [a.x + a.w + 16, a.y + a.h / 2],
            [b.x - 16, b.y + b.h / 2],
          ];
          layers.push(linkLayer(theme, pts, t0, t1, true, end));
        }
    }
    let flat = 0;
    steps.forEach((step, i) =>
      step.forEach((e, k) => {
        const emphasis = marked ? e.emphasis : i === steps.length - 1;
        layers.push(nodeLayer(theme, boxes[i]![k]!, fit.texts[flat++]!, fit, emphasis, start + i * gap + k * 0.12, end));
      }),
    );
    return { layers };
  },
};
