import { Check, RefreshCw, Trash2, WandSparkles } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { isAssembled } from "../lib/assembly";
import { newId } from "../lib/editorActions";
import { submitProjectJob } from "../lib/jobs";
import { forgetSuggestions, markOverlaysJob, suggestRequests, unreadScenes } from "../lib/overlays";
import { scenesOf } from "../lib/storyboard";
import { narrationOf, scriptOf } from "../lib/wizard";
import type { Clip, Project, Scene } from "../engine/types";
import { formatDuration } from "../lib/time";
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
import { loadMaps } from "../motion/graphics";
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

/**
 * Places the suggestions on the timeline, as one undo step; the map data comes first, so that a
 * map whose place is not found is left out (ADR 0091).
 */
function place(): void {
  void loadMaps().then(placeNow, placeNow);
}

function placeNow(): void {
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

/** Scenes the background director tried in this session: a failure is not retried by itself. */
const tried = new Set<string>();

/** Sends the unread scenes to the motion director; the graphics are placed when the last job is done. */
async function readScript(again: boolean, only?: Scene[]): Promise<void> {
  const { set } = useAutoPlace.getState();
  const { update } = useProject.getState();
  set({ error: null, report: null });
  if (again) update(forgetSuggestions);
  const targets = only ?? unreadScenes(useProject.getState().project!);
  for (const scene of targets) tried.add(scene.id);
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

/** Scenes the director can read now: described, not read yet, not tried in this session. */
export function directorTargets(project: Project): Scene[] {
  if (!graphicsWanted(project)) return [];
  return unreadScenes(project).filter((s) => s.visual_description.trim() && !s.describe_job_id && !tried.has(s.id));
}

/** False when the user ticked "No graphics needed" (ADR 0091). */
export const graphicsWanted = (project: Project): boolean => narrationOf(project).graphics !== false;

const hasVoiceOver = (project: Project): boolean =>
  scriptOf(project).chapters.some((c) => c.paragraphs.some((p) => p.audio?.segments.some((s) => s.asset_id)));

/**
 * The motion director works in the background (ADR 0091): as soon as scenes are described and
 * there is a voice-over, it reads them; the suggestions go onto the timeline when the video is
 * assembled, and the motion step lists them to accept or delete. "No graphics needed" stops it.
 */
export function useDirectorInBackground(): void {
  const project = useProject((s) => s.project);
  const assembled = project ? isAssembled(project) : false;
  const seen = useRef<{ id: string | null; assembled: boolean }>({ id: null, assembled: false });
  useEffect(() => {
    if (!project) return;
    const before = seen.current;
    seen.current = { id: project.id, assembled };
    const scenes = scenesOf(project);
    if (!graphicsWanted(project) || useAutoPlace.getState().waiting) return;
    if (scenes.some((s) => s.overlays_job_id || s.describe_job_id)) return;
    // Waits a little so a burst of describing ends before the director reads.
    const timer = setTimeout(() => {
      const fresh = useProject.getState().project;
      if (!fresh || useAutoPlace.getState().waiting) return;
      const targets = hasVoiceOver(fresh) ? directorTargets(fresh) : [];
      if (targets.length) return void readScript(false, targets);
      // A new assembly with read suggestions not on the timeline yet: place them.
      const justAssembled = before.id === fresh.id && !before.assembled && isAssembled(fresh);
      if (justAssembled && scenesOf(fresh).some((s) => s.overlays?.length)) useAutoPlace.getState().set({ waiting: true });
    }, DIRECTOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [project, assembled]);
}

const DIRECTOR_DELAY_MS = 1500;

/** Places the graphics when the reading is done and the video is assembled. */
export function useAutoPlaceWhenRead(): void {
  const waiting = useAutoPlace((s) => s.waiting);
  const reading = useProject((s) => (s.project ? scenesOf(s.project).some((sc) => sc.overlays_job_id) : false));
  const assembled = useProject((s) => (s.project ? isAssembled(s.project) : false));
  useEffect(() => {
    if (waiting && !reading && assembled) place();
  }, [waiting, reading, assembled]);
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
  const pendingClips = pendingSuggestions(project.timeline);
  const pending = pendingClips.length;
  const ready = scenes.length > 0 && isAssembled(project);
  const wanted = graphicsWanted(project);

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
      {!wanted && <p className="note small">{t("motion.auto.off")}</p>}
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
      {pending > 0 && <strong className="small">{t("motion.auto.suggested", { count: pending })}</strong>}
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
      {pending > 0 && <SuggestionList clips={pendingClips} />}
    </section>
  );
}

/** The suggested graphics one by one: accept or delete each (ADR 0091). */
function SuggestionList({ clips }: { clips: Clip[] }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const sorted = [...clips].sort((a, b) => a.start_us - b.start_us);
  return (
    <div className="suggestion-list">
      {sorted.map((clip) => (
        <div key={clip.id} className="row small">
          <span className="faint mono">{formatDuration(clip.start_us)}</span>
          <span className="grow">
            {t(`motion.templates.${clip.template_id}`, { defaultValue: clip.template_id ?? "" })}
            {suggestionTitle(clip) && <span className="faint"> · {suggestionTitle(clip)}</span>}
          </span>
          <button
            className="btn ghost icon small"
            title={t("motion.auto.acceptOne")}
            onClick={() => edit("history.acceptGraphics", (tl) => acceptSuggestions(tl, new Set([clip.id])))}
          >
            <Check size={13} />
          </button>
          <button
            className="btn ghost icon small"
            title={t("motion.auto.deleteOne")}
            onClick={() => edit("history.clearGraphics", (tl) => clearSuggestions(tl, new Set([clip.id])))}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** A short text of the suggested graphic (its title or first text field). */
function suggestionTitle(clip: Clip): string {
  const params = (clip.params ?? {}) as Record<string, unknown>;
  for (const key of ["title", "text", "place", "caption", "label", "items"]) {
    const value = params[key];
    if (typeof value === "string" && value.trim()) return value.trim().split("\n")[0]!.slice(0, 60);
  }
  return "";
}
