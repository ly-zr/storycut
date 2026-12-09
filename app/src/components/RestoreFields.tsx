import { Loader2, Sparkles, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset } from "../engine/types";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { applyUpscale, clipZoom, removeRestore, restoreOf, upscaledAsset, upscaleParams, wantedFactor, type UpscaleResult } from "../lib/restore";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/** "Photo restoration" of a picture clip: Real-ESRGAN upscale and the way back (ADR 0054). */
export function RestoreFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.upscale);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mark = restoreOf(clip);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!available || !directory || asset?.kind !== "image") return null;
  const factor = wantedFactor(asset, project.settings.resolution, clipZoom(clip));
  const sharp = factor <= 1.05;

  const make = async () => {
    const params = upscaleParams(project, directory, clip);
    if (!params) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const job = await submitProjectJob("image.upscale", params);
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const result = done.result as unknown as UpscaleResult;
      const larger = upscaledAsset(newId(), asset, result);
      if (!larger) {
        setNote(t("restore.enough"));
        return;
      }
      const from: [number, number] = [asset.width ?? result.from[0], asset.height ?? result.from[1]];
      const { update, edit } = useProject.getState();
      if (!applyUpscale(useProject.getState().project!.timeline, clip.id, asset.id, larger, from)) throw new Error(t("restore.changed"));
      // The new asset is not part of the undo history, as with replaced pictures.
      update((p) => ({ ...p, assets: { ...p.assets, [larger.id]: larger } }));
      edit("history.upscale", (tl) => applyUpscale(tl, clip.id, asset.id, larger, from));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = () => useProject.getState().edit("history.restoreOff", (tl) => removeRestore(tl, clip.id, useProject.getState().project!.assets));

  const size = (w: number | null | undefined, h: number | null | undefined) => `${w ?? "?"}×${h ?? "?"}`;

  return (
    <div className="inspector-field">
      <span className="faint small">{t("restore.title")}</span>
      {mark ? (
        <p className="small">{t("restore.made", { from: size(...mark.from), to: size(asset.width, asset.height) })}</p>
      ) : (
        <p className="small">{sharp ? t("restore.enough") : t("restore.small", { size: size(asset.width, asset.height), factor: Math.min(4, factor).toFixed(1) })}</p>
      )}
      <div className="row wrap">
        {!sharp && !mark && (
          <button className="btn small" disabled={busy || locked} onClick={make} title={t("restore.hint")}>
            {busy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
            {busy ? t("restore.making") : t("restore.upscale")}
          </button>
        )}
        {mark && (
          <button className="btn small" disabled={busy || locked} onClick={undo}>
            <Undo2 size={13} />
            {t("restore.remove")}
          </button>
        )}
      </div>
      {note && <p className="small faint">{note}</p>}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
