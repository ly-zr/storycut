import { AudioLines, Music, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { Project, ScriptChapter } from "../engine/types";
import { isAssembled } from "../lib/assembly";
import { beatGrid, musicAssets, snapToBeats, timelineBeats, type BeatGrid } from "../lib/beats";
import { isShortProject } from "../lib/frame";
import { newId } from "../lib/editorActions";
import { submitProjectJob } from "../lib/jobs";
import {
  accentsOn,
  chapterSpans,
  clearMusic,
  clearMusicErrors,
  forgetMusic,
  generateOn,
  generateRequest,
  markMomentsJob,
  markMusicJob,
  markPlanJob,
  momentsRequests,
  MOODS,
  musicJobIds,
  musicOf,
  musicTrackOf,
  placeMusic,
  planRequests,
  searchRequests,
  setChapterMood,
  setMusicAccents,
  setMusicGenerate,
  STYLES,
  unplannedChapters,
  unreadMomentChapters,
  unsearchedChapters,
} from "../lib/music";
import { scriptOf } from "../lib/wizard";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";

interface AutoMusicState {
  /** Music is being chosen; it is laid on the timeline when the last job is done. */
  waiting: boolean;
  /** Jobs are being submitted (so the flow does not submit them twice). */
  submitting: boolean;
  report: { placed: number; skipped: number } | null;
  /** The last "cuts on the beat": joints moved, or null when no beat was heard. */
  beats: { moved: number; joints: number } | "none" | null;
  error: string | null;
  set: (patch: Partial<Omit<AutoMusicState, "set">>) => void;
}

/** Outside the panel, so the music is laid even when the panel is closed meanwhile. */
export const useAutoMusic = create<AutoMusicState>((set) => ({
  waiting: false,
  submitting: false,
  report: null,
  beats: null,
  error: null,
  set: (patch) => set(patch),
}));

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Lays the chapters' music on the timeline, as one undo step. */
function place(): void {
  const { project, edit } = useProject.getState();
  if (!project) return;
  let report: AutoMusicState["report"] = null;
  edit("history.autoMusic", (tl) => {
    const result = placeMusic(project, tl, () => newId("clip"));
    report = result && { placed: result.placed, skipped: result.skipped };
    return result?.timeline ?? null;
  });
  useAutoMusic.getState().set({ waiting: false, report: report ?? { placed: 0, skipped: 0 } });
  // A Short cuts on the beat of its music (ADR 0089).
  if (isShortProject(project) && report && (report as { placed: number }).placed > 0) void cutOnBeats();
}

/** Beats of the music pieces already looked at, by asset path. */
const grids = new Map<string, BeatGrid | null>();

/** Moves the joints of the main video onto the beats of the music, as one undo step (ADR 0089). */
export async function cutOnBeats(): Promise<void> {
  const { project, directory } = useProject.getState();
  const client = requireClient();
  if (!project || !directory || !client.waveform) return;
  const state = useAutoMusic.getState();
  state.set({ beats: null, error: null });
  try {
    const byAsset = new Map<string, BeatGrid>();
    for (const asset of musicAssets(project)) {
      const key = `${directory}|${asset.path}`;
      if (!grids.has(key)) {
        const wave = await client.waveform(directory, asset.path!);
        grids.set(key, beatGrid(wave.peaks, wave.rate));
      }
      const grid = grids.get(key);
      if (grid) byAsset.set(asset.id, grid);
    }
    let result: { moved: number; joints: number } | "none" = "none";
    useProject.getState().edit("history.beatCuts", (tl) => {
      const done = snapToBeats(useProject.getState().project!, tl, timelineBeats(tl, byAsset));
      if (done) result = done.report;
      return done?.timeline ?? null;
    });
    state.set({ beats: result });
  } catch (e) {
    state.set({ error: message(e) });
  }
}

/** Submits music.plan for the chapters without a mood. */
async function plan(project: Project): Promise<void> {
  const { update } = useProject.getState();
  for (const request of planRequests(project, unplannedChapters(project))) {
    const job = await submitProjectJob("music.plan", request.params);
    update((p) => markPlanJob(p, request.chapterIds, job.id));
  }
}

/** Submits music.search for the chapters with a mood and without music. */
async function search(project: Project, directory: string): Promise<void> {
  const { update } = useProject.getState();
  for (const request of searchRequests(project, unsearchedChapters(project), directory)) {
    const job = await submitProjectJob("music.search", request.params);
    update((p) => markMusicJob(p, request.chapterIds, job.id));
  }
}

/** Submits music.generate for one chapter: a new piece for its mood (ADR 0035). */
export async function generateFor(chapter: ScriptChapter, directory: string): Promise<void> {
  const { project, update } = useProject.getState();
  if (!project) return;
  const job = await submitProjectJob("music.generate", generateRequest(project, chapter, directory));
  update((p) => markMusicJob(p, [chapter.id], job.id));
}

/** Submits music.generate for the chapters with a mood and without music, one job each. */
async function generate(project: Project, directory: string): Promise<void> {
  for (const chapter of unsearchedChapters(project)) await generateFor(chapter, directory);
}

/** The Windows app can make music with a local generator; the web version cannot. */
export const canGenerateMusic = (): boolean => requireClient().capabilities.localModels;

/** Submits music.moments for the chapters whose scenes were not read for moments. */
async function readMoments(project: Project): Promise<void> {
  const { update } = useProject.getState();
  for (const request of momentsRequests(project, unreadMomentChapters(project))) {
    const job = await submitProjectJob("music.moments", request.params);
    update((p) => markMomentsJob(p, request.chapterIds, job.id));
  }
}

/** Starts choosing music; `again` forgets the moods and the pieces found before. */
export async function chooseMusic(again: boolean): Promise<void> {
  const state = useAutoMusic.getState();
  state.set({ report: null, error: null, submitting: true });
  const { update } = useProject.getState();
  update((p) => clearMusicErrors(again ? forgetMusic(p) : p));
  try {
    await plan(useProject.getState().project!);
    await readMoments(useProject.getState().project!);
  } catch (e) {
    state.set({ error: message(e) });
  }
  state.set({ submitting: false, waiting: true });
}

/**
 * Drives the choice of music from App: once the moods are chosen the pieces are searched, and
 * once every job is done the music is laid on the timeline.
 */
export function useAutoMusicFlow(): void {
  const { waiting, submitting } = useAutoMusic();
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  const planning = project ? scriptOf(project).chapters.some((c) => musicOf(c).plan_job_id) : false;
  const running = project ? musicJobIds(project).length > 0 : false;
  const toSearch = project && !planning ? unsearchedChapters(project).length : 0;
  useEffect(() => {
    if (!waiting || submitting || !project || !directory || planning) return;
    const state = useAutoMusic.getState();
    if (toSearch > 0) {
      state.set({ submitting: true });
      const making = canGenerateMusic() && generateOn(musicTrackOf(project.timeline));
      (making ? generate(project, directory) : search(project, directory))
        .catch((e) => state.set({ error: message(e) }))
        .finally(() => state.set({ submitting: false }));
      return;
    }
    if (!running) place();
  }, [waiting, submitting, project, directory, planning, running, toSearch]);
}

/** "Music by chapters" (step 9, ADR 0033): moods of the chapters and the pieces found for them. */
export function AutoMusic() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const edit = useProject((s) => s.edit);
  const { waiting, submitting, report, beats, error, set } = useAutoMusic();
  const [open, setOpen] = useState(false);

  const chapters = scriptOf(project).chapters;
  const spans = new Set(chapterSpans(project).map((s) => s.chapterId));
  const busy = musicJobIds(project).length > 0 || submitting;
  const failed = chapters.filter((c) => musicOf(c).error).length;
  const ready = chapters.length > 0 && isAssembled(project);
  const laid = musicTrackOf(project.timeline)?.clips.some((c) => c.params?.music) ?? false;
  const track = musicTrackOf(project.timeline);
  const accents = track ? accentsOn(track) : true;
  const directory = useProject((s) => s.directory);
  const canMake = canGenerateMusic();
  const making = canMake && generateOn(track);
  const remake = (chapter: ScriptChapter) => {
    if (!directory) return;
    set({ waiting: true, report: null, error: null });
    generateFor(chapter, directory).catch((e) => set({ error: message(e) }));
  };
  const toggleAccents = (on: boolean) =>
    edit("history.musicAccents", (tl) => {
      const next = setMusicAccents(tl, on);
      if (!next) return null;
      return (laid && placeMusic(project, next, () => newId("clip"))?.timeline) || next;
    });
  const momentLines = (id: string) =>
    (musicOf(chapters.find((c) => c.id === id)!).moments ?? []).map((x) => t(`music.moment.${x.kind}`, { anchor: x.anchor }));
  const titles = (id: string) =>
    musicOf(chapters.find((c) => c.id === id)!)
      .tracks.map((tr) => musicOf(chapters.find((c) => c.id === id)!).candidates.find((x) => x.id === tr.candidate_id)?.title ?? "")
      .filter(Boolean)
      .join(" · ");

  const cancel = async () => {
    set({ waiting: false });
    for (const id of new Set(musicJobIds(project))) await requireClient().cancelJob(id).catch(() => undefined);
  };

  return (
    <section className="graphics-category">
      <h4 className="faint small">{t("music.title")}</h4>
      <p className="faint small">{t("music.hint")}</p>
      {!ready && <p className="note warn small">{t("music.needAssembly")}</p>}
      <div className="row wrap">
        <button className="btn small primary" disabled={!ready || busy} onClick={() => void chooseMusic(false)}>
          <Music size={13} />
          {t("music.choose")}
        </button>
        <button className="btn small" disabled={!ready || busy} title={t("music.againHint")} onClick={() => void chooseMusic(true)}>
          <RefreshCw size={13} />
          {t("music.again")}
        </button>
        {laid && (
          <button className="btn small" disabled={busy} title={t("music.beatsHint")} onClick={() => void cutOnBeats()}>
            <AudioLines size={13} />
            {t("music.beats")}
          </button>
        )}
        {laid && (
          <button className="btn small" disabled={busy} onClick={() => edit("history.clearMusic", (tl) => clearMusic(tl))}>
            <Trash2 size={13} />
            {t("music.clear")}
          </button>
        )}
      </div>
      <label className="row small" title={t("music.accentsHint")}>
        <input type="checkbox" checked={accents} disabled={busy || !track || track.locked} onChange={(e) => toggleAccents(e.target.checked)} />
        {t("music.accents")}
      </label>
      {canMake && (
        <label className="row small" title={t("music.generateHint")}>
          <input
            type="checkbox"
            checked={making}
            disabled={busy || !track || track.locked}
            onChange={(e) => edit("history.musicGenerate", (tl) => setMusicGenerate(tl, e.target.checked))}
          />
          {t("music.generate")}
        </label>
      )}
      {busy && (
        <div className="row small">
          <span className="faint">{t("music.working")}</span>
          <button className="btn ghost small" onClick={() => void cancel()}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {waiting && !busy && <p className="faint small">{t("music.placing")}</p>}
      {report && <p className="faint small">{t("music.report", report)}</p>}
      {beats && <p className="faint small">{beats === "none" ? t("music.beatsNone") : t("music.beatsReport", beats)}</p>}
      {failed > 0 && !busy && <p className="note warn small">{t("music.failed", { count: failed })}</p>}
      {error && <p className="note warn small">{error}</p>}
      {chapters.some((c) => musicOf(c).mood) && (
        <button className="btn ghost small" onClick={() => setOpen(!open)}>
          {t(open ? "music.hideChapters" : "music.showChapters")}
        </button>
      )}
      {open &&
        chapters
          .filter((c) => spans.has(c.id))
          .map((chapter, index) => {
            const m = musicOf(chapter);
            const change = (mood: string, style: string) => {
              update((p) => setChapterMood(p, chapter.id, mood, style));
              set({ waiting: true, report: null });
            };
            return (
              <div key={chapter.id} className="inspector-field">
                <span className="small">
                  {index + 1}. {chapter.title}
                </span>
                <div className="row">
                  <select value={m.mood} disabled={busy} aria-label={t("music.mood")} onChange={(e) => change(e.target.value, m.style || STYLES[0])}>
                    {!m.mood && <option value="">—</option>}
                    {MOODS.map((id) => (
                      <option key={id} value={id}>
                        {t(`music.moods.${id}`)}
                      </option>
                    ))}
                  </select>
                  <select value={m.style} disabled={busy || !m.mood} aria-label={t("music.style")} onChange={(e) => change(m.mood, e.target.value)}>
                    {!m.style && <option value="">—</option>}
                    {STYLES.map((id) => (
                      <option key={id} value={id}>
                        {t(`music.styles.${id}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="row">
                  <span className="faint small grow">{m.job_id || m.plan_job_id ? t("music.searching") : m.error ? m.error : titles(chapter.id) || t("music.none")}</span>
                  {canMake && m.mood && (
                    <button className="btn ghost icon small" disabled={busy || !directory} title={t("music.generateOne")} onClick={() => remake(chapter)}>
                      <Sparkles size={12} />
                    </button>
                  )}
                </div>
                {accents &&
                  momentLines(chapter.id).map((line) => (
                    <span key={line} className="faint small">
                      {line}
                    </span>
                  ))}
              </div>
            );
          })}
    </section>
  );
}
