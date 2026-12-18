import { useTranslation } from "react-i18next";
import type { Clip, Transform } from "../engine/types";
import { setTransform } from "../lib/edit";
import { isTransformIdentity, normalizeTransform, TRANSFORM_LIMITS } from "../lib/transform";
import { useProject } from "../state/projectStore";
import { NumberField } from "./NumberField";

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;
const CROP_SIDES = ["left", "top", "right", "bottom"] as const;

/**
 * Scale, position, rotation and crop of the selected picture clips (docs/timeline.md, ADR 0014).
 * Shows the first clip's values; a change applies to all selected clips as one undo step. The
 * frame on the preview changes the same values with the mouse.
 */
export function TransformPanel({ clips }: { clips: Clip[] }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const ids = new Set(clips.map((c) => c.id));
  const tr = normalizeTransform(clips[0]!.transform);
  const L = TRANSFORM_LIMITS;

  const change = (patch: (current: Transform) => Partial<Transform>) =>
    edit("history.transform", (tl) => setTransform(tl, ids, patch));

  const percent = (label: string, value: number, min: number, max: number, set: (v: number, current: Transform) => Partial<Transform>, suffix = "%") => (
    <label className="inspector-field" key={label}>
      <span className="faint small">{label}</span>
      <NumberField value={round(value * 100, 1)} step={1} min={min * 100} max={max * 100} suffix={suffix} onCommit={(v) => change((current) => set(v / 100, current))} />
    </label>
  );

  return (
    <div className="filter-panel">
      <div className="small filter-panel-title">{t("transform.title")}</div>
      {percent(t("transform.scale"), tr.scale, L.scale.min, L.scale.max, (v) => ({ scale: v }))}
      {percent(t("transform.x"), tr.x, L.x.min, L.x.max, (v) => ({ x: v }))}
      {percent(t("transform.y"), tr.y, L.y.min, L.y.max, (v) => ({ y: v }))}
      <label className="inspector-field">
        <span className="faint small">{t("transform.rotation")}</span>
        <NumberField value={round(tr.rotation, 1)} step={1} min={L.rotation.min} max={L.rotation.max} suffix="°" onCommit={(v) => change(() => ({ rotation: v }))} />
      </label>
      <div className="small faint">{t("transform.crop")}</div>
      {CROP_SIDES.map((side, i) =>
        percent(t(`transform.sides.${side}`), tr.crop[i]!, L.crop.min, L.crop.max, (v, current) => {
          const crop = [...current.crop] as Transform["crop"];
          crop[i] = v;
          return { crop };
        }),
      )}
      <p className="faint small">{t("transform.hint")}</p>
      <div className="filter-actions">
        <button className="btn small" disabled={isTransformIdentity(tr)} onClick={() => change(() => normalizeTransform(null))}>
          {t("transform.reset")}
        </button>
        <button className="btn small" disabled={tr.crop.every((v) => v === 0)} onClick={() => change(() => ({ crop: [0, 0, 0, 0] }))}>
          {t("transform.resetCrop")}
        </button>
      </div>
    </div>
  );
}
