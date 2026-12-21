import { AudioLines, ChevronDown, ChevronRight, Download, FileAudio, Mic, Play, RefreshCw, Square, Star, UserPlus, X } from "lucide-react";
import { confirmProviders } from "../../lib/preflight";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Paragraph, Project, TtsVoice, VoiceCatalog, VoiceSegment, VoiceSettings } from "../../engine/types";
import { cachedUrl, play, stopPlayback, usePlayer } from "../../lib/audioPlayer";
import { checkStress, submitProjectJob, useJob } from "../../lib/jobs";
import { isTauri, pickMediaFiles } from "../../lib/platform";
import { formatDuration } from "../../lib/time";
import { useStable } from "../../lib/useStable";
import {
  alignJob,
  audioDurationUs,
  DEFAULT_CFG_WEIGHT,
  DEFAULT_EXAGGERATION,
  markAlignJob,
  markVoiceJob,
  needsTimings,
  paragraphJob,
  paragraphVoiceKey,
  QUOTE,
  respokenSegments,
  rolesIn,
  roleVoiceOf,
  segmentJob,
  speakerSettings,
  spokenText,
  timingProgress,
  voiceContext,
  voiceSettingsOf,
  voiceStatus,
  withRoleVoice,
  withVoiceSettings,
  type VoiceContext,
  type VoiceStatus,
} from "../../lib/voice";
import { scriptOf } from "../../lib/wizard";
import { checkLimit, scriptChars, voiceLimit, type VoiceLimit } from "../../lib/voiceLimits";
import { favoriteId, favoritesFirst, previewUrl, useFavoriteVoices } from "../../lib/voicePreview";
import { requireClient, useEngine } from "../../state/engineStore";
import { usePronunciation } from "../../state/pronunciationStore";
import { useProject } from "../../state/projectStore";
import { ImportVoiceButton } from "./ImportVoiceButton";
import { ExtendDialog } from "../../components/ExtendDialog";
import { needsExtension, shortfall } from "../../lib/extend";
import { JobLine } from "./JobLine";
import { ClickableText, PronunciationCard, StressCard, WordEditor } from "./Pronunciation";

/** How long the voice list waits after the last switch before the project takes the voice. */
const VOICE_COMMIT_MS = 800;
const SPEEDS = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.3];
/** Below this share of exactly heard words the voice may have misread the text. */
const LOW_MATCH = 0.6;
const NEEDS_VOICE: VoiceStatus[] = ["none", "stale", "error"];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Voice catalogs per engine client and language: returning to the step shows the last list at
// once and refreshes it in the background (a Chatterbox server can take ~20 s to answer).
const catalogCache = new WeakMap<object, Map<string, VoiceCatalog>>();
const cachedCatalog = (client: object | null | undefined, language: string) =>
  (client && catalogCache.get(client)?.get(language)) || null;
const storeCatalog = (client: object, language: string, catalog: VoiceCatalog) => {
  const map = catalogCache.get(client) ?? new Map<string, VoiceCatalog>();
  map.set(language, catalog);
  catalogCache.set(client, map);
};

