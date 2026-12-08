import { ChevronDown, ChevronRight, ExternalLink, ImageOff, Images, Search, Settings2, Video, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaCandidate, ProvidersState, Scene } from "../../engine/types";
import { submitProjectJob, useJob } from "../../lib/jobs";
import { openUrl } from "../../lib/platform";
import {
  customSearchRequest,
  downloadRequest,
  hasVisual,
  markSceneJob,
  scenesOf,
  searchRequests,
  type SceneJobRequest,
} from "../../lib/storyboard";
import { formatDuration } from "../../lib/time";
import { scriptOf } from "../../lib/wizard";
import { requireClient, useEngine } from "../../state/engineStore";
import { useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { sceneSeconds } from "./StoryboardStep";

/** Music and sound libraries share the list of sources but give no pictures (ADR 0033, 0036). */
const MUSIC_ONLY = new Set(["incompetech", "freesound"]);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function VisualsStep({
  onOpenSettings,
  onGoTo,
}: {
  onOpenSettings: () => void;
  onGoTo: (step: "storyboard") => void;
}) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const update = useProject((s) => s.update);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<ProvidersState | null>(null);
  const [open, setOpen] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (!client?.capabilities.mediaSearch) return;
    client.providers().then(setSources, () => setSources(null));
  }, [client]);

  if (!client?.capabilities.mediaSearch) return <p className="note">{t("visuals.webLater")}</p>;
  const scenes = scenesOf(project);
  if (!scenes.length) {
    return (
      <div className="step">
        <p className="note warn">{t("visuals.needStoryboard")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("storyboard")}>
            {t("wizard.steps.storyboard")}
          </button>
        </div>
      </div>
    );
  }

  const chapters = scriptOf(project).chapters;
  const withVisual = scenes.filter((s) => hasVisual(project, s)).length;
  const noQueries = scenes.filter((s) => !s.search_queries.length).length;
  const missing = scenes.filter((s) => !hasVisual(project, s) && s.search_queries.length && !s.media_job_id);
  const working = scenes.filter((s) => s.media_job_id).length;

  const submit = async (kind: string, requests: SceneJobRequest[]) => {
    setError(null);
    try {
      for (const request of requests) {
        const job = await submitProjectJob(kind, request.params);
        update((p) => markSceneJob(p, request.sceneIds, job.id, "media"));
      }
    } catch (e) {
      setError(message(e));
    }
  };

  const cancelAll = async () => {
    const ids = new Set(scenes.map((s) => s.media_job_id).filter((id): id is string => !!id));
    for (const id of ids) await requireClient().cancelJob(id).catch(() => undefined);
  };

  const media = (sources?.settings.media ?? []).filter((e) => e.enabled && !MUSIC_ONLY.has(e.id));
  const sourceLine = media
    .map((e) => {
      const info = sources?.providers.find((p) => p.id === e.id);
      if (!info) return null;
      return info.needs_key && !info.has_key ? `${info.name} (${t("providers.noKey")})` : info.name;
    })
    .filter(Boolean)
    .join(" · ");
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
            <strong>{t("visuals.progress", { done: withVisual, total: scenes.length })}</strong>
            <div className="muted small">
              {sourceLine ? t("visuals.sources", { list: sourceLine }) : t("visuals.noSources")}
              {working > 0 && ` · ${t("voice.working", { count: working })}`}
            </div>
          </div>
          <button className="btn ghost" onClick={onOpenSettings} title={t("visuals.sourcesSettings")}>
            <Settings2 size={15} />
          </button>
          {working > 0 && (
            <button className="btn" onClick={() => void cancelAll()}>
              <X size={15} />
              {t("voice.stop")}
            </button>
          )}
          <button
            className="btn primary"
            disabled={!missing.length}
            onClick={() => void submit("media.search", searchRequests(project, missing, directory))}
          >
            <Images size={15} />
            {t("visuals.findMissing", { count: missing.length })}
          </button>
        </div>
        <p className="faint small">{t("visuals.hint")}</p>
        {noQueries > 0 && (
          <div className="row note warn">
            <span className="grow">{t("visuals.noQueries", { count: noQueries })}</span>
            <button className="btn small" onClick={() => onGoTo("storyboard")}>
              {t("wizard.steps.storyboard")}
            </button>
          </div>
        )}
        {error && <JobLine error={error} onOpenSettings={onOpenSettings} />}
      </div>

      {chapters.map((chapter, index) => {
        const own = scenes.filter((s) => s.chapter_id === chapter.id);
        if (!own.length) return null;
        const first = scenes.indexOf(own[0]!);
        const expanded = isOpen(chapter.id, index);
        const done = own.filter((s) => hasVisual(project, s)).length;
        return (
          <section className="chapter" key={chapter.id}>
            <div className="chapter-head clickable" onClick={() => toggle(chapter.id, index)}>
              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <span className="step-num">{index + 1}</span>
              <strong className="grow">{chapter.title}</strong>
              <span className="faint small">{t("visuals.chapterProgress", { done, total: own.length })}</span>
            </div>
            {expanded &&
              own.map((scene, i) => (
                <VisualCard
                  key={scene.id}
                  scene={scene}
                  number={first + i + 1}
                  onOpenSettings={onOpenSettings}
                  onPick={(c) => void submit("media.download", [downloadRequest(scene, c, directory)])}
                  onSearch={(query) =>
                    void submit("media.search", [customSearchRequest(project, scene, query, directory)])
                  }
                />
              ))}
          </section>
        );
      })}
    </div>
  );
}

