import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, ImageOff, Images, Languages, Plus, Search, Settings2, Sparkles, X } from "lucide-react";
import { confirmProviders } from "../../lib/preflight";
import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../../components/Modal";
import { StyleBiblePanel } from "../../components/StyleBiblePanel";
import { CandidateThumb } from "../../components/CandidateThumb";
import type { MediaCandidate, ProvidersState, Scene } from "../../engine/types";
import { budgetFor, formatUsd, generatorsOf, isPaid, modelOf, priceOf, projectSpend } from "../../lib/generators";
import { submitProjectJob, useJob, waitForJob } from "../../lib/jobs";
import { queryLanguage } from "../../lib/queryLanguage";
import { manualPrompt } from "../../lib/manualAi";
import { openUrl } from "../../lib/platform";
import {
  canGenerate,
  customSearchRequest,
  downloadRequest,
  generateRequests,
  hasVisual,
  markSceneJob,
  moreSearchRequest,
  patchScenes,
  scenesOf,
  searchRequests,
  type SceneJobRequest,
} from "../../lib/storyboard";
import { bibleOf } from "../../lib/styleBible";
import { formatDuration } from "../../lib/time";
import { useStable } from "../../lib/useStable";
import { scriptOf } from "../../lib/wizard";
import { requireClient, useEngine } from "../../state/engineStore";
import { useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { isShortProject } from "../../lib/frame";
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
  // Pictures a paid generator would make, waiting for the user's yes and limit (ADR 0071).
  const [spend, setSpend] = useState<{ requests: SceneJobRequest[]; count: number; then?: () => Promise<void> } | null>(null);
  const [limit, setLimit] = useState("");

  useEffect(() => {
    if (!client?.capabilities.mediaSearch) return;
    client.providers().then(setSources, () => setSources(null));
  }, [client]);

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

  /** Pictures from a paid generator wait for the user's yes and limit; free ones go at once. */
  const paint = (requests: SceneJobRequest[]) => {
    const state = sources ? generatorsOf(sources, "image").find((g) => g.entry?.enabled && g.ready) : undefined;
    if (state && isPaid(state.info)) ask(requests);
    else void submit("image.generate", requests);
  };
  function ask(requests: SceneJobRequest[], then?: () => Promise<void>) {
    const count = requests.reduce((n, r) => n + r.sceneIds.length, 0);
    const state = generatorsOf(sources, "image").find((g) => g.entry?.enabled && g.ready);
    const each = state ? (priceOf(state.info, modelOf(state)) ?? 0) : 0;
    setLimit(budgetFor(each * count).toFixed(2));
    setSpend({ requests, count, then });
  }
  const confirmSpend = async () => {
    if (!spend) return;
    const total = Math.max(0, Number(limit) || 0);
    const { requests, count, then } = spend;
    setSpend(null);
    // The limit is shared by the batches in proportion to their pictures.
    await submit(
      "image.generate",
      requests.map((r) => ({ ...r, params: { ...r.params, budget_usd: Math.round((total * r.sceneIds.length * 1000) / count) / 1000 } })),
    );
    await then?.();
  };

  // Stable handlers: a change of one scene renders only its card.
  const pick = useStable((scene: Scene, c: MediaCandidate) => void submit("media.download", [downloadRequest(scene, c, directory)]));
  const generateOne = useStable(
    (scene: Scene) => void paint(generateRequests([scene], directory, { bible: bibleOf(useProject.getState().project!), vertical: isShortProject(useProject.getState().project!) })),
  );
  const searchOne = useStable((scene: Scene, query: string) => void searchQuery(scene, query));
  const searchMore = useStable((scene: Scene) => void submit("media.search", [moreSearchRequest(useProject.getState().project!, scene, directory)]));

  /**
   * One query of the scene. A query typed in another language is translated into English
   * first (sources understand English best) and joins the scene's queries (ADR 0091).
   */
  const searchQuery = async (scene: Scene, query: string): Promise<void> => {
    let english = query;
    const language = queryLanguage(query);
    if (language !== "en") {
      try {
        const job = await submitProjectJob("script.translate", {
          source_language: language,
          language: "en",
          kind: "texts",
          context: useProject.getState().project?.title ?? "",
          items: [{ id: "q", parts: [query] }],
        });
        const done = await waitForJob(job.id);
        const items = ((done.result ?? {}) as { items?: { parts: string[] }[] }).items;
        const translated = done.status === "done" ? items?.[0]?.parts.join(" ").trim() : "";
        if (translated) english = translated;
      } catch {
        // Not translated: the query is searched as typed.
      }
      if (english !== query)
        update((p) =>
          patchScenes(p, [scene.id], (s) =>
            s.search_queries.some((q) => q.toLowerCase() === english.toLowerCase()) ? s : { ...s, search_queries: [...s.search_queries, english].slice(-6) },
          ),
        );
    }
    await submit("media.search", [customSearchRequest(useProject.getState().project!, scene, english, directory)]);
  };
  const openSettings = useStable(onOpenSettings);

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
  const bible = bibleOf(project);
  const vertical = isShortProject(project);
  const withVisual = scenes.filter((s) => hasVisual(project, s)).length;
  const noQueries = scenes.filter((s) => !s.search_queries.length).length;
  // The first enabled image generator (ADR 0042, 0071).
  const active = generatorsOf(sources, "image").find((g) => g.entry?.enabled && g.ready);
  const generator = active?.entry;
  const generatorName = active?.info.name;
  const price = active ? priceOf(active.info, modelOf(active)) : null;
  const spent = projectSpend(project);
  const pending = scenes.filter((s) => !hasVisual(project, s) && !s.media_job_id);
  // "Generated" shots are made by the generator when it is on; the others are searched for.
  const toGenerate = generator ? pending.filter((s) => s.shot_type === "generated" && canGenerate(s)) : [];
  const toSearch = pending.filter((s) => !toGenerate.includes(s) && s.search_queries.length);
  const missing = [...toGenerate, ...toSearch];
  const missingGenerable = generator ? pending.filter(canGenerate) : [];
  const working = scenes.filter((s) => s.media_job_id).length;

  const findMissing = async () => {
    if (toGenerate.length && !(await confirmProviders("image"))) return;
    const search = () => submit("media.search", searchRequests(project, toSearch, directory));
    if (price !== null && toGenerate.length) return ask(generateRequests(toGenerate, directory, { bible, vertical }), search);
    await submit("image.generate", generateRequests(toGenerate, directory, { bible, vertical }));
    await search();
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
    .concat(generatorName ? [generatorName] : [])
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
              {spent > 0 && ` · ${t("generators.spent", { usd: formatUsd(spent) })}`}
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
          {generator && (
            <button
              className="btn"
              disabled={!missingGenerable.length}
              title={t("visuals.generateHint")}
              onClick={() => paint(generateRequests(missingGenerable, directory, { bible, vertical }))}
            >
              <Sparkles size={15} />
              {t("visuals.generateMissing", { count: missingGenerable.length })}
            </button>
          )}
          <button className="btn primary" disabled={!missing.length} onClick={() => void findMissing()}>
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
      {spend && active && (
        <Modal title={t("generators.confirmTitle")} onClose={() => setSpend(null)}>
          <div className="column">
            <p>
              {t("generators.confirmText", {
                count: spend.count,
                name: active.info.name,
                model: modelOf(active),
                total: formatUsd((price ?? 0) * spend.count),
              })}
            </p>
            <label className="field">
              <span>{t("generators.limit")}</span>
              <input className="input" type="number" min={0} step={0.01} value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
            <p className="faint small">{t("generators.limitHint")}</p>
            <div className="row">
              <span className="grow" />
              <button className="btn" onClick={() => setSpend(null)}>
                {t("common.cancel")}
              </button>
              <button className="btn primary" disabled={!(Number(limit) > 0)} onClick={() => void confirmSpend()}>
                <Sparkles size={15} />
                {t("generators.confirm", { usd: formatUsd(Number(limit) || 0) })}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <StyleBiblePanel />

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
                  onOpenSettings={openSettings}
                  onPick={pick}
                  onGenerate={generator && canGenerate(scene) ? generateOne : undefined}
                  onSearch={searchOne}
                  onMore={searchMore}
                />
              ))}
          </section>
        );
      })}
    </div>
  );
}

