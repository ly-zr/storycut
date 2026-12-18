import { Loader2, Palette, Sparkles, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset } from "../engine/types";
import { submitProjectJob, useJob, waitForJob } from "../lib/jobs";
import {
  applyRestore,
  clipZoom,
  colorizeParams,
  removeRestore,
  restoredAsset,
  restoreOf,
  upscaleParams,
  wantedFactor,
  type ColorizeResult,
  type RestoreStep,
  type UpscaleResult,
} from "../lib/restore";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/**
 * "Photo restoration" of a picture clip: Real-ESRGAN upscale (ADR 0054), DDColor colorization
 * (ADR 0055) and the way back to the original.
 */
export function RestoreFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const canUpscale = useEngine((s) => !!s.client?.capabilities.upscale);
  const canColorize = useEngine((s) => !!s.client?.capabilities.colorize);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const [busy, setBusy] = useState<RestoreStep | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mark = restoreOf(clip);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if ((!canUpscale && !canColorize) || !directory || asset?.kind !== "image") return null;
  const factor = wantedFactor(asset, project.settings.resolution, clipZoom(clip));
  const sharp = factor <= 1.05;

  const run = async (step: RestoreStep) => {
    const kind = step === "upscaled" ? "image.upscale" : "image.colorize";
    const params = step === "upscaled" ? upscaleParams(project, directory, clip) : colorizeParams(project, directory, clip);
    if (!params) return;
    setBusy(step);
    setError(null);
    setNote(null);
    try {
      const submitted = await submitProjectJob(kind, params);
      setJobId(submitted.id);
      const done = await waitForJob(submitted.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const result = done.result as unknown as UpscaleResult | ColorizeResult;
      const made = restoredAsset(newId(), asset, result);
      if (!made) {
        setNote(step === "upscaled" ? t("restore.enough") : t("restore.inColor"));
        return;
      }
      const from: [number, number] = [asset.width ?? result.from[0], asset.height ?? result.from[1]];
      const { update, edit } = useProject.getState();
      const apply = (tl: Parameters<typeof applyRestore>[0]) => applyRestore(tl, clip.id, asset.id, made, from, step);
      if (!apply(useProject.getState().project!.timeline)) throw new Error(t("restore.changed"));
      // The new asset is not part of the undo history, as with replaced pictures.
      update((p) => ({ ...p, assets: { ...p.assets, [made.id]: made } }));
      edit(step === "upscaled" ? "history.upscale" : "history.colorize", apply);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setJobId(null);
    }
  };

  const undo = () => useProject.getState().edit("history.restoreOff", (tl) => removeRestore(tl, clip.id, useProject.getState().project!.assets));

  const size = (w: number | null | undefined, h: number | null | undefined) => `${w ?? "?"}×${h ?? "?"}`;
  const percent = job && job.progress > 0 && job.progress < 1 ? ` ${Math.round(job.progress * 100)}%` : "";

  return (
    <div className="inspector-field">
      <span className="faint small">{t("restore.title")}</span>
      {mark?.upscaled ? (
        <p className="small">{t("restore.made", { from: size(...mark.from), to: size(asset.width, asset.height) })}</p>
      ) : (
        canUpscale && <p className="small">{sharp ? t("restore.enough") : t("restore.small", { size: size(asset.width, asset.height), factor: Math.min(4, factor).toFixed(1) })}</p>
      )}
      {mark?.colorized && <p className="small">{t("restore.colorized")}</p>}
      <div className="row wrap">
        {canColorize && !mark?.colorized && (
          <button className="btn small" disabled={!!busy || locked} onClick={() => run("colorized")} title={t("restore.colorizeHint")}>
            {busy === "colorized" ? <Loader2 size={13} className="spin" /> : <Palette size={13} />}
            {busy === "colorized" ? t("restore.colorizing") + percent : t("restore.colorize")}
          </button>
        )}
        {canUpscale && !sharp && !mark?.upscaled && (
          <button className="btn small" disabled={!!busy || locked} onClick={() => run("upscaled")} title={t("restore.hint")}>
            {busy === "upscaled" ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
            {busy === "upscaled" ? t("restore.making") + percent : t("restore.upscale")}
          </button>
        )}
        {mark && (
          <button className="btn small" disabled={!!busy || locked} onClick={undo}>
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
