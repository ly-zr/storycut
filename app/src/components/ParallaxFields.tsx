import { Layers, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset } from "../engine/types";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import {
  applyParallax,
  PARALLAX_STRENGTHS,
  parallaxAsset,
  parallaxOf,
  parallaxParams,
  removeParallax,
  type ParallaxResult,
  type ParallaxStrength,
} from "../lib/parallax";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/** "2.5D parallax" of a picture clip, and the way back to the picture (ADR 0053). */
export function ParallaxFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.parallax);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const [strength, setStrength] = useState<ParallaxStrength>("medium");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mark = parallaxOf(clip);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!available || !directory || (!mark && asset?.kind !== "image")) return null;
  const resolution = project.settings.resolution;

  const make = async () => {
    const params = parallaxParams(project, directory, clip, strength);
    if (!params || !asset) return;
    setBusy(true);
    setError(null);
    try {
      const job = await submitProjectJob("image.parallax", params);
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const video = parallaxAsset(newId(), asset, done.result as unknown as ParallaxResult);
      const { update, edit } = useProject.getState();
      if (!applyParallax(useProject.getState().project!.timeline, clip.id, video, resolution, strength)) {
        throw new Error(t("parallax.changed"));
      }
      // The new asset is not part of the undo history, as with replaced pictures.
      update((p) => ({ ...p, assets: { ...p.assets, [video.id]: video } }));
      edit("history.parallax", (tl) => applyParallax(tl, clip.id, video, resolution, strength));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = () =>
    useProject.getState().edit("history.parallaxOff", (tl) => removeParallax(tl, clip.id, useProject.getState().project!.assets, resolution));

  return (
    <div className="inspector-field">
      <span className="faint small">{t("parallax.title")}</span>
      {mark ? (
        <>
          <p className="small">{t("parallax.made", { strength: t(`parallax.strengths.${mark.strength}`) })}</p>
          <button className="btn small" disabled={locked} onClick={undo}>
            <Undo2 size={13} />
            {t("parallax.remove")}
          </button>
        </>
      ) : (
        <>
          <select className="select small" value={strength} disabled={busy || locked} onChange={(e) => setStrength(e.target.value as ParallaxStrength)}>
            {PARALLAX_STRENGTHS.map((s) => (
              <option key={s} value={s}>
                {t(`parallax.strengths.${s}`)}
              </option>
            ))}
          </select>
          <button className="btn small" disabled={busy || locked} onClick={make} title={t("parallax.hint")}>
            {busy ? <Loader2 size={13} className="spin" /> : <Layers size={13} />}
            {busy ? t("parallax.making") : t("parallax.make")}
          </button>
        </>
      )}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