export function VoiceStep({ onGoTo }: { onGoTo: (step: "script") => void }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const update = useProject((s) => s.update);
  const settings = useMemo(() => voiceSettingsOf(project), [project.voices]);
  const [catalog, setCatalog] = useState<VoiceCatalog | null>(() => cachedCatalog(client, project.language));
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [extending, setExtending] = useState(false);

  useEffect(() => {
    if (!client?.capabilities.voice || !client.ttsVoices) return;
    let alive = true;
    setCatalogError(null);
    const cached = cachedCatalog(client, project.language);
    if (cached) setCatalog(cached);
    client.ttsVoices(project.language).then(
      (c) => {
        storeCatalog(client, project.language, c);
        if (alive) setCatalog(c);
      },
      (e: unknown) => alive && setCatalogError(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [client, project.language, reload]);

  const script = scriptOf(project);
  const paragraphs = script.chapters.flatMap((c) => c.paragraphs).filter((p) => p.text.trim());
  const voice = catalog?.voices.find((v) => v.provider === settings.provider && v.id === settings.voice);
  const global = usePronunciation((s) => s.dictionaries[project.language]);

  const ctx = useMemo(
    () => voiceContext(project, directory, voice?.license_url ?? null, global),
    // The context reads only the project's language, voices, dictionaries and stress marks.
    [directory, project.language, project.voices, project.pronunciation, project.stress, voice?.license_url, global],
  );

  // A project without a chosen voice gets the engine's preferred provider (Piper in the web
  // version outside Microsoft Edge, which Edge TTS refuses), saved so every step agrees.
  const preferred = client?.capabilities.preferredVoiceProvider;
  const chosen = Boolean((project.voices.narrator as Partial<VoiceSettings> | undefined)?.provider);
  useEffect(() => {
    if (!catalog || !preferred || chosen || preferred === settings.provider) return;
    const fallback = catalog.voices.find((v) => v.provider === preferred && v.language === project.language);
    if (fallback) update((p) => withVoiceSettings(p, { ...voiceSettingsOf(p), provider: preferred, voice: fallback.id }));
  }, [catalog, preferred, chosen, settings.provider, project.language, update]);

  // Stable handlers: a change of one paragraph renders only its card (150 paragraphs in an hour).
  const voiceOne = useStable((paragraph: Paragraph) => void voiceParagraph(paragraph).catch((e: unknown) => setError(message(e))));
  const voiceOneSegment = useStable((paragraph: Paragraph, segment: VoiceSegment) => void voiceSegment(paragraph, segment));

  if (!client?.capabilities.voice) return <p className="note">{t("voice.webLater")}</p>;
  if (!paragraphs.length) {
    return (
      <div className="step">
        <p className="note warn">{t("voice.needScript")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("script")}>
            {t("wizard.steps.script")}
          </button>
          <ImportVoiceButton />
        </div>
        <p className="muted small">{t("importVoice.withoutScript")}</p>
      </div>
    );
  }

  const setSettings = (change: Partial<VoiceSettings>) =>
    update((p) => withVoiceSettings(p, { ...voiceSettingsOf(p), ...change }));

  /** The voice context after the script's new words got their stress (ADR 0041). */
  const freshContext = async (): Promise<VoiceContext> => {
    await checkStress();
    const fresh = useProject.getState().project;
    return fresh ? voiceContext(fresh, directory, voice?.license_url ?? null, global) : ctx;
  };

  const voiceParagraph = async (paragraph: Paragraph, context?: VoiceContext) => {
    const request = paragraphJob(paragraph, context ?? (await freshContext()));
    if (!request) return;
    const job = await submitProjectJob("voice.synthesize", request.params);
    update((p) => markVoiceJob(p, paragraph.id, job.id));
  };

  const voiceSegment = async (paragraph: Paragraph, segment: VoiceSegment, context: VoiceContext = ctx) => {
    setError(null);
    try {
      const job = await submitProjectJob("voice.synthesize", segmentJob(paragraph, segment, context).params);
      update((p) => markVoiceJob(p, paragraph.id, job.id, segment.id));
    } catch (e) {
      setError(message(e));
    }
  };

  const statusOf = (p: Paragraph) => voiceStatus(p, paragraphVoiceKey(project, p), (s) => spokenText(s.text, ctx, p));
  const statuses = paragraphs.map(statusOf);
  const missing = paragraphs.filter((_, i) => NEEDS_VOICE.includes(statuses[i]!));
  const working = statuses.filter((s) => s === "working").length;
  const ready = statuses.filter((s) => s === "ready").length;
  const totalUs = paragraphs.reduce((sum, p) => sum + audioDurationUs(p.audio), 0);

  const voiceAll = async () => {
    if (!(await confirmProviders("tts", settings.provider))) return;
    setError(null);
    try {
      const context = await freshContext();
      const fresh = useProject.getState().project ?? project;
      for (const paragraph of missing) {
        // Audio stale only because a dictionary changed: just the fragments that read otherwise.
        const respoken = onlyRespoken(fresh, paragraph, context);
        if (respoken.length) for (const segment of respoken) await voiceSegment(paragraph, segment, context);
        else await voiceParagraph(paragraph, context);
      }
    } catch (e) {
      setError(message(e));
    }
  };

  const gap = working === 0 ? shortfall(project) : null;
  /** Voices only the paragraphs "Extend to duration" wrote. */
  const voiceNew = async (ids: string[]) => {
    const context = await freshContext();
    const fresh = useProject.getState().project;
    const wanted = new Set(ids);
    const added = (fresh ? scriptOf(fresh).chapters.flatMap((c) => c.paragraphs) : []).filter((p) => wanted.has(p.id));
    for (const paragraph of added) await voiceParagraph(paragraph, context);
  };

  const timings = client.capabilities.wordTimings ? timingProgress(paragraphs) : null;
  const unaligned = paragraphs.filter((p, i) => needsTimings(p, statuses[i]!));
  const aligning = paragraphs.filter((p) => p.audio?.align_job_id).length;

  const alignAll = async () => {
    setError(null);
    try {
      for (const paragraph of unaligned) {
        const params = alignJob(project, paragraph, directory);
        if (!params) continue;
        const job = await submitProjectJob("voice.align", params);
        update((p) => markAlignJob(p, paragraph.id, job.id));
      }
    } catch (e) {
      setError(message(e));
    }
  };

  const cancelAll = async () => {
    const ids = paragraphs.flatMap((p) => [
      p.audio?.job_id,
      p.audio?.align_job_id,
      ...(p.audio?.segments.map((s) => s.job_id) ?? []),
    ]);
    for (const id of ids) if (id) await requireClient().cancelJob(id).catch(() => undefined);
  };

  return (
    <div className="step">
      <VoiceSettingsCard
        project={project}
        settings={settings}
        catalog={catalog}
        catalogError={catalogError}
        onChange={setSettings}
        onReload={() => setReload((n) => n + 1)}
      />
      <RoleVoicesCard project={project} paragraphs={paragraphs} catalog={catalog} />
      <PronunciationCard project={project} settings={settings} />
      <StressCard project={project} />

      <div className="script-head">
        <div className="grow">
          <strong>{t("voice.progress", { ready, total: paragraphs.length })}</strong>
          <div className="muted small">
            {t("voice.total", { duration: formatDuration(totalUs) })}
            {working > 0 && ` · ${t("voice.working", { count: working })}`}
          </div>
        </div>
        {(working > 0 || aligning > 0) && (
          <button className="btn" onClick={() => void cancelAll()}>
            <X size={15} />
            {t("voice.stop")}
          </button>
        )}
        <ImportVoiceButton compact />
        <button className="btn primary" disabled={!missing.length || !voice} onClick={() => void voiceAll()}>
          <Mic size={15} />
          {ready || working ? t("voice.voiceMissing", { count: missing.length }) : t("voice.voiceAll")}
        </button>
      </div>
      {timings && timings.total > 0 && (
        <div className="script-head">
          <div className="grow">
            <strong>{t("voice.timings.title", { done: timings.done, total: timings.total })}</strong>
            <div className="muted small">
              {t("voice.timings.hint")}
              {aligning > 0 && ` · ${t("voice.working", { count: aligning })}`}
            </div>
          </div>
          <button className="btn" disabled={!unaligned.length} onClick={() => void alignAll()}>
            <AudioLines size={15} />
            {t("voice.timings.run", { count: unaligned.length })}
          </button>
        </div>
      )}
      {gap && needsExtension(gap) && (
        <div className="row note warn">
          <span className="grow">
            {t("extend.warning", {
              voiced: formatDuration(gap.voicedS * 1_000_000),
              target: formatDuration(gap.targetS * 1_000_000),
            })}
          </span>
          <button className="btn small primary" onClick={() => setExtending(true)}>
            {t("extend.open")}
          </button>
        </div>
      )}
      {extending && <ExtendDialog onClose={() => setExtending(false)} onVoice={voiceNew} />}
      {error && <JobLine error={error} />}

      {script.chapters.map((chapter, index) => (
        <section className="chapter" key={chapter.id}>
          <div className="chapter-head">
            <span className="step-num">{index + 1}</span>
            <strong className="grow">{chapter.title}</strong>
          </div>
          {chapter.paragraphs
            .filter((p) => p.text.trim())
            .map((paragraph) => (
              <ParagraphVoice
                key={paragraph.id}
                paragraph={paragraph}
                status={statusOf(paragraph)}
                respoken={onlyRespoken(project, paragraph, ctx)}
                settings={settings}
                directory={directory}
                canVoice={!!voice}
                onVoice={voiceOne}
                onVoiceSegment={voiceOneSegment}
              />
            ))}
        </section>
      ))}
    </div>
  );
}

/** Fragments to re-voice when the paragraph's text and voices are unchanged but readings are not. */
/** No fragments: one array for all paragraphs, so their memoized cards keep their props. */
const NO_SEGMENTS: VoiceSegment[] = [];

function onlyRespoken(project: Project, paragraph: Paragraph, ctx: VoiceContext): VoiceSegment[] {
  const audio = paragraph.audio;
  if (!audio || audio.source_text !== paragraph.text || audio.voice_key !== paragraphVoiceKey(project, paragraph)) return NO_SEGMENTS;
  if (audio.segments.some((s) => !s.asset_id)) return NO_SEGMENTS;
  const found = respokenSegments(paragraph, ctx);
  return found.length ? found : NO_SEGMENTS;
}

function VoiceSettingsCard({
  project,
  settings,
  catalog,
  catalogError,
  onChange,
  onReload,
}: {
  project: Project;
  settings: VoiceSettings;
  catalog: VoiceCatalog | null;
  catalogError: string | null;
  onChange: (change: Partial<VoiceSettings>) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const playing = usePlayer((s) => s.playing);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const download = useJob(downloadId);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const voices = (catalog?.voices ?? []).filter((v) => v.provider === settings.provider);
  const voice = voices.find((v) => v.id === settings.voice);
  const providerError = catalog?.errors[settings.provider];
  // The free limit of the chosen voice against the whole script (Gemini TTS: a few requests a day).
  const limit = voiceLimit(settings.provider);
  const chars = scriptChars(project);
  const fit = checkLimit(limit, chars);
  const limitLabel = (l: VoiceLimit) =>
    l.kind === "unlimited" ? t("voice.limit.unlimited") : t("voice.limit.daily", { chars: l.chars.toLocaleString() });

  useEffect(() => {
    if (download?.status === "done") {
      setDownloadId(null);
      onReload();
    }
  }, [download?.status, onReload]);

  const pickProvider = (provider: VoiceSettings["provider"]) => {
    const list = (catalog?.voices ?? []).filter((v) => v.provider === provider);
    const first = list.find((v) => v.installed) ?? list[0];
    onChange({ provider, voice: first?.id ?? "" });
  };

  const [browsing, setBrowsing] = useState(false);
  const preview = useCallback(async (voiceId?: string, provider?: VoiceSettings["provider"]) => {
    const client = requireClient();
    if (!client.ttsPreview) return;
    setPreviewError(null);
    const asked = { ...settings, ...(voiceId ? { voice: voiceId } : {}), ...(provider ? { provider } : {}) };
    try {
      // A short phrase, cached for the session: switching back to a voice plays at once.
      await play(voiceId ? `sample:${voiceId}` : "sample", [{ url: () => previewUrl(client, asked, project.language) }]);
    } catch (e) {
      setPreviewError(message(e));
      stopPlayback();
    }
  }, [project.language, settings]);

  // Switching voices plays the new voice at once; the project takes the choice when the user
  // stops switching, so saving a big project never holds the preview back.
  const [draftVoice, setDraftVoice] = useState<string | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
  }, []);
  const switchVoice = (id: string) => {
    setDraftVoice(id);
    const picked = voices.find((v) => v.id === id);
    if (picked?.installed) void preview(id);
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      setDraftVoice(null);
      onChange({ voice: id });
    }, VOICE_COMMIT_MS);
  };
  const shownVoice = draftVoice ?? settings.voice;

  const favorites = useFavoriteVoices((s) => s.favorites);
  const toggleFavorite = useFavoriteVoices((s) => s.toggle);
  const isFavorite = (v: TtsVoice) => favorites.some((f) => favoriteId(f) === favoriteId(v));
  const starOf = (v: TtsVoice) => ({ provider: v.provider, voice: v.id, name: v.name, language: v.language });
  const sortedVoices = favoritesFirst(voices, favorites);
  // Favourites of every provider in the project's language: one click switches provider and voice.
  const favoriteVoices = favoritesFirst(
    (catalog?.voices ?? []).filter((v) => v.language === project.language && isFavorite(v)),
    favorites,
  );

  const startDownload = async (v: TtsVoice) => {
    const job = await submitProjectJob("voice.download", { provider: v.provider, voice: v.id });
    setDownloadId(job.id);
  };

  return (
    <div className="card">
      <div className="form-grid">
        <label className="field">
          <span>{t("voice.provider")}</span>
          <select className="select" value={settings.provider} onChange={(e) => pickProvider(e.target.value as VoiceSettings["provider"])}>
            {/* While the list loads, keep showing the saved engine rather than an empty select. */}
            {!catalog?.providers.some((p) => p.id === settings.provider) && (
              <option value={settings.provider}>
                {settings.provider
                  ? `${t(`voice.providers.${settings.provider}`, { defaultValue: settings.provider })}${catalog ? "" : ` · ${t("common.loading")}`}`
                  : t("common.loading")}
              </option>
            )}
            {(catalog?.providers ?? [])
              // Kokoro speaks only en/es (ADR 0075): other languages use another provider.
              .filter((p) => !p.languages || p.languages.includes(project.language) || p.id === settings.provider)
              .map((p) => (
              <option key={p.id} value={p.id}>
                {t(`voice.providers.${p.id}`, { defaultValue: p.name })} · {limitLabel(voiceLimit(p.id))}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t("voice.voice", { language: t(`languages.${project.language}`) })}</span>
          <select className="select" value={voices.some((v) => v.id === shownVoice) ? shownVoice : ""} onChange={(e) => switchVoice(e.target.value)}>
            {!voice && !draftVoice && <option value="">{catalog ? t("voice.chooseVoice") : t("common.loading")}</option>}
            {sortedVoices.map((v) => (
              <option key={v.id} value={v.id}>
                {isFavorite(v) ? "★ " : ""}
                {v.name}
                {v.gender ? ` · ${t(`voice.gender.${v.gender}`)}` : ""}
                {v.cloned ? ` · ${t("voice.chatterbox.cloned")}` : ""}
                {!v.installed && v.size_mb ? ` · ${t("voice.notDownloaded", { mb: Math.round(v.size_mb) })}` : ""}
              </option>
            ))}
          </select>
        </label>
        {!catalog && settings.voice && (
          // Reserve the gender slot while loading so the fields below do not jump.
          <label className="field" aria-hidden style={{ visibility: "hidden" }}>
            <span>{t("voice.genderLabel")}</span>
            <select className="select" disabled />
          </label>
        )}
        {voice && (voice.cloned || !voice.gender || voice.gender_set_by_user) && requireClient().setVoiceGender && (
          <label className="field">
            <span>{t("voice.genderLabel")}</span>
            <select
              className="select"
              value={voice.gender ?? ""}
              onChange={(e) => {
                const gender = (e.target.value || null) as "male" | "female" | null;
                void requireClient()
                  .setVoiceGender?.(voice.provider, voice.id, gender)
                  .then(onReload);
              }}
            >
              <option value="">{t("voice.genderUnknown")}</option>
              <option value="male">{t("voice.gender.male")}</option>
              <option value="female">{t("voice.gender.female")}</option>
            </select>
          </label>
        )}
        <label className="field">
          <span>{t("voice.speed")}</span>
          <select className="select" value={settings.speed} onChange={(e) => onChange({ speed: Number(e.target.value) })}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s === 1 ? t("voice.normal") : `×${s}`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t("voice.split")}</span>
          <select className="select" value={settings.split} onChange={(e) => onChange({ split: e.target.value as VoiceSettings["split"] })}>
            <option value="paragraph">{t("voice.splits.paragraph")}</option>
            <option value="sentence">{t("voice.splits.sentence")}</option>
          </select>
        </label>
      </div>
      {favoriteVoices.length > 0 && (
        <div className="row wrap">
          <span className="small muted">{t("voice.favorites.title")}:</span>
          {favoriteVoices.map((v) => {
            const active = v.provider === settings.provider && v.id === shownVoice;
            return (
              <button
                key={favoriteId(v)}
                className={`btn small ${active ? "primary" : "ghost"}`}
                disabled={!v.installed}
                title={t(`voice.providers.${v.provider}`, { defaultValue: v.provider })}
                onClick={() => {
                  if (v.provider === settings.provider) return switchVoice(v.id);
                  void preview(v.id, v.provider);
                  onChange({ provider: v.provider, voice: v.id });
                }}
              >
                <Star size={12} fill="currentColor" /> {v.name}
              </button>
            );
          })}
        </div>
      )}
      {settings.provider === "chatterbox" && (
        <ChatterboxControls
          settings={settings}
          off={!!catalog && !voices.length && !providerError}
          onChange={onChange}
          onCloned={(id) => {
            onChange({ voice: id });
            onReload();
          }}
        />
      )}
      <div className="row">
        {voice && !voice.installed ? (
          <button className="btn" disabled={!!downloadId} onClick={() => void startDownload(voice)}>
            <Download size={15} />
            {t("voice.download", { mb: Math.round(voice.size_mb ?? 0) })}
          </button>
        ) : (
          <button className="btn" disabled={!voice} onClick={() => (playing === "sample" ? stopPlayback() : void preview())}>
            {playing === "sample" ? <Square size={15} /> : <Play size={15} />}
            {t("voice.listen")}
          </button>
        )}
        {voice && (
          <button
            className={`btn ghost icon ${isFavorite(voice) ? "accent" : ""}`}
            title={isFavorite(voice) ? t("voice.favorites.remove") : t("voice.favorites.add")}
            onClick={() => toggleFavorite(starOf(voice))}
          >
            <Star size={15} fill={isFavorite(voice) ? "currentColor" : "none"} />
          </button>
        )}
        {voices.length > 1 && (
          <button className="btn ghost" onClick={() => setBrowsing((b) => !b)}>
            {browsing ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            {t("voice.browse", { count: voices.length })}
          </button>
        )}
        <span className="faint small grow">
          {t(`voice.providerHints.${settings.provider}`)} {t("voice.limit.label")}: {limitLabel(limit)}.
        </span>
        {voice?.license_url && (
          <a className="small accent" href={voice.license_url} target="_blank" rel="noreferrer">
            {t("voice.license")}
          </a>
        )}
      </div>
      {limit.kind === "daily" && chars > 0 && (
        <p className={`note small ${fit.fits ? "" : "warn"}`}>
          {fit.fits
            ? t("voice.limit.fits", { chars: chars.toLocaleString(), limit: limit.chars.toLocaleString() })
            : t("voice.limit.exceeds", { chars: chars.toLocaleString(), limit: limit.chars.toLocaleString(), days: fit.days })}
        </p>
      )}
      {browsing && (
        <div className="voice-browser">
          {sortedVoices.map((v) => {
            const id = `sample:${v.id}`;
            return (
              <div key={v.id} className={`voice-browser-row ${v.id === shownVoice ? "active" : ""}`}>
                <button
                  className="btn ghost icon small"
                  disabled={!v.installed}
                  title={v.installed ? t("voice.listen") : t("voice.notDownloaded", { mb: Math.round(v.size_mb ?? 0) })}
                  onClick={() => (playing === id ? stopPlayback() : void preview(v.id))}
                >
                  {playing === id ? <Square size={13} /> : <Play size={13} />}
                </button>
                <button
                  className={`btn ghost icon small ${isFavorite(v) ? "accent" : ""}`}
                  title={isFavorite(v) ? t("voice.favorites.remove") : t("voice.favorites.add")}
                  onClick={() => toggleFavorite(starOf(v))}
                >
                  <Star size={13} fill={isFavorite(v) ? "currentColor" : "none"} />
                </button>
                <span className="grow">
                  {v.name}
                  <span className="faint small">
                    {v.gender ? ` · ${t(`voice.gender.${v.gender}`)}` : ""} · {v.locale}
                    {v.quality ? ` · ${v.quality}` : ""}
                    {!v.installed && v.size_mb ? ` · ${t("voice.notDownloaded", { mb: Math.round(v.size_mb) })}` : ""}
                  </span>
                </span>
                {v.id === shownVoice ? (
                  <span className="small accent">{t("voice.chosen")}</span>
                ) : (
                  <button className="btn small" onClick={() => switchVoice(v.id)}>
                    {t("voice.choose")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {download && <JobLine job={download} error={download.error} />}
      {(previewError || providerError || catalogError) && (
        <JobLine error={previewError ?? providerError ?? catalogError} />
      )}
    </div>
  );
}

/** Voices of the roles marked in the script with [[voice:role]] (ADR 0039). */
function RoleVoicesCard({
  project,
  paragraphs,
  catalog,
}: {
  project: Project;
  paragraphs: Paragraph[];
  catalog: VoiceCatalog | null;
}) {
  const { t } = useTranslation();
  const update = useProject((s) => s.update);
  const playing = usePlayer((s) => s.playing);
  const [error, setError] = useState<string | null>(null);
  const roles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of paragraphs) for (const role of rolesIn(p.text)) counts.set(role, (counts.get(role) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => (a === QUOTE ? -1 : b === QUOTE ? 1 : a.localeCompare(b)));
  }, [paragraphs]);

  if (!roles.length) return <p className="faint small">{t("voice.roles.hint")}</p>;

  const providers = catalog?.providers ?? [];
  const preview = async (role: string) => {
    const client = requireClient();
    if (!client.ttsPreview) return;
    setError(null);
    try {
      const settings = speakerSettings(project, { role });
      await play(`role:${role}`, [{ url: () => previewUrl(client, settings, project.language) }]);
    } catch (e) {
      setError(message(e));
      stopPlayback();
    }
  };

  return (
    <div className="card">
      <strong>{t("voice.roles.title")}</strong>
      {roles.map(([role, count]) => {
        const own = roleVoiceOf(project, role);
        const id = `role:${role}`;
        const settings = speakerSettings(project, { role });
        const entry = catalog?.voices.find((v) => v.provider === settings.provider && v.id === settings.voice);
        return (
          <div className="row" key={role}>
            <span className="grow">
              {role === QUOTE ? t("voice.roles.quote") : role}
              <span className="faint small"> · {t("voice.roles.paragraphs", { count })}</span>
            </span>
            <select
              className="select"
              value={own ? `${own.provider}|${own.voice}` : ""}
              onChange={(e) => {
                const [provider, ...rest] = e.target.value.split("|");
                const voice = rest.join("|");
                update((p) => withRoleVoice(p, role, voice ? { provider: provider as VoiceSettings["provider"], voice } : null));
              }}
            >
              <option value="">{t("voice.roles.sameAsNarrator")}</option>
              {providers.map((p) => {
                const voices = (catalog?.voices ?? []).filter((v) => v.provider === p.id);
                if (!voices.length) return null;
                return (
                  <optgroup key={p.id} label={t(`voice.providers.${p.id}`, { defaultValue: p.name })}>
                    {voices.map((v) => (
                      <option key={v.id} value={`${v.provider}|${v.id}`}>
                        {v.name}
                        {v.gender ? ` · ${t(`voice.gender.${v.gender}`)}` : ""}
                        {v.cloned ? ` · ${t("voice.chatterbox.cloned")}` : ""}
                        {!v.installed && v.size_mb ? ` · ${t("voice.notDownloaded", { mb: Math.round(v.size_mb) })}` : ""}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
            <button
              className="btn ghost icon small"
              disabled={!entry?.installed}
              title={t("voice.listen")}
              onClick={() => (playing === id ? stopPlayback() : void preview(role))}
            >
              {playing === id ? <Square size={13} /> : <Play size={13} />}
            </button>
          </div>
        );
      })}
      <span className="faint small">{t("voice.roles.emotionHint")}</span>
      {error && <JobLine error={error} />}
    </div>
  );
}

/** Chatterbox: expressiveness sliders and cloning a voice from the user's sample (ADR 0038). */
function ChatterboxControls({
  settings,
  off,
  onChange,
  onCloned,
}: {
  settings: VoiceSettings;
  off: boolean;
  onChange: (change: Partial<VoiceSettings>) => void;
  onCloned: (voiceId: string) => void;
}) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const [cloning, setCloning] = useState(false);
  if (off) return <p className="note">{t("voice.chatterbox.off")}</p>;
  const canClone = isTauri() && !!client?.ttsCloneVoice;
  return (
    <>
      <div className="form-grid">
        <StyleSlider
          label={t("voice.chatterbox.exaggeration")}
          hint={t("voice.chatterbox.exaggerationHint")}
          min={0.25}
          max={2}
          value={settings.exaggeration ?? DEFAULT_EXAGGERATION}
          onCommit={(exaggeration) => onChange({ exaggeration })}
        />
        <StyleSlider
          label={t("voice.chatterbox.cfgWeight")}
          hint={t("voice.chatterbox.cfgWeightHint")}
          min={0.2}
          max={1}
          value={settings.cfg_weight ?? DEFAULT_CFG_WEIGHT}
          onCommit={(cfg_weight) => onChange({ cfg_weight })}
        />
      </div>
      {canClone &&
        (cloning ? (
          <CloneVoiceForm
            onDone={(id) => {
              setCloning(false);
              onCloned(id);
            }}
            onCancel={() => setCloning(false)}
          />
        ) : (
          <div className="row">
            <button className="btn" onClick={() => setCloning(true)}>
              <UserPlus size={15} />
              {t("voice.chatterbox.clone")}
            </button>
          </div>
        ))}
    </>
  );
}

/** A slider that saves its value to the project when released, not on every step. */
function StyleSlider({
  label,
  hint,
  min,
  max,
  value,
  onCommit,
}: {
  label: string;
  hint: string;
  min: number;
  max: number;
  value: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && onCommit(draft);
  return (
    <label className="field" title={hint}>
      <span>
        {label}: {draft.toFixed(2)}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={0.05}
        value={draft}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="faint small">{hint}</span>
    </label>
  );
}

function CloneVoiceForm({ onDone, onCancel }: { onDone: (voiceId: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async () => {
    const [file] = await pickMediaFiles(t("voice.chatterbox.pickTitle"), t("voice.chatterbox.audioFiles"), ["wav", "mp3"]);
    if (!file || !("path" in file)) return;
    setPath(file.path);
    if (!name) setName(file.name.replace(/\.[^.]+$/, ""));
  };

  const upload = async () => {
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const voice = await requireClient().ttsCloneVoice!(path, name.trim());
      onDone(voice.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <strong>{t("voice.chatterbox.cloneTitle")}</strong>
      <p className="muted small">{t("voice.chatterbox.cloneHint")}</p>
      <div className="row">
        <button className="btn" onClick={() => void pick()}>
          <FileAudio size={15} />
          {t("voice.chatterbox.pick")}
        </button>
        {path && <span className="faint small grow">{path}</span>}
      </div>
      <label className="field">
        <span>{t("voice.chatterbox.name")}</span>
        <input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
        <span>{t("voice.chatterbox.rights")}</span>
      </label>
      <div className="row">
        <button className="btn primary" disabled={!path || !rights || busy} onClick={() => void upload()}>
          <UserPlus size={15} />
          {busy ? t("voice.chatterbox.uploading") : t("voice.chatterbox.upload")}
        </button>
        <button className="btn ghost" onClick={onCancel}>
          {t("voice.chatterbox.cancel")}
        </button>
      </div>
      {error && <JobLine error={error} />}
    </div>
  );
}

const ParagraphVoice = memo(function ParagraphVoice({
  paragraph,
  status,
  respoken,
  settings,
  directory,
  canVoice,
  onVoice,
  onVoiceSegment,
}: {
  paragraph: Paragraph;
  status: VoiceStatus;
  respoken: VoiceSegment[];
  settings: VoiceSettings;
  directory: string;
  canVoice: boolean;
  onVoice: (paragraph: Paragraph) => void;
  onVoiceSegment: (paragraph: Paragraph, segment: VoiceSegment) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState<string | null>(null);
  const playing = usePlayer((s) => s.playing);
  // Only an open paragraph (its words and dictionary) follows every change of the project.
  const project = useProject((s) => (open ? s.project : null));
  const job = useJob(paragraph.audio?.job_id);
  const alignJobState = useJob(paragraph.audio?.align_job_id);
  const segments = paragraph.audio?.segments ?? [];
  const playable = segments.filter((s) => s.asset_id);

  const urlOf = (segment: VoiceSegment) => () => {
    const asset = useProject.getState().project?.assets[segment.asset_id!] as { path: string } | undefined;
    if (!asset) return Promise.reject(new Error("audio file is missing from the project"));
    return cachedUrl(`${directory}|${asset.path}`, () => requireClient().readMedia!(directory, asset.path));
  };

  const playSegments = (id: string, list: VoiceSegment[]) =>
    playing === id
      ? stopPlayback()
      : void play(
          id,
          list.map((s) => ({ url: urlOf(s), pauseAfterUs: s.pause_after_us })),
        ).catch(() => stopPlayback());

  return (
    <div className={`voice-paragraph ${status}`}>
      <div className="voice-row">
        <button className="btn ghost icon small" title={t("voice.dictionary.open")} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <span className={`voice-dot ${status}`} title={t(`voice.status.${status}`)} />
        <span className="voice-text grow">{paragraph.text}</span>
        <span className="faint small">{playable.length ? formatDuration(audioDurationUs(paragraph.audio)) : t(`voice.status.${status}`)}</span>
        <button className="btn ghost icon small" disabled={!playable.length} title={t("voice.play")} onClick={() => playSegments(paragraph.id, playable)}>
          {playing === paragraph.id ? <Square size={13} /> : <Play size={13} />}
        </button>
        <button
          className="btn ghost icon small"
          disabled={!canVoice || status === "working"}
          title={respoken.length ? t("voice.dictionary.revoice", { count: respoken.length }) : t("voice.regenerate")}
          onClick={() => (respoken.length ? respoken.forEach((s) => onVoiceSegment(paragraph, s)) : onVoice(paragraph))}
        >
          <RefreshCw size={13} />
        </button>
      </div>
      {job && <JobLine job={job} />}
      {paragraph.audio?.error && status === "error" && <JobLine error={paragraph.audio.error} />}
      {alignJobState && <JobLine job={alignJobState} />}
      {paragraph.audio?.align_error && !paragraph.audio.align_job_id && <JobLine error={paragraph.audio.align_error} />}
      {open && project && (
        <ClickableText paragraph={paragraph} project={project} selected={word} onPick={(w) => setWord(w === word ? null : w)} />
      )}
      {open && project && word && (
        <WordEditor key={word} word={word} paragraph={paragraph} project={project} settings={settings} onClose={() => setWord(null)} />
      )}
      {open && segments.length > 0 && (
        <div className="voice-segments">
          {segments.map((segment) => (
            <SegmentRow
              key={segment.id}
              segment={segment}
              playing={playing === segment.id}
              canVoice={canVoice}
              onPlay={() => playSegments(segment.id, [segment])}
              onVoice={() => onVoiceSegment(paragraph, segment)}
            />
          ))}
        </div>
      )}
    </div>
  );
});

function SegmentRow({
  segment,
  playing,
  canVoice,
  onPlay,
  onVoice,
}: {
  segment: VoiceSegment;
  playing: boolean;
  canVoice: boolean;
  onPlay: () => void;
  onVoice: () => void;
}) {
  const { t } = useTranslation();
  const job = useJob(segment.job_id);
  return (
    <div className="voice-segment">
      <div className="voice-row">
        <span className="voice-text grow small">
          {segment.words?.length
            ? segment.words.map((w, i) => (
                <span key={i} title={`${(w.start_us / 1e6).toFixed(2)}–${(w.end_us / 1e6).toFixed(2)} s`}>
                  {i ? " " : ""}
                  {w.text}
                </span>
              ))
            : segment.text}
        </span>
        {segment.words && (
          <span
            className={`faint small ${(segment.words_match ?? 1) < LOW_MATCH ? "warn" : ""}`}
            title={t("voice.timings.match", { percent: Math.round((segment.words_match ?? 0) * 100) })}
          >
            <AudioLines size={12} />
          </span>
        )}
        {segment.pause_after_us > 0 && <span className="faint small">{t("voice.pause", { ms: segment.pause_after_us / 1000 })}</span>}
        <span className="faint small">{segment.asset_id ? formatDuration(segment.duration_us) : "—"}</span>
        <button className="btn ghost icon small" disabled={!segment.asset_id} title={t("voice.play")} onClick={onPlay}>
          {playing ? <Square size={12} /> : <Play size={12} />}
        </button>
        <button className="btn ghost icon small" disabled={!canVoice || !!segment.job_id} title={t("voice.regenerateFragment")} onClick={onVoice}>
          <RefreshCw size={12} />
        </button>
      </div>
      {job && <JobLine job={job} />}
      {segment.error && !segment.job_id && <JobLine error={segment.error} />}
    </div>
  );
}
