import { Layers, Loader2, Square } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { MediaAsset } from "../engine/types";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import {
  applyParallax,
  autoParallaxTargets,
  PARALLAX_STRENGTHS,
  parallaxAsset,
  parallaxParams,
  type ParallaxResult,
  type ParallaxStrength,
} from "../lib/parallax";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

interface AutoParallaxState {
  running: boolean;
  done: number;
  total: number;
  failed: number;
  stop: boolean;
  set: (patch: Partial<Omit<AutoParallaxState, "set">>) => void;
}

/** Outside the card, so the work goes on when the step is left. */
const useAutoParallax = create<AutoParallaxState>((set) => ({
  running: false,
  done: 0,
  total: 0,
  failed: 0,
  stop: false,
  set: (patch) => set(patch),
}));

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/** Makes the parallax of each target in turn; each finished clip is its own undo step. */
async function run(strength: ParallaxStrength): Promise<void> {
  const { set } = useAutoParallax.getState();
  const start = useProject.getState();
  if (!start.project || !start.directory) return;
  const targets = autoParallaxTargets(start.project);
  set({ running: true, done: 0, failed: 0, total: targets.length, stop: false });
  for (const target of targets) {
    if (useAutoParallax.getState().stop) break;
    const { project, directory } = useProject.getState();
    const clip = project?.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === target.id);
    const picture = clip?.asset_id ? (project!.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
    const params = project && directory && clip ? parallaxParams(project, directory, clip, strength) : null;
    let ok = false;
    if (params && picture) {
      try {
        const job = await submitProjectJob("image.parallax", params);
        const done = await waitForJob(job.id);
        if (done.status === "done") {
          const video = parallaxAsset(newId(), picture, done.result as unknown as ParallaxResult);
          const { update, edit } = useProject.getState();
          const resolution = useProject.getState().project!.settings.resolution;
          if (applyParallax(useProject.getState().project!.timeline, target.id, video, resolution, strength)) {
            update((p) => ({ ...p, assets: { ...p.assets, [video.id]: video } }));
            edit("history.parallax", (tl) => applyParallax(tl, target.id, video, resolution, strength));
            ok = true;
          }
        }
      } catch {
        ok = false;
      }
    }
    const s = useAutoParallax.getState();
    set({ done: s.done + 1, failed: s.failed + (ok ? 0 : 1) });
  }
  set({ running: false });
}

/** "2.5D parallax for suitable shots" in the motion step (desktop only). */
export function AutoParallax() {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.parallax);
  const project = useProject((s) => s.project)!;
  const { running, done, total, failed, set } = useAutoParallax();
  const [strength, setStrength] = useState<ParallaxStrength>("medium");
  if (!available) return null;
  const count = running ? total : autoParallaxTargets(project).length;
  return (
    <div className="card">
      <strong>{t("autoParallax.title")}</strong>
      <p className="faint small">{t("autoParallax.hint")}</p>
      {running ? (
        <div className="row">
          <Loader2 size={15} className="spin" />
          <span className="small">{t("autoParallax.progress", { done, total })}</span>
          <button className="btn small" onClick={() => set({ stop: true })}>
            <Square size={13} />
            {t("autoParallax.stop")}
          </button>
        </div>
      ) : (
        <div className="row wrap">
          <select className="select small" value={strength} onChange={(e) => setStrength(e.target.value as ParallaxStrength)}>
            {PARALLAX_STRENGTHS.map((s) => (
              <option key={s} value={s}>
                {t(`parallax.strengths.${s}`)}
              </option>
            ))}
          </select>
          <button className="btn" disabled={count === 0} onClick={() => void run(strength)}>
            <Layers size={15} />
            {t("autoParallax.button", { count })}
          </button>
        </div>
      )}
      {!running && total > 0 && <p className="faint small">{t("autoParallax.report", { done: done - failed, failed })}</p>}
    </div>
  );
}
