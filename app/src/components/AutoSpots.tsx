import { RefreshCw, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { Project, SfxDensity } from "../engine/types";
import { ambienceRequests, downloadRequest, markSoundJob, searchRequests, soundMapOf } from "../lib/ambience";
import { isAssembled } from "../lib/assembly";
import { newId } from "../lib/editorActions";
import { submitProjectJob } from "../lib/jobs";
import {
  clearSpotErrors,
  clearSpots,
  DENSITIES,
  densityOf,
  forgetSpots,
  isAutoSpot,
  markSpotsJob,
  neededSpotKinds,
  placeSpots,
  spotCandidates,
  spotJobIds,
  spotsOf,
  spotsTrackOf,
  unreadSpotChapters,
  withDensity,
} from "../lib/spots";
import { scriptOf } from "../lib/wizard";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";

interface AutoSpotsState {
  /** Effects are being chosen; they are laid on the timeline when the last job is done. */
  waiting: boolean;
  /** Jobs are being submitted (so the flow does not submit them twice). */
  submitting: boolean;
  report: { placed: number; skipped: number } | null;
  error: string | null;
  set: (patch: Partial<Omit<AutoSpotsState, "set">>) => void;
}

/** Outside the panel, so the effects are laid even when the panel is closed meanwhile. */
export const useAutoSpots = create<AutoSpotsState>((set) => ({
  waiting: false,
  submitting: false,
  report: null,
  error: null,
  set: (patch) => set(patch),
}));

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lays the effects on the spot track, as one undo step. */
function place(): void {
  const { project, edit } = useProject.getState();
  if (!project) return;
  let report: AutoSpotsState["report"] = null;
  edit("history.autoSpots", (tl) => {
    const result = placeSpots(project, tl, () => newId("clip"));
    report = result && { placed: result.placed, skipped: result.skipped };
    return result && result.timeline !== tl ? result.timeline : null;
  });
  useAutoSpots.getState().set({ waiting: false, report: report ?? { placed: 0, skipped: 0 } });
}

/** Submits sfx.spots for the chapters whose scenes were not read yet. */
async function read(project: Project): Promise<void> {
  const { update } = useProject.getState();
  for (const request of ambienceRequests(project, unreadSpotChapters(project))) {
    const job = await submitProjectJob("sfx.spots", request.params);
    update((p) => markSpotsJob(p, request.chapterIds, job.id));
  }
}

/** Submits sfx.search for the kinds the density lays without a recording. */
async function search(project: Project, directory: string): Promise<void> {
  const { update } = useProject.getState();
  for (const request of searchRequests(project, neededSpotKinds(project), directory, "spot_sounds")) {
    const job = await submitProjectJob("sfx.search", request.params);
    update((p) => markSoundJob(p, request.kinds, job.id, "spot_sounds"));
  }
}

/** Starts choosing the effects; `again` forgets the cues and the recordings found before. */
export async function chooseSpots(again: boolean): Promise<void> {
  const state = useAutoSpots.getState();
  state.set({ report: null, error: null, submitting: true });
  const { update } = useProject.getState();
  update((p) => clearSpotErrors(again ? forgetSpots(p) : p));
  try {
    await read(useProject.getState().project!);
  } catch (e) {
    state.set({ error: message(e) });
  }
  state.set({ submitting: false, waiting: true });
}

/**
 * Drives the choice of effects from App: once the chapters are read the recordings are
 * searched, and once every job is done the effects are laid on the timeline.
 */
export function useAutoSpotsFlow(): void {
  const { waiting, submitting } = useAutoSpots();
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  const reading = project ? scriptOf(project).chapters.some((c) => spotsOf(c).job_id) : false;
  const running = project ? spotJobIds(project).length > 0 : false;
  const toSearch = project && !reading ? neededSpotKinds(project).length : 0;
  useEffect(() => {
    if (!waiting || submitting || !project || !directory || reading) return;
    const state = useAutoSpots.getState();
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

/** "Effects" (step 9, ADR 0037): a cannon, a quill, a bell on the words; a whoosh on transitions. */
export function AutoSpots() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const update = useProject((s) => s.update);
  const edit = useProject((s) => s.edit);
  const { waiting, submitting, report, error, set } = useAutoSpots();
  const [open, setOpen] = useState(false);

  const chapters = scriptOf(project).chapters;
  const busy = spotJobIds(project).length > 0 || submitting;
  const ready = chapters.length > 0 && isAssembled(project);
  const track = spotsTrackOf(project.timeline);
  const laid = track?.clips.some(isAutoSpot) ?? false;
  const density = densityOf(project);
  const sounds = soundMapOf(project, "spot_sounds");
  const kinds = [...new Set(spotCandidates(project).map((c) => c.kind))];
  const failedChapters = chapters.filter((c) => spotsOf(c).error).length;
  const failedKind = kinds.find((k) => sounds[k]?.error);

  const changeDensity = (value: SfxDensity) => {
    if (value === density) return;
    update((p) => withDensity(p, value));
    // Effects already laid follow the slider; the scenes read are not read again.
    if (laid && !busy) void chooseSpots(false);
  };

  const pick = async (kind: string, candidateId: string) => {
    const candidate = sounds[kind]?.candidates.find((c) => c.id === candidateId);
    if (!candidate || !directory) return;
    set({ waiting: true, report: null, error: null });
    try {
      const job = await submitProjectJob("sfx.download", downloadRequest(directory, candidate, kind));
      update((p) => markSoundJob(p, [kind], job.id, "spot_sounds"));
    } catch (e) {
      set({ error: message(e) });
    }
  };

  const cancel = async () => {
    set({ waiting: false });
    for (const id of new Set(spotJobIds(project))) await requireClient().cancelJob(id).catch(() => undefined);
  };

  return (
    <section className="graphics-category">
      <h4 className="faint small">{t("spots.title")}</h4>
      <p className="faint small">{t("spots.hint")}</p>
      {!ready && <p className="note warn small">{t("spots.needAssembly")}</p>}
      <div className="inspector-field">
        <span className="small">{t("spots.density")}</span>
        <input
          type="range"
          min={0}
          max={DENSITIES.length - 1}
          step={1}
          value={DENSITIES.indexOf(density)}
          disabled={busy}
          aria-label={t("spots.density")}
          aria-valuetext={t(`spots.densities.${density}`)}
          onChange={(e) => changeDensity(DENSITIES[Number(e.target.value)]!)}
        />
        <span className="small">{t(`spots.densities.${density}`)}</span>
      </div>
      <p className="faint small">{t(`spots.densityHints.${density}`)}</p>
      <div className="row wrap">
        <button className="btn small primary" disabled={!ready || busy || track?.locked} onClick={() => void chooseSpots(false)}>
          <Zap size={13} />
          {t("spots.choose")}
        </button>
        <button className="btn small" disabled={!ready || busy || track?.locked} title={t("spots.againHint")} onClick={() => void chooseSpots(true)}>
          <RefreshCw size={13} />
          {t("spots.again")}
        </button>
        {laid && (
          <button className="btn small" disabled={busy} onClick={() => edit("history.clearSpots", (tl) => clearSpots(tl))}>
            <Trash2 size={13} />
            {t("spots.clear")}
          </button>
        )}
      </div>
      {busy && (
        <div className="row small">
          <span className="faint">{t("spots.working")}</span>
          <button className="btn ghost small" onClick={() => void cancel()}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {waiting && !busy && <p className="faint small">{t("spots.placing")}</p>}
      {report && <p className="faint small">{t("spots.report", report)}</p>}
      {failedChapters > 0 && !busy && <p className="note warn small">{t("spots.failedChapters", { count: failedChapters })}</p>}
      {failedKind && !busy && <p className="note warn small">{sounds[failedKind]!.error}</p>}
      {error && <p className="note warn small">{error}</p>}
      {kinds.length > 0 && (
        <button className="btn ghost small" onClick={() => setOpen(!open)}>
          {t(open ? "spots.hideKinds" : "spots.showKinds")}
        </button>
      )}
      {open &&
        kinds.map((kind) => {
          const sound = sounds[kind];
          return (
            <div key={kind} className="inspector-field">
              <span className="small">{t(`spots.kinds.${kind}`)}</span>
              {sound?.candidates.length ? (
                <select value={sound.candidate_id ?? ""} disabled={busy || !directory} aria-label={t("spots.recording")} onChange={(e) => void pick(kind, e.target.value)}>
                  {!sound.candidate_id && <option value="">—</option>}
                  {sound.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {`${c.title} · ${c.author} · ${c.license} · ${((c.duration_us ?? 0) / 1e6).toFixed(1)} ${t("ambience.seconds")}`}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="faint small">{sound?.job_id ? t("ambience.searching") : (sound?.error ?? t("ambience.none"))}</span>
              )}
            </div>
          );
        })}
    </section>
  );
}
