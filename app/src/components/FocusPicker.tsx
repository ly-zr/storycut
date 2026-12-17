import { useTranslation } from "react-i18next";
import type { Clip, Track } from "../engine/types";
import { clipEnd, clipLength } from "../lib/compositor";
import { isShortProject } from "../lib/frame";
import { motionOf, pictureSize, pointOnPicture, setMotion } from "../lib/motionEdit";
import { normalizeTransform } from "../lib/transform";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

/**
 * "Point on the preview" (roadmap 2026-12-16): while picking, a click on the frame becomes the
 * focus point of the selected picture, and the camera moves in towards it. The point is stored
 * in the motion, so the preview and the export show the same thing.
 */
export function FocusPicker({ w, h }: { w: number; h: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const selected = useEditor((s) => s.selected);
  const picking = useEditor((s) => s.pickingFocus);
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);

  if (!project || !picking || playing || selected.size !== 1) return null;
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
  if (!src) return null;
  const motion = motionOf(clip);
  const k = (time - clip.start_us) / Math.max(1, clipLength(clip));
  const tr = normalizeTransform(clip.transform);
  const focus = motion?.focus;

  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // Back through the clip's own placement (move and scale) to the picture's frame.
    const u = ((e.clientX - r.left) / r.width - 0.5 - tr.x) / tr.scale + 0.5;
    const v = ((e.clientY - r.top) / r.height - 0.5 - tr.y) / tr.scale + 0.5;
    const point = pointOnPicture(motion, k, src[0], src[1], resolution[0] / resolution[1], u, v);
    const options = { resolution, lively: isShortProject(project) };
    useProject.getState().edit("history.motion", (tl) => setMotion(tl, new Set([clip.id]), { pattern: "zoom_in", focus: point }, project.assets, options));
    useEditor.getState().setPickingFocus(false);
  };

  // Where the current focus point sits in the frame now, to show it.
  let dot: [number, number] | null = null;
  if (focus && motion) {
    const a = pointOnPicture(motion, k, src[0], src[1], resolution[0] / resolution[1], 0, 0);
    const b = pointOnPicture(motion, k, src[0], src[1], resolution[0] / resolution[1], 1, 1);
    if (b.cx > a.cx && b.cy > a.cy) {
      const u = (focus.cx - a.cx) / (b.cx - a.cx);
      const v = (focus.cy - a.cy) / (b.cy - a.cy);
      dot = [((u - 0.5) * tr.scale + 0.5 + tr.x) * w, ((v - 0.5) * tr.scale + 0.5 + tr.y) * h];
    }
  }

  return (
    <svg className="focus-picker" viewBox={`0 0 ${w} ${h}`} onClick={pick}>
      <title>{t("kenBurns.pickHint")}</title>
      {dot && <circle className="focus-dot" cx={dot[0]} cy={dot[1]} r={9} />}
    </svg>
  );
}
