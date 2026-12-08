import { CloudRain, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { Project } from "../engine/types";
import {
  ambienceJobIds,
  ambienceOf,
  ambienceRequests,
  ambienceTrackOf,
  clearAmbience,
  clearAmbienceErrors,
  downloadRequest,
  forgetAmbience,
  isAutoAmbience,
  markAmbienceJob,
  markSoundJob,
  neededKinds,
  placeAmbience,
  searchRequests,
  soundOf,
  unreadChapters,
} from "../lib/ambience";
import { isAssembled } from "../lib/assembly";
import { newId } from "../lib/editorActions";
import { submitProjectJob } from "../lib/jobs";
import { scriptOf } from "../lib/wizard";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";

interface AutoAmbienceState {
  /** Ambience is being chosen; it is laid on the timeline when the last job is done. */
  waiting: boolean;
  /** Jobs are being submitted (so the flow does not submit them twice). */
  submitting: boolean;
  report: { placed: number; skipped: number } | null;
  error: string | null;
  set: (patch: Partial<Omit<AutoAmbienceState, "set">>) => void;
}

/** Outside the panel, so the beds are laid even when the panel is closed meanwhile. */
export const useAutoAmbience = create<AutoAmbienceState>((set) => ({
  waiting: false,
  submitting: false,
  report: null,
  error: null,
  set: (patch) => set(patch),
}));

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lays the beds on the ambience track, as one undo step. */
function place(): void {
  const { project, edit } = useProject.getState();
  if (!project) return;
  let report: AutoAmbienceState["report"] = null;
  edit("history.autoAmbience", (tl) => {
    const result = placeAmbience(project, tl, () => newId("clip"));
    report = result && { placed: result.placed, skipped: result.skipped };
    return result && result.timeline !== tl ? result.timeline : null;
  });
  useAutoAmbience.getState().set({ waiting: false, report: report ?? { placed: 0, skipped: 0 } });
}

/** Submits sfx.ambience for the chapters whose scenes were not read yet. */
async function read(project: Project): Promise<void> {
  const { update } = useProject.getState();
  for (const request of ambienceRequests(project, unreadChapters(project))) {
    const job = await submitProjectJob("sfx.ambience", request.params);
    update((p) => markAmbienceJob(p, request.chapterIds, job.id));
  }
}

/** Submits sfx.search for the kinds the beds use without a recording. */
async function search(project: Project, directory: string): Promise<void> {
  const { update } = useProject.getState();
  for (const request of searchRequests(project, neededKinds(project), directory)) {
    const job = await submitProjectJob("sfx.search", request.params);
    update((p) => markSoundJob(p, request.kinds, job.id));
  }
}

/** Starts choosing the ambience; `again` forgets the beds and the recordings found before. */
export async function chooseAmbience(again: boolean): Promise<void> {
  const state = useAutoAmbience.getState();
  state.set({ report: null, error: null, submitting: true });
  const { update } = useProject.getState();
  update((p) => clearAmbienceErrors(again ? forgetAmbience(p) : p));
  try {
    await read(useProject.getState().project!);
  } catch (e) {
    state.set({ error: message(e) });
  }
  state.set({ submitting: false, waiting: true });
}

/**
 * Drives the choice of ambience from App: once the chapters are read the recordings are
 * searched, and once every job is done the beds are laid on the timeline.
 */
export function useAutoAmbienceFlow(): void {
  const { waiting, submitting } = useAutoAmbience();
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  const reading = project ? scriptOf(project).chapters.some((c) => ambienceOf(c).job_id) : false;
  const running = project ? ambienceJobIds(project).length > 0 : false;
  const toSearch = project && !reading ? neededKinds(project).length : 0;
  useEffect(() => {
    if (!waiting || submitting || !project || !directory || reading) return;
    const state = useAutoAmbience.getState();
    if (toSearch > 0) {
      state.set({ submitting: true });
      search(project, directory)
        .catch((e) => state.set({ error: message(e) }))
        .finally(() => state.set({ submitting: false }));
      return;
    }
    if (!running) place();
  }, [waiting, submitting, project, directory, reading, running, toSearch]);
}

/** "Ambience" (step 9, ADR 0036): beds of wind, rain, battle… under the voice-over. */
export function AutoAmbience() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const update = useProject((s) => s.update);
  const edit = useProject((s) => s.edit);
  const { waiting, submitting, report, error, set } = useAutoAmbience();
  const [open, setOpen] = useState(false);

  const chapters = scriptOf(project).chapters;
  const busy = ambienceJobIds(project).length > 0 || submitting;
  const ready = chapters.length > 0 && isAssembled(project);
  const track = ambienceTrackOf(project.timeline);
  const laid = track?.clips.some(isAutoAmbience) ?? false;
  const kinds = [...new Set(chapters.flatMap((c) => ambienceOf(c).beds.map((b) => b.kind)))];
  const failedChapters = chapters.filter((c) => ambienceOf(c).error).length;
  const failedKinds = kinds.filter((k) => soundOf(project, k).error);

  const pick = async (kind: string, candidateId: string) => {
    const candidate = soundOf(project, kind).candidates.find((c) => c.id === candidateId);
    if (!candidate || !directory) return;
    set({ waiting: true, report: null, error: null });
    try {
      const job = await submitProjectJob("sfx.download", downloadRequest(directory, candidate, kind));
      update((p) => markSoundJob(p, [kind], job.id));
    } catch (e) {
      set({ error: message(e) });
    }
  };

  const cancel = async () => {
    set({ waiting: false });
    for (const id of new Set(ambienceJobIds(project))) await requireClient().cancelJob(id).catch(() => undefined);
  };

  return (
    <section className="graphics-category">
      <h4 className="faint small">{t("ambience.title")}</h4>
      <p className="faint small">{t("ambience.hint")}</p>
      {!ready && <p className="note warn small">{t("ambience.needAssembly")}</p>}
      <div className="row wrap">
        <button className="btn small primary" disabled={!ready || busy || track?.locked} onClick={() => void chooseAmbience(false)}>
          <CloudRain size={13} />
          {t("ambience.choose")}
        </button>
        <button className="btn small" disabled={!ready || busy || track?.locked} title={t("ambience.againHint")} onClick={() => void chooseAmbience(true)}>
          <RefreshCw size={13} />
          {t("ambience.again")}
        </button>
        {laid && (
          <button className="btn small" disabled={busy} onClick={() => edit("history.clearAmbience", (tl) => clearAmbience(tl))}>
            <Trash2 size={13} />
            {t("ambience.clear")}
          </button>
        )}
      </div>
      {busy && (
        <div className="row small">
          <span className="faint">{t("ambience.working")}</span>
          <button className="btn ghost small" onClick={() => void cancel()}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {waiting && !busy && <p className="faint small">{t("ambience.placing")}</p>}
      {report && <p className="faint small">{t("ambience.report", report)}</p>}
      {failedChapters > 0 && !busy && <p className="note warn small">{t("ambience.failedChapters", { count: failedChapters })}</p>}
      {failedKinds.length > 0 && !busy && <p className="note warn small">{soundOf(project, failedKinds[0]!).error}</p>}
      {error && <p className="note warn small">{error}</p>}
      {kinds.length > 0 && (
        <button className="btn ghost small" onClick={() => setOpen(!open)}>
          {t(open ? "ambience.hideKinds" : "ambience.showKinds")}
        </button>
      )}
      {open &&
        kinds.map((kind) => {
          const sound = soundOf(project, kind);
          return (
            <div key={kind} className="inspector-field">
              <span className="small">{t(`ambience.kinds.${kind}`)}</span>
              {sound.candidates.length > 0 ? (
                <select value={sound.candidate_id ?? ""} disabled={busy || !directory} aria-label={t("ambience.recording")} onChange={(e) => void pick(kind, e.target.value)}>
                  {!sound.candidate_id && <option value="">—</option>}
                  {sound.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {`${c.title} · ${c.author} · ${c.license} · ${Math.round((c.duration_us ?? 0) / 1e6)} ${t("ambience.seconds")}`}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="faint small">{sound.job_id ? t("ambience.searching") : (sound.error ?? t("ambience.none"))}</span>
              )}
            </div>
          );
        })}
    </section>
  );
}
