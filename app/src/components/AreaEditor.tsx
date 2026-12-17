import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { clipEnd } from "../lib/compositor";
import { areaOf, clampArea, setArea, type AreaBox } from "../lib/motionEdit";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

interface Drag {
  mode: "draw" | "move" | "scale";
  start: [number, number];
  base: AreaBox;
}

const HANDLE = 7;

/**
 * "Highlight an area" on the preview (ADR 0115): drag on the frame to outline a part of the
 * selected picture, drag the outline to move it, its corner to resize it. Outside it the frame
 * darkens through the "area" filter, so the preview and the export show the same thing. One
 * drag is one undo step.
 */
export function AreaEditor({ w, h }: { w: number; h: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const selected = useEditor((s) => s.selected);
  const on = useEditor((s) => s.editingArea);
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  // The box being drawn, before it has a size worth storing.
  const [draft, setDraft] = useState<AreaBox | null>(null);

  if (!project || !on || playing || selected.size !== 1) return null;
  let clip: Clip | null = null;
  for (const track of project.timeline.tracks) {
    if (track.locked || track.hidden) continue;
    const found = track.clips.find((c) => selected.has(c.id) && c.asset_id && time >= c.start_us && time < clipEnd(c));
    if (found) clip = found;
  }
  if (!clip) return null;
  const id = clip.id;
  const area = draft ?? areaOf(clip);

  const toFrame = (e: React.PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };

  const begin = (mode: Drag["mode"]) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers: the drag still works while over the editor.
    }
    const start = toFrame(e);
    drag.current = { mode, start, base: area ?? { x: start[0], y: start[1], w: 0, h: 0 } };
    useProject.getState().beginGesture();
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [u, v] = toFrame(e);
    const b = d.base;
    let next: AreaBox;
    if (d.mode === "draw") {
      const [u0, v0] = d.start;
      next = { x: (u0 + u) / 2, y: (v0 + v) / 2, w: Math.abs(u - u0), h: Math.abs(v - v0) };
    } else if (d.mode === "move") {
      next = { ...b, x: b.x + u - d.start[0], y: b.y + v - d.start[1] };
    } else {
      // The bottom-right corner; the top-left stays put.
      const left = b.x - b.w / 2;
      const top = b.y - b.h / 2;
      const nw = Math.max(0.02, u - left);
      const nh = Math.max(0.02, v - top);
      next = { x: left + nw / 2, y: top + nh / 2, w: nw, h: nh };
    }
    if (d.mode === "draw" && (next.w < 0.02 || next.h < 0.02)) {
      setDraft(next);
      return;
    }
    setDraft(null);
    useProject.getState().gesture((tl) => setArea(tl, new Set([id]), clampArea(next)));
  };

  const end = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    setDraft(null);
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
    useProject.getState().endGesture("history.area");
  };

  const box = area && { x: (area.x - area.w / 2) * w, y: (area.y - area.h / 2) * h, w: area.w * w, h: area.h * h };
  return (
    <svg ref={svgRef} className="area-editor" viewBox={`0 0 ${w} ${h}`} onPointerDown={begin("draw")} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <title>{t("area.drawHint")}</title>
      {box && (
        <g>
          <rect className="area-body" x={box.x} y={box.y} width={box.w} height={box.h} onPointerDown={begin("move")}>
            <title>{t("area.dragHint")}</title>
          </rect>
          <rect className="area-handle" x={box.x + box.w - HANDLE} y={box.y + box.h - HANDLE} width={HANDLE * 2} height={HANDLE * 2} onPointerDown={begin("scale")} />
        </g>
      )}
    </svg>
  );
}