const VisualCard = memo(function VisualCard({
  scene,
  number,
  onOpenSettings,
  onPick,
  onSearch,
  onMore,
  onGenerate,
}: {
  scene: Scene;
  number: number;
  onOpenSettings: () => void;
  onPick: (scene: Scene, candidate: MediaCandidate) => void;
  onSearch: (scene: Scene, query: string) => void;
  /** "More": the next page of every query and source, added to the candidates. */
  onMore: (scene: Scene) => void;
  /** A new picture from the image generator (when one is enabled and the scene has a prompt). */
  onGenerate?: (scene: Scene) => void;
}) {
  const { t } = useTranslation();
  const job = useJob(scene.media_job_id);
  const [query, setQuery] = useState("");
  const chosen = scene.candidates.find((c) => c.id === scene.chosen_candidate);
  const busy = !!scene.media_job_id;
  const [copied, setCopied] = useState(false);
  const copyPrompt = async () => {
    const project = useProject.getState().project;
    const bible = project ? bibleOf(project) : undefined;
    const queries = scene.search_queries.filter(Boolean);
    const text = [manualPrompt(scene, bible), queries.length ? `\n${queries.join("\n")}` : ""].join("");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="visual-card">
      <div className="visual-main">
        <div className="visual-preview">
          {chosen ? (
            <CandidateThumb candidate={chosen} />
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
            <span className="faint small visual-credit" title={chosen.prompt ?? undefined}>
              {[chosen.author, chosen.license, t(`visuals.providers.${chosen.provider}`, { defaultValue: chosen.provider })]
                .filter(Boolean)
                .join(" · ")}
              {chosen.page_url && (
                <button className="btn ghost icon small" title={t("visuals.openPage")} onClick={() => void openUrl(chosen.page_url)}>
                  <ExternalLink size={12} />
                </button>
              )}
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
              onClick={() => c.id !== scene.chosen_candidate && onPick(scene, c)}
            >
              <CandidateThumb candidate={c} />
            </button>
          ))}
          <button
            className="candidate candidate-more"
            disabled={busy || !!scene.search_exhausted}
            title={scene.search_exhausted ? t("visuals.moreNone") : t("visuals.moreHint")}
            onClick={() => onMore(scene)}
          >
            <Plus size={16} />
            <span className="small">{scene.search_exhausted ? t("visuals.moreNoneShort") : t("visuals.more")}</span>
          </button>
        </div>
      )}
      {scene.search_queries.length > 0 && (
        <div className="row wrap query-chips">
          {scene.search_queries.map((q) => (
            <button key={q} className="chip" disabled={busy} title={t("visuals.queryHint")} onClick={() => onSearch(scene, q)}>
              <Search size={11} /> {q}
            </button>
          ))}
          {scene.candidates.length === 0 && (
            <button className="chip" disabled={busy} title={t("visuals.moreHint")} onClick={() => onMore(scene)}>
              <Plus size={11} /> {t("visuals.allQueries")}
            </button>
          )}
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) onSearch(scene, query.trim());
        }}
      >
        <input
          className="input small grow"
          title={t("visuals.ownQueryHint")}
          placeholder={t("visuals.ownQuery")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn small" type="submit" disabled={busy || !query.trim()}>
          {queryLanguage(query) !== "en" ? <Languages size={13} /> : <Search size={13} />}
          {t("visuals.search")}
        </button>
        {onGenerate && (
          <button className="btn small" type="button" disabled={busy} title={scene.image_prompt} onClick={() => onGenerate(scene)}>
            <Sparkles size={13} />
            {t("visuals.generate")}
          </button>
        )}
        <button className="btn small" type="button" title={t("visuals.promptHint")} onClick={() => void copyPrompt()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t("visuals.promptCopied") : t("visuals.prompt")}
        </button>
      </form>
      {job && <JobLine job={job} />}
      {scene.media_error && !busy && <JobLine error={scene.media_error} onOpenSettings={onOpenSettings} />}
    </div>
  );
});
