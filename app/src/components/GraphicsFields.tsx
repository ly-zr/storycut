import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { setGraphicParams } from "../motion/edit";
import { paramsOf, TEMPLATES } from "../motion/graphics";
import { formatPosition, positionValues } from "../motion/templates/accents";
import type { ParamSpec } from "../motion/types";
import { useProject } from "../state/projectStore";

/** One text of a graphics clip; the change is one undo step, made when the field is left. */
function ParamField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // Another clip, or undo: the field follows the project.
    setShown(value);
    setDraft(value);
  }
  const commit = () => {
    if (draft !== value) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: draft }));
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      setDraft(value);
      e.currentTarget.blur();
    }
    if (e.key === "Enter" && (spec.kind === "text" || e.ctrlKey || e.metaKey)) e.currentTarget.blur();
  };
  const label = t(`motion.params.${spec.key}`);
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  return (
    <label className="inspector-field">
      <span className="faint small">{label}</span>
      {hint && <span className="faint small">{hint}</span>}
      {spec.kind === "multiline" ? (
        <textarea
          className="input subtitle-text"
          rows={spec.max > 480 ? 7 : spec.max > 240 ? 4 : 2}
          maxLength={spec.max}
          value={draft}
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={keys}
        />
      ) : (
        <input
          className="input"
          maxLength={spec.max}
          value={draft}
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={keys}
        />
      )}
    </label>
  );
}

const POSITION_KEYS = ["x", "y", "w", "h"] as const;

/**
 * A place on the frame (point: x, y; area: x, y, w, h), in per cent; each number is one undo
 * step, made when its field is left.
 */
function PositionField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const kind = spec.kind === "point" ? "point" : "area";
  const values = positionValues(kind, value);
  const commit = (i: number, raw: string) => {
    const v = Number(raw.replace(",", "."));
    if (!Number.isFinite(v)) return;
    const next = [...values];
    next[i] = v;
    // The template keeps the box inside the frame; the field shows what it reads.
    const text = formatPosition(positionValues(kind, formatPosition(next)));
    if (text !== value) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: text }));
  };
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  return (
    <div className="inspector-field">
      <span className="faint small">{t(`motion.params.${spec.key}`)}</span>
      {hint && <span className="faint small">{hint}</span>}
      <div className="row">
        {values.map((v, i) => (
          <label key={`${clip.id}:${spec.key}:${i}:${v}`} className="inspector-field">
            <span className="faint small">{t(`motion.position.${POSITION_KEYS[i]}`)}</span>
            <input
              className="input"
              type="number"
              min={0}
              max={100}
              step={0.5}
              defaultValue={Math.round(v * 10) / 10}
              disabled={locked}
              onBlur={(e) => commit(i, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

/** Texts of a graphics clip in the inspector. */
export function GraphicsFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl) return <p className="faint small">{t("motion.unknown", { id: clip.template_id })}</p>;
  const values = paramsOf(clip);
  return (
    <>
      <div className="small">{t(`motion.templates.${tpl.id}`)}</div>
      {tpl.params.map((spec) =>
        spec.kind === "point" || spec.kind === "area" ? (
          <PositionField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ) : (
          <ParamField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ),
      )}
      {tpl.params.some((p) => p.kind === "multiline") && <span className="faint small">{t("motion.textHint")}</span>}
    </>
  );
}
