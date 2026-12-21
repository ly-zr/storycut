import { ChevronDown, ChevronRight, Clapperboard, RefreshCw, Scissors, Sparkles, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Scene, ShotType } from "../../engine/types";
import { SHOT_TYPES } from "../../engine/types";
import { submitProjectJob, useJob } from "../../lib/jobs";
import {
  buildScenes,
  describeRequests,
  isDescribed,
  markSceneJob,
  narrationLayout,
  patchScenes,
  retimeScenes,
  scenesOf,
  withScenes,
} from "../../lib/storyboard";
import { formatDuration } from "../../lib/time";
import { useStable } from "../../lib/useStable";
import { scriptOf } from "../../lib/wizard";
import { requireClient } from "../../state/engineStore";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { ReaderButton, ReaderText } from "../../components/ReaderTranslation";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const sceneSeconds = (scene: Scene) => ((scene.end_us - scene.start_us) / 1e6).toFixed(1);

export function StoryboardStep({
  onOpenSettings,
  onGoTo,
}: {
  onOpenSettings: () => void;
  onGoTo: (step: "script" | "voice" | "visuals") => void;
}) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string> | null>(null);

  // The layout depends on the script, the voice-over and the pace only.
  const layout = useMemo(
    () => narrationLayout(project),
    [project.script, project.voices, project.brief],
  );
  const retimed = useMemo(() => retimeScenes(project, layout), [project, layout]);

  // Keep scene times in step with the voice-over (a re-voiced paragraph changes them).
  useEffect(() => {
    if (!retimed.changed) return;
    update((p) => {
      const next = retimeScenes(p);
      return next.changed ? withScenes(p, () => next.scenes) : p;
    });
  }, [retimed.changed, update]);

  const scenes = scenesOf(project);
  const chapters = scriptOf(project).chapters;

  const describe = async (targets: Scene[]) => {
    setError(null);
    try {
      for (const request of describeRequests(useProject.getState().project!, targets)) {
        const job = await submitProjectJob("storyboard.describe", request.params);
        update((p) => markSceneJob(p, request.sceneIds, job.id, "describe"));
      }
    } catch (e) {
      setError(message(e));
    }
  };

  // Stable handlers: a change of one scene renders only its card.
  const describeOne = useStable((scene: Scene) => void describe([scene]));
  const changeScene = useStable((id: string, change: Partial<Scene>) => update((p) => patchScenes(p, [id], (s) => ({ ...s, ...change }))));
  const openSettings = useStable(onOpenSettings);

  if (!layout.words.length) {
    return (
      <div className="step">
        <p className="note warn">{t("storyboard.needScript")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("script")}>
            {t("wizard.steps.script")}
          </button>
        </div>
      </div>
    );
  }

  const undescribed = scenes.filter((s) => !isDescribed(s) && !s.describe_job_id);
  const working = scenes.filter((s) => s.describe_job_id).length;
  const described = scenes.filter(isDescribed).length;

  const split = async () => {
    if (scenes.length && !window.confirm(t("storyboard.rebuildConfirm"))) return;
    setError(null);
    // A version snapshot before a mass change, so the old storyboard can be restored.
    if (described) await snapshotBefore("storyboard");
    update((p) => withScenes(p, () => buildScenes(p)));
  };

  const cancelAll = async () => {
    const ids = new Set(scenes.map((s) => s.describe_job_id).filter((id): id is string => !!id));
    for (const id of ids) await requireClient().cancelJob(id).catch(() => undefined);
  };

  const isOpen = (chapterId: string, index: number) => (open ? open.has(chapterId) : index === 0);
  const toggle = (chapterId: string, index: number) => {
    const next = new Set(open ?? (chapters[0] ? [chapters[0].id] : []));
    if (isOpen(chapterId, index)) next.delete(chapterId);
    else next.add(chapterId);
    setOpen(next);
  };

  return (
    <div className="step">
      <div className="card">
        <div className="script-head">
          <div className="grow">
            <strong>
              {scenes.length
                ? t("storyboard.summary", { count: scenes.length, duration: formatDuration(layout.duration_us) })
                : t("storyboard.empty", { duration: formatDuration(layout.duration_us) })}
            </strong>
            <div className="muted small">
              {scenes.length ? t("storyboard.described", { done: described, total: scenes.length }) : t("storyboard.splitHint")}
              {working > 0 && ` · ${t("voice.working", { count: working })}`}
            </div>
          </div>
          {described > 0 && (
            <>
              <ReaderButton section="storyboard" source={project.language} texts={() => scenes.map((s) => s.visual_description)} />
              <ReaderButton section="queries" source="en" texts={() => scenes.map((s) => s.search_queries.join("; "))} />
            </>
          )}
          {working > 0 && (
            <button className="btn" onClick={() => void cancelAll()}>
              <X size={15} />
              {t("voice.stop")}
            </button>
          )}
          <button
            className={`btn ${scenes.length ? "" : "primary"}`}
            // A translation keeps the scenes of its source (ADR 0063).
            disabled={!!project.translation}
            title={project.translation ? t("langVersions.storyboardNote") : undefined}
            onClick={() => void split()}
          >
            <Scissors size={15} />
            {scenes.length ? t("storyboard.rebuild") : t("storyboard.split")}
          </button>
          {scenes.length > 0 && (
            <button className="btn primary" disabled={!undescribed.length} onClick={() => void describe(undescribed)}>
              <Sparkles size={15} />
              {described ? t("storyboard.describeMissing", { count: undescribed.length }) : t("storyboard.describeAll")}
            </button>
          )}
        </div>
        {layout.estimated > 0 && (
          <div className="row note">
            <span className="grow">{t("storyboard.estimated", { count: layout.estimated })}</span>
            <button className="btn small" onClick={() => onGoTo("voice")}>
              {t("wizard.steps.voice")}
            </button>
          </div>
        )}
        {layout.estimated === 0 && layout.untimed > 0 && <p className="note small">{t("storyboard.untimed", { count: layout.untimed })}</p>}
        {retimed.stale.size > 0 && <p className="note warn">{t("storyboard.stale", { count: retimed.stale.size })}</p>}
        {error && <JobLine error={error} onOpenSettings={onOpenSettings} />}
      </div>

      {scenes.length > 0 &&
        chapters.map((chapter, index) => {
          const own = scenes.filter((s) => s.chapter_id === chapter.id);
          if (!own.length) return null;
          const first = scenes.indexOf(own[0]!);
          const expanded = isOpen(chapter.id, index);
          return (
            <section className="chapter" key={chapter.id}>
              <div className="chapter-head clickable" onClick={() => toggle(chapter.id, index)}>
                {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span className="step-num">{index + 1}</span>
                <strong className="grow">{chapter.title}</strong>
                <span className="faint small">
                  {t("storyboard.chapterScenes", { count: own.length })} · {formatDuration(own[0]!.start_us)}
                </span>
              </div>
              {expanded &&
                own.map((scene, i) => (
                  <SceneCard
                    key={scene.id}
                    scene={scene}
                    number={first + i + 1}
                    stale={retimed.stale.has(scene.id)}
                    onOpenSettings={openSettings}
                    onDescribe={describeOne}
                    onChange={changeScene}
                  />
                ))}
            </section>
          );
        })}

      {described > 0 && (
        <div className="row">
          <span className="grow" />
          <button className="btn" onClick={() => onGoTo("visuals")}>
            <Clapperboard size={15} />
            {t("wizard.steps.visuals")}
          </button>
        </div>
      )}
    </div>
  );
}

