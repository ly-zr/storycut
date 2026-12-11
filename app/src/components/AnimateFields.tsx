import { Clapperboard, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import {
  ANIMATE_SIZES,
  animateBlocker,
  animateMinutes,
  animateOf,
  defaultMotionPrompt,
  needsBoomerang,
  removeAnimate,
  type AnimateSize,
} from "../lib/animate";
import { animateClip, usePendingAnimations } from "../lib/animateQueue";
import { billedSeconds, choiceParams, useGenerators } from "../lib/generators";
import { GeneratorPicker } from "./GeneratorPicker";
import { useJob } from "../lib/jobs";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

/** "Bring to life" (image-to-video, experimental) of a picture clip, and the way back (ADR 0061). */
export function AnimateFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.animate);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const jobId = usePendingAnimations((s) => s.jobs[clip.id]);
  const error = usePendingAnimations((s) => s.errors[clip.id]);
  const job = useJob(jobId);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [size, setSize] = useState<AnimateSize>("hd");
  const [boomerang, setBoomerang] = useState(false);
  const [generators, choice, setChoice] = useGenerators("video");
  const mark = animateOf(clip);
  const blocker = animateBlocker(project, clip);
  if (!available || !directory || (!mark && blocker === "notPicture")) return null;
  const busy = jobId !== undefined;
  const text = prompt ?? defaultMotionPrompt(project, clip);
  const forced = needsBoomerang(clip);
  const loop = boomerang || forced;
  const minutes = animateMinutes(clip.out_us - clip.in_us, size, loop);
  const seconds = billedSeconds(loop ? (clip.out_us - clip.in_us) / 2 : clip.out_us - clip.in_us);

  const undo = () =>
    useProject.getState().edit("history.animateOff", (tl) => removeAnimate(tl, clip.id, useProject.getState().project!.assets, project.settings.resolution));

  return (
    <div className="inspector-field">
      <span className="faint small">{t("animate.title")}</span>
      {mark ? (
        <>
          <p className="small">{t(mark.boomerang ? "animate.madeBoomerang" : "animate.made", { model: mark.model, seed: mark.seed })}</p>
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
          <label className="check small" title={t("animate.boomerangHint")}>
            <input type="checkbox" checked={loop} disabled={forced || busy || locked} onChange={(e) => setBoomerang(e.target.checked)} />
            {t(forced ? "animate.boomerangForced" : "animate.boomerang")}
          </label>
          {choice && generators.length > 1 && (
            <GeneratorPicker generators={generators} value={choice} onChange={setChoice} disabled={busy || locked} units={seconds} />
          )}
          <button
            className="btn small"
            disabled={busy || locked}
            onClick={() => void animateClip(clip, text, size, loop, choiceParams(generators, choice, seconds))}
            title={t("animate.hint")}
          >
            {busy ? <Loader2 size={13} className="spin" /> : <Clapperboard size={13} />}
            {busy ? t("animate.making", { percent: Math.round((job?.progress ?? 0) * 100) }) : t("animate.make")}
          </button>
          <p className="faint small">{t("animate.estimate", { minutes })}</p>
        </>
      )}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
