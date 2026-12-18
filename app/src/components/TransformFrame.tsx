import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { Transform } from "../engine/types";
import { clipEnd } from "../lib/compositor";
import { setTransform } from "../lib/edit";
import { normalizeTransform, placedCorners, wrapDegrees } from "../lib/transform";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

type Mode = "move" | "scale" | "rotate";

interface Drag {
  mode: Mode;
  start: [number, number];
  base: Transform;
  centre: [number, number];
}

/** Snapping: the centre of the frame (in output pixels) and rotation steps with Shift. */
const SNAP = 8;
const ROTATE_STEP = 15;
const HANDLE = 7;
const ROTATE_ARM = 34;

/**
 * The frame of the selected clip over the preview (docs/timeline.md, ADR 0014): drag inside to
 * move, a corner to scale, the round handle to rotate (Shift: 15° steps). A drag is one undo
 * step. Shown while paused, for one selected clip of the main video track under the playhead.
 * `w`×`h` is the preview canvas size; the frame uses its pixels.
 */
export function TransformFrame({ w, h }: { w: number; h: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const selected = useEditor((s) => s.selected);
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);

  if (!project || playing || selected.size !== 1) return null;
  const track = project.timeline.tracks.find((tr) => tr.kind === "main_video");
  if (!track || track.locked || track.hidden) return null;
  const clip = track.clips.find((c) => selected.has(c.id));
  if (!clip || time < clip.start_us || time >= clipEnd(clip)) return null;

  const tr = normalizeTransform(clip.transform);
  const corners = placedCorners(tr, w, h);
  const centre: [number, number] = [w / 2 + tr.x * w, h / 2 + tr.y * h];
  const rad = (tr.rotation * Math.PI) / 180;
  const topMid: [number, number] = [(corners[0]![0] + corners[1]![0]) / 2, (corners[0]![1] + corners[1]![1]) / 2];
  const knob: [number, number] = [topMid[0] + Math.sin(rad) * ROTATE_ARM, topMid[1] - Math.cos(rad) * ROTATE_ARM];
  const ids = new Set([clip.id]);

  const toView = (e: React.PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * w, ((e.clientY - r.top) / r.height) * h];
  };

  const begin = (mode: Mode) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already released pointers: the drag still works while over the frame.
    }
    drag.current = { mode, start: toView(e), base: tr, centre };
    useProject.getState().beginGesture();
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [px, py] = toView(e);
    const [sx, sy] = d.start;
    const [cx, cy] = d.centre;
    let patch: Partial<Transform>;
    if (d.mode === "move") {
      let nx = cx + px - sx;
      let ny = cy + py - sy;
      if (Math.abs(nx - w / 2) < SNAP) nx = w / 2;
      if (Math.abs(ny - h / 2) < SNAP) ny = h / 2;
      patch = { x: (nx - w / 2) / w, y: (ny - h / 2) / h };
    } else if (d.mode === "scale") {
      const from = Math.hypot(sx - cx, sy - cy);
      const to = Math.hypot(px - cx, py - cy);
      let scale = from > 1 ? (d.base.scale * to) / from : d.base.scale;
      if (Math.abs(scale - 1) < 0.02) scale = 1;
      patch = { scale };
    } else {
      const turn = (Math.atan2(py - cy, px - cx) - Math.atan2(sy - cy, sx - cx)) * (180 / Math.PI);
      let rotation = wrapDegrees(d.base.rotation + turn);
      if (e.shiftKey) rotation = wrapDegrees(Math.round(rotation / ROTATE_STEP) * ROTATE_STEP);
      patch = { rotation };
    }
    useProject.getState().gesture((tl) => setTransform(tl, ids, () => patch));
  };

  const end = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
    useProject.getState().endGesture("history.transform");
  };

  const points = corners.map(([x, y]) => `${x},${y}`).join(" ");
  return (
    <svg
      ref={svgRef}
      className="transform-frame"
      viewBox={`0 0 ${w} ${h}`}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <polygon className="transform-body" points={points} onPointerDown={begin("move")}>
        <title>{t("transform.dragHint")}</title>
      </polygon>
      <line className="transform-arm" x1={topMid[0]} y1={topMid[1]} x2={knob[0]} y2={knob[1]} />
      {corners.map(([x, y], i) => (
        <rect key={i} className="transform-handle scale" x={x - HANDLE} y={y - HANDLE} width={HANDLE * 2} height={HANDLE * 2} onPointerDown={begin("scale")} />
      ))}
      <circle className="transform-handle rotate" cx={knob[0]} cy={knob[1]} r={HANDLE} onPointerDown={begin("rotate")}>
        <title>{t("transform.rotateHint")}</title>
      </circle>
    </svg>
  );
}
