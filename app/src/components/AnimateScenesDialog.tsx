import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ANIMATE_SIZES,
  animateMinutes,
  defaultAnimateCount,
  pickScenesToAnimate,
  type AnimateSize,
} from "../lib/animate";
import { animateClip, usePendingAnimations } from "../lib/animateQueue";
import { billedSeconds, choiceParams, formatUsd, priceOf, useGenerators } from "../lib/generators";
import { GeneratorPicker } from "./GeneratorPicker";
import { formatDuration } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { Modal } from "./Modal";

const hours = (minutes: number): { h: number; m: number } => ({ h: Math.floor(minutes / 60), m: minutes % 60 });

/**
 * "Animate key scenes" (ADR 0061): the program picks the picture clips most worth animating
 * (the opening, chapter starts, scenes with things that move); the user edits the list and
 * queues them all at once, e.g. for the night.
 */
export function AnimateScenesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.animate);
  const project = useProject((s) => s.project);
  const pending = usePendingAnimations((s) => s.jobs);
  const total = project?.timeline.duration_us ?? 0;
  const [count, setCount] = useState(() => defaultAnimateCount(total));
  const [size, setSize] = useState<AnimateSize>("draft");
  const [boomerang, setBoomerang] = useState(false);
  const picks = useMemo(() => (project ? pickScenesToAnimate(project, count) : []), [project, count]);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [generators, choice, setChoice] = useGenerators("video");

  if (!project) return null;
  const chosen = picks.filter((p) => !skipped.has(p.clip_id) && !(p.clip_id in pending));
  const minutes = chosen.reduce((sum, p) => sum + animateMinutes(p.duration_us, size, boomerang || p.boomerang), 0);
  const time = hours(minutes);
  // A paid generator (ADR 0071): what the chosen clips cost, each with its own limit.
  const chosenGenerator = generators.find((g) => g.info.id === choice?.provider);
  const price = chosenGenerator && choice ? priceOf(chosenGenerator.info, choice.model) : null;
  const secondsOf = (pick: { duration_us: number; boomerang: boolean }) =>
    billedSeconds(boomerang || pick.boomerang ? pick.duration_us / 2 : pick.duration_us);
  const cost = price === null ? null : chosen.reduce((sum, p) => sum + price * secondsOf(p), 0);

  const toggle = (id: string) =>
    setSkipped((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const queue = (event: React.FormEvent) => {
    event.preventDefault();
    if (cost !== null && !window.confirm(t("generators.clipsConfirm", { count: chosen.length, usd: formatUsd(cost) }))) return;
    const clips = new Map(project.timeline.tracks.flatMap((tr) => tr.clips).map((c) => [c.id, c]));
    for (const pick of chosen) {
      const clip = clips.get(pick.clip_id);
      // Jobs run one at a time in the GPU queue; each result goes into its own clip.
      if (clip) void animateClip(clip, pick.prompt, size, boomerang || pick.boomerang, choiceParams(generators, choice, secondsOf(pick)));
    }
    onClose();
  };

  return (
    <Modal title={t("animateScenes.title")} onClose={onClose} wide>
      <form onSubmit={queue} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="small muted">{t("animateScenes.hint")}</p>
        {!available ? (
          <p className="small">{t("animateScenes.unavailable")}</p>
        ) : (
          <>
            <div className="row" style={{ gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label className="field" style={{ flex: 1, minWidth: 200 }}>
                <span>{t("animateScenes.count", { count })}</span>
                <input type="range" min={0} max={40} step={1} value={count} onChange={(e) => setCount(Number(e.target.value))} />
              </label>
              <label className="field">
                <span>{t("animateScenes.size")}</span>
                <select className="select" value={size} onChange={(e) => setSize(e.target.value as AnimateSize)}>
                  {ANIMATE_SIZES.map((s) => (
                    <option key={s} value={s}>
                      {t(`animate.sizes.${s}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="check small" title={t("animate.boomerangHint")}>
                <input type="checkbox" checked={boomerang} onChange={(e) => setBoomerang(e.target.checked)} />
                {t("animateScenes.boomerangAll")}
              </label>
            </div>
            {!picks.length ? (
              <p className="small">{t("animateScenes.none")}</p>
            ) : (
              <div className="animate-picks" style={{ maxHeight: 360, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                {picks.map((pick) => {
                  const queued = pick.clip_id in pending;
                  return (
                    <label key={pick.clip_id} className="check small" style={{ alignItems: "flex-start", gap: 8 }}>
                      <input type="checkbox" checked={queued || !skipped.has(pick.clip_id)} disabled={queued} onChange={() => toggle(pick.clip_id)} />
                      <span style={{ fontVariantNumeric: "tabular-nums", flex: "none" }}>{formatDuration(pick.start_us)}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        {pick.text.length > 110 ? `${pick.text.slice(0, 110)}…` : pick.text}
                        <span className="faint">
                          {" · "}
                          {[
                            ...pick.reasons.map((r) => t(`animateScenes.reasons.${r}`)),
                            ...(queued ? [t("animateScenes.queued")] : []),
                            ...(boomerang || pick.boomerang ? [t("animateScenes.boomerang")] : []),
                          ].join(", ")}
                        </span>
                      </span>
                      <span className="faint" style={{ flex: "none" }}>
                        {t("animateScenes.minutes", { minutes: animateMinutes(pick.duration_us, size, boomerang || pick.boomerang) })}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            {choice && generators.length > 1 && <GeneratorPicker generators={generators} value={choice} onChange={setChoice} />}
            <p className="small">
              {cost !== null
                ? t("generators.clipsTotal", { count: chosen.length, usd: formatUsd(cost) })
                : t("animateScenes.total", { count: chosen.length, hours: time.h, minutes: time.m })}
            </p>
            <p className="small faint">{t("animateScenes.note")}</p>
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={!available || !chosen.length}>
            {t("animateScenes.queue", { count: chosen.length })}
          </button>
        </div>
      </form>
    </Modal>
  );
}
