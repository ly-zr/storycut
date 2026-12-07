import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { setGraphicParams } from "../motion/edit";
import { paramsOf, TEMPLATES } from "../motion/graphics";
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

/** Texts of a graphics clip in the inspector. */
export function GraphicsFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl) return <p className="faint small">{t("motion.unknown", { id: clip.template_id })}</p>;
  const values = paramsOf(clip);
  return (
    <>
      <div className="small">{t(`motion.templates.${tpl.id}`)}</div>
      {tpl.params.map((spec) => (
        <ParamField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
      ))}
      {tpl.params.some((p) => p.kind === "multiline") && <span className="faint small">{t("motion.textHint")}</span>}
    </>
  );
}
