import { Clapperboard, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { Clip, MediaAsset } from "../engine/types";
import {
  ANIMATE_SIZES,
  animateAsset,
  animateBlocker,
  animateOf,
  animateParams,
  applyAnimate,
  defaultMotionPrompt,
  removeAnimate,
  type AnimateResult,
  type AnimateSize,
} from "../lib/animate";
import i18n from "../i18n";
import { submitProjectJob, useJob, waitForJob } from "../lib/jobs";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/**
 * Running image.animate jobs by clip, outside the component: a clip takes many minutes, and
 * the result must reach the timeline even if the inspector shows another clip meanwhile.
 */
const usePending = create<{ jobs: Record<string, string>; errors: Record<string, string> }>(() => ({ jobs: {}, errors: {} }));

function settle(clipId: string, error: string | null): void {
  usePending.setState((s) => {
    const jobs = { ...s.jobs };
    delete jobs[clipId];
    const errors = { ...s.errors };
    if (error) errors[clipId] = error;
    else delete errors[clipId];
    return { jobs, errors };
  });
}

async function animateClip(clip: Clip, prompt: string, size: AnimateSize): Promise<void> {
  const { project, directory } = useProject.getState();
  if (!project || !directory) return;
  const params = animateParams(project, directory, clip, prompt, size);
  const picture = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!params || !picture) return;
  usePending.setState((s) => ({ errors: { ...s.errors, [clip.id]: "" } }));
  try {
    const job = await submitProjectJob("image.animate", params);
    usePending.setState((s) => ({ jobs: { ...s.jobs, [clip.id]: job.id } }));
    const done = await waitForJob(job.id);
    if (done.status === "cancelled") return settle(clip.id, null);
    if (done.status !== "done") throw new Error(done.error || done.status);
    // The project may have been closed or switched while the model worked.
    const now = useProject.getState();
    if (now.directory !== directory || !now.project) return settle(clip.id, null);
    const result = done.result as unknown as AnimateResult;
    const video = animateAsset(newId(), picture, result);
    const resolution = now.project.settings.resolution;
    if (!applyAnimate(now.project.timeline, clip.id, video, resolution, result, size)) throw new Error(i18n.t("animate.changed"));
    // The new asset is not part of the undo history, as with replaced pictures.
    now.update((p) => ({ ...p, assets: { ...p.assets, [video.id]: video } }));
    now.edit("history.animate", (tl) => applyAnimate(tl, clip.id, video, resolution, result, size));
    settle(clip.id, null);
  } catch (e) {
    settle(clip.id, e instanceof Error ? e.message : String(e));
  }
}

/** "Bring to life" (image-to-video, experimental) of a picture clip, and the way back (ADR 0061). */
export function AnimateFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.animate);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const jobId = usePending((s) => s.jobs[clip.id]);
  const error = usePending((s) => s.errors[clip.id]);
  const job = useJob(jobId);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [size, setSize] = useState<AnimateSize>("hd");
  const mark = animateOf(clip);
  const blocker = animateBlocker(project, clip);
  if (!available || !directory || (!mark && blocker === "notPicture")) return null;
  const busy = jobId !== undefined || error === "";
  const text = prompt ?? defaultMotionPrompt(project, clip);

  const undo = () =>
    useProject.getState().edit("history.animateOff", (tl) => removeAnimate(tl, clip.id, useProject.getState().project!.assets, project.settings.resolution));

  return (
    <div className="inspector-field">
      <span className="faint small">{t("animate.title")}</span>
      {mark ? (
        <>
          <p className="small">{t("animate.made", { model: mark.model, seed: mark.seed })}</p>
          <button className="btn small" disabled={locked} onClick={undo}>
            <Undo2 size={13} />
            {t("animate.remove")}
          </button>
        </>
      ) : blocker === "tooLong" ? (
        <p className="faint small">{t("animate.tooLong")}</p>
      ) : (
        <>
          <textarea
            className="input small"
            rows={3}
            value={text}
            placeholder={t("animate.promptPlaceholder")}
            disabled={busy || locked}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <select className="select small" value={size} disabled={busy || locked} onChange={(e) => setSize(e.target.value as AnimateSize)}>
            {ANIMATE_SIZES.map((s) => (
              <option key={s} value={s}>
                {t(`animate.sizes.${s}`)}
              </option>
            ))}
          </select>
          <button className="btn small" disabled={busy || locked} onClick={() => void animateClip(clip, text, size)} title={t("animate.hint")}>
            {busy ? <Loader2 size={13} className="spin" /> : <Clapperboard size={13} />}
            {busy ? t("animate.making", { percent: Math.round((job?.progress ?? 0) * 100) }) : t("animate.make")}
          </button>
          <p className="faint small">{t("animate.slow")}</p>
        </>
      )}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
