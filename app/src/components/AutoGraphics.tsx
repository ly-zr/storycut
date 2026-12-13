import { Check, RefreshCw, Trash2, WandSparkles } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { isAssembled } from "../lib/assembly";
import { newId } from "../lib/editorActions";
import { submitProjectJob } from "../lib/jobs";
import { forgetSuggestions, markOverlaysJob, suggestRequests, unreadScenes } from "../lib/overlays";
import { scenesOf } from "../lib/storyboard";
import {
  acceptSuggestions,
  autoGap,
  clearSuggestions,
  MAX_GAP_S,
  MIN_GAP_S,
  pendingSuggestions,
  placeSuggestions,
  setAutoGap,
} from "../motion/autoplace";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { NumberField } from "./NumberField";

interface AutoPlaceState {
  /** The script is being read; the graphics are placed when it is done. */
  waiting: boolean;
  report: { placed: number; skipped: number } | null;
  error: string | null;
  set: (patch: Partial<Pick<AutoPlaceState, "waiting" | "report" | "error">>) => void;
}

/** Outside the panel, so placing goes on when the panel is closed while the script is read. */
const useAutoPlace = create<AutoPlaceState>((set) => ({ waiting: false, report: null, error: null, set: (patch) => set(patch) }));

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Places the suggestions on the timeline, as one undo step. */
function place(): void {
  const { project, edit } = useProject.getState();
  if (!project) return;
  let report: AutoPlaceState["report"] = null;
  edit("history.autoGraphics", (tl) => {
    const result = placeSuggestions(project, tl, () => newId("clip"));
    report = result && { placed: result.placed, skipped: result.skipped };
    return result?.timeline ?? null;
  });
  useAutoPlace.getState().set({ waiting: false, report: report ?? { placed: 0, skipped: 0 } });
}

/** Sends the unread scenes to the motion director; the graphics are placed when the last job is done. */
async function readScript(again: boolean): Promise<void> {
  const { set } = useAutoPlace.getState();
  const { update } = useProject.getState();
  set({ error: null, report: null });
  if (again) update(forgetSuggestions);
  const targets = unreadScenes(useProject.getState().project!);
  try {
    for (const request of suggestRequests(useProject.getState().project!, targets)) {
      const job = await submitProjectJob("overlays.suggest", request.params);
      update((p) => markOverlaysJob(p, request.sceneIds, job.id));
    }
  } catch (e) {
    // What was read already can still be placed.
    set({ error: message(e) });
  }
  set({ waiting: true });
}

/**
 * The motion director runs by itself once the video is first assembled in this session (ADR 0084):
 * graphics appear as suggestions, and the user deletes what they do not want.
 */
export function useDirectorAfterAssembly(): void {
  const projectId = useProject((s) => s.project?.id ?? null);
  const assembled = useProject((s) => (s.project ? isAssembled(s.project) : false));
  const seen = useRef<{ id: string | null; assembled: boolean }>({ id: null, assembled: false });
  useEffect(() => {
    const before = seen.current;
    seen.current = { id: projectId, assembled };
    // Opening a project that is assembled already is not an assembly.
    if (before.id !== projectId || before.assembled || !assembled) return;
    const project = useProject.getState().project;
    if (!project || useAutoPlace.getState().waiting) return;
    const scenes = scenesOf(project);
    if (scenes.some((s) => s.overlays_job_id)) return;
    if (!unreadScenes(project).length) return;
    void readScript(false);
  }, [projectId, assembled]);
}

/** Watches the reading of the script and places the graphics when the last job is done. */
export function useAutoPlaceWhenRead(): void {
  const waiting = useAutoPlace((s) => s.waiting);
  const reading = useProject((s) => (s.project ? scenesOf(s.project).some((sc) => sc.overlays_job_id) : false));
  useEffect(() => {
    if (waiting && !reading) place();
  }, [waiting, reading]);
}

/** "From the script" in the graphics panel: reads the script and places graphics (ADR 0031). */
export function AutoGraphics() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const { waiting, report, error, set } = useAutoPlace();

  const scenes = scenesOf(project);
  const reading = scenes.filter((s) => s.overlays_job_id).length;
  const failed = scenes.filter((s) => s.overlays_error).length;
  const pending = pendingSuggestions(project.timeline).length;
  const ready = scenes.length > 0 && isAssembled(project);

  const run = (again: boolean) => readScript(again);

  const cancel = async () => {
    const ids = new Set(scenes.map((s) => s.overlays_job_id).filter((id): id is string => !!id));
    set({ waiting: false });
    for (const id of ids) await requireClient().cancelJob(id).catch(() => undefined);
  };

  return (
    <section className="graphics-category">
      <h4 className="faint small">{t("motion.auto.title")}</h4>
      <p className="faint small">{t("motion.auto.hint")}</p>
      <label className="inspector-field">
        <span className="faint small">{t("motion.auto.gap")}</span>
        <NumberField
          value={autoGap(project.timeline)}
          step={1}
          min={MIN_GAP_S}
          max={MAX_GAP_S}
          suffix={t("motion.auto.seconds")}
          onCommit={(v) => edit("history.autoGraphicsGap", (tl) => setAutoGap(tl, v))}
        />
      </label>
      {!ready && <p className="note warn small">{t("motion.auto.needAssembly")}</p>}
      <div className="row wrap">
        <button className="btn small primary" disabled={!ready || reading > 0} onClick={() => void run(false)}>
          <WandSparkles size={13} />
          {t("motion.auto.place")}
        </button>
        <button className="btn small" disabled={!ready || reading > 0} title={t("motion.auto.rereadHint")} onClick={() => void run(true)}>
          <RefreshCw size={13} />
          {t("motion.auto.reread")}
        </button>
      </div>
      {reading > 0 && (
        <div className="row small">
          <span className="faint">{t("motion.auto.reading", { count: reading })}</span>
          <button className="btn ghost small" onClick={() => void cancel()}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {waiting && !reading && <p className="faint small">{t("motion.auto.placing")}</p>}
      {report && <p className="faint small">{t("motion.auto.report", report)}</p>}
      {failed > 0 && !reading && <p className="note warn small">{t("motion.auto.failed", { count: failed })}</p>}
      {error && <p className="note warn small">{error}</p>}
      {pending > 0 && (
        <div className="row wrap">
          <button className="btn small" onClick={() => edit("history.acceptGraphics", (tl) => acceptSuggestions(tl))}>
            <Check size={13} />
            {t("motion.auto.acceptAll", { count: pending })}
          </button>
          <button className="btn small" onClick={() => edit("history.clearGraphics", (tl) => clearSuggestions(tl))}>
            <Trash2 size={13} />
            {t("motion.auto.clear", { count: pending })}
          </button>
        </div>
      )}
    </section>
  );
}
