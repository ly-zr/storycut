// Running image.animate jobs by clip (ADR 0061). A clip takes many minutes, so the wait lives
// here, outside any component: the result reaches its clip even if the inspector shows another
// clip or the dialog that queued it is closed.

import { create } from "zustand";
import type { Clip, MediaAsset } from "../engine/types";
import i18n from "../i18n";
import { useProject } from "../state/projectStore";
import { animateAsset, animateParams, applyAnimate, type AnimateResult, type AnimateSize } from "./animate";
import { submitProjectJob, waitForJob } from "./jobs";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

interface PendingState {
  /** The job of each clip being animated ("" while it is being submitted). */
  jobs: Record<string, string>;
  errors: Record<string, string>;
}

export const usePendingAnimations = create<PendingState>(() => ({ jobs: {}, errors: {} }));

function settle(clipId: string, error: string | null): void {
  usePendingAnimations.setState((s) => {
    const jobs = { ...s.jobs };
    delete jobs[clipId];
    const errors = { ...s.errors };
    if (error) errors[clipId] = error;
    else delete errors[clipId];
    return { jobs, errors };
  });
}

/** Queues an image.animate job for a picture clip and puts the video into the clip when done. */
export async function animateClip(
  clip: Clip,
  prompt: string,
  size: AnimateSize,
  boomerang = false,
  /** A generator other than the first enabled one, with its limit (ADR 0071). */
  generator: Record<string, unknown> = {},
): Promise<void> {
  const { project, directory } = useProject.getState();
  if (!project || !directory || clip.id in usePendingAnimations.getState().jobs) return;
  const params = animateParams(project, directory, clip, prompt, size, null, boomerang);
  const picture = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!params || !picture) return;
  const loop = params.boomerang === true;
  usePendingAnimations.setState((s) => ({ jobs: { ...s.jobs, [clip.id]: "" } }));
  try {
    const job = await submitProjectJob("image.animate", { ...params, ...generator });
    usePendingAnimations.setState((s) => ({ jobs: { ...s.jobs, [clip.id]: job.id } }));
    const done = await waitForJob(job.id);
    if (done.status === "cancelled") return settle(clip.id, null);
    if (done.status !== "done") throw new Error(done.error || done.status);
    // The project may have been closed or switched while the model worked.
    const now = useProject.getState();
    if (now.directory !== directory || !now.project) return settle(clip.id, null);
    const result = done.result as unknown as AnimateResult;
    const video = animateAsset(newId(), picture, result);
    const resolution = now.project.settings.resolution;
    if (!applyAnimate(now.project.timeline, clip.id, video, resolution, result, size, loop)) throw new Error(i18n.t("animate.changed"));
    // The new asset is not part of the undo history, as with replaced pictures.
    now.update((p) => ({ ...p, assets: { ...p.assets, [video.id]: video } }));
    now.edit("history.animate", (tl) => applyAnimate(tl, clip.id, video, resolution, result, size, loop));
    settle(clip.id, null);
  } catch (e) {
    settle(clip.id, e instanceof Error ? e.message : String(e));
  }
}