const SceneCard = memo(function SceneCard({
  scene,
  number,
  stale,
  onOpenSettings,
  onDescribe,
  onChange: onSceneChange,
}: {
  scene: Scene;
  number: number;
  stale: boolean;
  onOpenSettings: () => void;
  onDescribe: (scene: Scene) => void;
  onChange: (sceneId: string, change: Partial<Scene>) => void;
}) {
  const { t } = useTranslation();
  const job = useJob(scene.describe_job_id);
  const onChange = (change: Partial<Scene>) => onSceneChange(scene.id, change);
  const [queries, setQueries] = useState(scene.search_queries.join("; "));
  useEffect(() => setQueries(scene.search_queries.join("; ")), [scene.search_queries]);

  const commitQueries = () => {
    const list = queries
      .split(";")
      .map((q) => q.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (list.join("; ") !== scene.search_queries.join("; ")) onChange({ search_queries: list });
  };

  return (
    <div className={`scene-card ${stale ? "stale" : ""}`}>
      <div className="scene-top">
        <span className="tag mono">#{number}</span>
        <span className="faint small mono">
          {formatDuration(scene.start_us)} · {t("storyboard.seconds", { s: sceneSeconds(scene) })}
        </span>
        <span className="scene-text grow">{scene.text}</span>
        <select
          className="select small"
          value={scene.shot_type}
          title={t("storyboard.shotType")}
          onChange={(e) => onChange({ shot_type: e.target.value as ShotType })}
        >
          {SHOT_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`storyboard.shots.${type}`)}
            </option>
          ))}
        </select>
        <button className="btn ghost icon small" disabled={!!scene.describe_job_id} title={t("storyboard.redescribe")} onClick={() => onDescribe(scene)}>
          <RefreshCw size={13} />
        </button>
      </div>
      <textarea
        className="input textarea small"
        rows={2}
        placeholder={t("storyboard.descriptionPlaceholder")}
        value={scene.visual_description}
        onChange={(e) => onChange({ visual_description: e.target.value })}
      />
      <ReaderText section="storyboard" text={scene.visual_description} />
      <label className="row small">
        <span className="faint grow-0">{t("storyboard.queries")}</span>
        <input
          className="input small grow"
          placeholder={t("storyboard.queriesPlaceholder")}
          value={queries}
          onChange={(e) => setQueries(e.target.value)}
          onBlur={commitQueries}
          onKeyDown={(e) => e.key === "Enter" && commitQueries()}
        />
      </label>
      <ReaderText section="queries" source="en" text={scene.search_queries.join("; ")} />
      {scene.image_prompt && (
        <details className="small faint">
          <summary>{t("storyboard.imagePrompt")}</summary>
          <textarea
            className="input textarea prompt-textarea"
            rows={promptRows(scene.image_prompt)}
            value={scene.image_prompt}
            onChange={(e) => onChange({ image_prompt: e.target.value })}
          />
        </details>
      )}
      {job && <JobLine job={job} />}
      {scene.describe_error && !scene.describe_job_id && <JobLine error={scene.describe_error} onOpenSettings={onOpenSettings} />}
    </div>
  );
});

/** Enough rows to show the whole prompt without scrolling (about 90 characters a row). */
function promptRows(text: string): number {
  const rows = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 90)), 0);
  return Math.min(16, Math.max(4, rows + 1));
}
