import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset, Track } from "../engine/types";
import { clipEnd } from "../lib/compositor";
import { viewRect, type Rect, type Viewpoint } from "../lib/kenBurns";
import { motionOf, pictureSize, rectToView, setMotionFrames } from "../lib/motionEdit";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";

type End = "from" | "to";
interface Drag {
  end: End;
  mode: "move" | "scale";
  start: [number, number];
  base: Rect;
}

const HANDLE = 7;

/**
 * Frames "start → end" on the preview (roadmap 2026-12-16): the whole picture is shown with the
 * two windows of its motion over it; drag a window to move it, its corner to resize it. A drag
 * is one undo step and turns the motion into own frames ("custom").
 */
export function FramesEditor({ w, h }: { w: number; h: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const selected = useEditor((s) => s.selected);
  const on = useEditor((s) => s.editingFrames);
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);

  if (!project || !on || playing || selected.size !== 1) return null;
  let found: { clip: Clip; track: Track } | null = null;
  for (const track of project.timeline.tracks) {
    if (track.locked || track.hidden) continue;
    const clip = track.clips.find((c) => selected.has(c.id) && time >= c.start_us && time < clipEnd(c));
    if (clip) found = { clip, track };
  }
  if (!found) return null;
  const { clip, track } = found;
  const resolution = project.settings.resolution;
  const src = pictureSize(clip, track, project.assets, resolution);
  const motion = motionOf(clip);
  if (!src || !motion) return null;
  const [srcW, srcH] = src;
  const aspect = resolution[0] / resolution[1];
  // The whole picture, fitted into the preview.
  const s = Math.min(w / srcW, h / srcH);
  const ox = (w - srcW * s) / 2;
  const oy = (h - srcH * s) / 2;
  const views: Record<End, Viewpoint> = { from: motion.from, to: motion.to };
  const rects: Record<End, Rect> = { from: viewRect(motion.from, srcW, srcH, aspect), to: viewRect(motion.to, srcW, srcH, aspect) };

  const toPicture = (e: React.PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [(((e.clientX - r.left) / r.width) * w - ox) / s, (((e.clientY - r.top) / r.height) * h - oy) / s];
  };

  const begin = (end: End, mode: Drag["mode"]) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers: the drag still works while over the editor.
    }
    drag.current = { end, mode, start: toPicture(e), base: rects[end] };
    useProject.getState().beginGesture();
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [px, py] = toPicture(e);
    const b = d.base;
    let next: Rect;
    if (d.mode === "move") {
      next = { ...b, x: b.x + px - d.start[0], y: b.y + py - d.start[1] };
    } else {
      // The bottom-right corner; the window keeps the frame's shape, top-left stays put.
      const nw = Math.max(32, px - b.x);
      next = { x: b.x, y: b.y, w: nw, h: nw / aspect };
    }
    const view = rectToView(next, srcW, srcH, aspect);
    const from = d.end === "from" ? view : views.from;
    const to = d.end === "to" ? view : views.to;
    useProject.getState().gesture((tl) => setMotionFrames(tl, clip.id, from, to, project.assets));
  };

  const end = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
    useProject.getState().endGesture("history.motion");
  };

  const asset = project.assets[clip.asset_id!] as MediaAsset;
  const box = (r: Rect) => ({ x: ox + r.x * s, y: oy + r.y * s, w: r.w * s, h: r.h * s });
  return (
    <div className="frames-editor">
      <div className="frames-picture" style={{ left: `${(ox / w) * 100}%`, top: `${(oy / h) * 100}%`, width: `${((srcW * s) / w) * 100}%`, height: `${((srcH * s) / h) * 100}%` }}>
        <AssetThumb asset={asset} />
      </div>
      <svg ref={svgRef} className="frames-svg" viewBox={`0 0 ${w} ${h}`} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {(["from", "to"] as const).map((k) => {
          const r = box(rects[k]);
          return (
            <g key={k} className={`frames-window ${k}`}>
              <rect className="frames-body" x={r.x} y={r.y} width={r.w} height={r.h} onPointerDown={begin(k, "move")}>
                <title>{t("kenBurns.framesDragHint")}</title>
              </rect>
              <text className="frames-label" x={r.x + 6} y={r.y + 18}>
                {t(`kenBurns.${k}`)}
              </text>
              <rect className="frames-handle" x={r.x + r.w - HANDLE} y={r.y + r.h - HANDLE} width={HANDLE * 2} height={HANDLE * 2} onPointerDown={begin(k, "scale")} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