function VisualCard({
  scene,
  number,
  onOpenSettings,
  onPick,
  onSearch,
}: {
  scene: Scene;
  number: number;
  onOpenSettings: () => void;
  onPick: (candidate: MediaCandidate) => void;
  onSearch: (query: string) => void;
}) {
  const { t } = useTranslation();
  const job = useJob(scene.media_job_id);
  const [query, setQuery] = useState("");
  const chosen = scene.candidates.find((c) => c.id === scene.chosen_candidate);
  const busy = !!scene.media_job_id;

  return (
    <div className="visual-card">
      <div className="visual-main">
        <div className="visual-preview">
          {chosen ? (
            <Thumb candidate={chosen} />
          ) : (
            <div className="visual-empty">
              <ImageOff size={20} />
            </div>
          )}
        </div>
        <div className="column grow">
          <div className="row">
            <span className="tag mono">#{number}</span>
            <span className="faint small mono">
              {formatDuration(scene.start_us)} · {t("storyboard.seconds", { s: sceneSeconds(scene) })}
            </span>
            <span className="tag">{t(`storyboard.shots.${scene.shot_type}`)}</span>
          </div>
          <span className="small">{scene.visual_description || <span className="faint">{scene.text}</span>}</span>
          {chosen && (
            <span className="faint small visual-credit">
              {[chosen.author, chosen.license, t(`visuals.providers.${chosen.provider}`, { defaultValue: chosen.provider })]
                .filter(Boolean)
                .join(" · ")}
              <button className="btn ghost icon small" title={t("visuals.openPage")} onClick={() => void openUrl(chosen.page_url)}>
                <ExternalLink size={12} />
              </button>
            </span>
          )}
        </div>
      </div>
      {scene.candidates.length > 0 && (
        <div className="candidate-strip">
          {scene.candidates.map((c) => (
            <button
              key={c.id}
              className={`candidate ${c.id === scene.chosen_candidate ? "selected" : ""}`}
              disabled={busy}
              title={[c.title, c.author, c.license, `${c.width}×${c.height}`].filter(Boolean).join(" · ")}
              onClick={() => c.id !== scene.chosen_candidate && onPick(c)}
            >
              <Thumb candidate={c} />
            </button>
          ))}
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) onSearch(query.trim());
        }}
      >
        <input
          className="input small grow"
          placeholder={scene.search_queries[0] ?? t("visuals.ownQuery")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn small" type="submit" disabled={busy || !query.trim()}>
          <Search size={13} />
          {t("visuals.search")}
        </button>
      </form>
      {job && <JobLine job={job} />}
      {scene.media_error && !busy && <JobLine error={scene.media_error} onOpenSettings={onOpenSettings} />}
    </div>
  );
}

function Thumb({ candidate }: { candidate: MediaCandidate }) {
  return (
    <span className="thumb">
      <img src={candidate.thumb_url} alt={candidate.title} loading="lazy" referrerPolicy="no-referrer" />
      {candidate.kind === "video" && (
        <span className="thumb-badge">
          <Video size={10} />
          {candidate.duration_us ? Math.round(candidate.duration_us / 1e6) : ""}
        </span>
      )}
    </span>
  );
}
