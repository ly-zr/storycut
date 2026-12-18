import { SquareDashed, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { areaOf, areaParam, setArea } from "../lib/motionEdit";
import { newId } from "../lib/editorActions";
import { insertGraphic } from "../motion/edit";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { NumberField } from "./NumberField";

/**
 * "Highlight an area" of one picture (ADR 0115): outline it on the preview, set how much the
 * rest darkens, remove it, or add a callout (an outline with a caption) on the graphics track.
 */
export function AreaFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const on = useEditor((s) => s.editingArea);
  const setOn = useEditor((s) => s.setEditingArea);
  const [caption, setCaption] = useState("");
  const area = areaOf(clip);
  const ids = new Set([clip.id]);

  const addCallout = () => {
    if (!area) return;
    edit("history.insert", (tl) => insertGraphic(tl, "detail_outline", clip.start_us, { area: areaParam(area), label: caption.trim() }, newId("clip"), newId("clip"))?.timeline ?? null);
    setCaption("");
  };

  return (
    <details className="motion-frames" open={on || undefined}>
      <summary className="small">{t("area.title")}</summary>
      <button className={`btn small${on ? " active" : ""}`} disabled={locked} title={t("area.hint")} onClick={() => setOn(!on)}>
        <SquareDashed size={13} />
        {t(on ? "area.done" : "area.onPreview")}
      </button>
      {area && (
        <>
          <div className="row">
            <span className="faint small">{t("area.dim")}</span>
            <NumberField
              value={Math.round(area.amount * 100)}
              step={5}
              min={5}
              max={100}
              suffix="%"
              onCommit={(v) => edit("history.area", (tl) => setArea(tl, ids, area, v / 100))}
            />
            <button className="btn small" disabled={locked} title={t("area.remove")} onClick={() => edit("history.area", (tl) => setArea(tl, ids, null))}>
              <X size={13} />
            </button>
          </div>
          <div className="row">
            <input value={caption} maxLength={80} placeholder={t("area.captionPlaceholder")} aria-label={t("area.caption")} onChange={(e) => setCaption(e.target.value)} />
            <button className="btn small" disabled={locked} title={t("area.addCaptionHint")} onClick={addCallout}>
              {t("area.addCaption")}
            </button>
          </div>
        </>
      )}
      <p className="faint small">{t("area.hint")}</p>
    </details>
  );
}
