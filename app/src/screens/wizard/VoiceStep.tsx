import { AudioLines, ChevronDown, ChevronRight, Download, Mic, Play, RefreshCw, Square, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Paragraph, Project, TtsVoice, VoiceCatalog, VoiceSegment, VoiceSettings } from "../../engine/types";
import { cachedUrl, play, stopPlayback, usePlayer } from "../../lib/audioPlayer";
import { submitProjectJob, useJob } from "../../lib/jobs";
import { formatDuration } from "../../lib/time";
import {
  alignJob,
  audioDurationUs,
  markAlignJob,
  markVoiceJob,
  needsTimings,
  paragraphJob,
  SAMPLE_TEXT,
  segmentJob,
  timingProgress,
  voiceKey,
  voiceSettingsOf,
  voiceStatus,
  withVoiceSettings,
  type VoiceStatus,
} from "../../lib/voice";
import { scriptOf } from "../../lib/wizard";
import { requireClient, useEngine } from "../../state/engineStore";
import { useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";

const SPEEDS = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.3];
/** Below this share of exactly heard words the voice may have misread the text. */
const LOW_MATCH = 0.6;
const NEEDS_VOICE: VoiceStatus[] = ["none", "stale", "error"];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function VoiceStep({ onGoTo }: { onGoTo: (step: "script") => void }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const update = useProject((s) => s.update);
  const settings = voiceSettingsOf(project);
  const key = voiceKey(settings);
  const [catalog, setCatalog] = useState<VoiceCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!client?.capabilities.voice || !client.ttsVoices) return;
    let alive = true;
    setCatalogError(null);
    client.ttsVoices(project.language).then(
      (c) => alive && setCatalog(c),
      (e: unknown) => alive && setCatalogError(message(e)),
    );
    return () => {
      alive = false;
    };
  }, [client, project.language, reload]);

  const script = scriptOf(project);
  const paragraphs = script.chapters.flatMap((c) => c.paragraphs).filter((p) => p.text.trim());
  const voice = catalog?.voices.find((v) => v.provider === settings.provider && v.id === settings.voice);

  const ctx = useMemo(
    () => ({
      directory,
      language: project.language,
      settings,
      pronunciation: project.pronunciation[project.language],
      licenseUrl: voice?.license_url ?? null,
    }),
    // `settings` is derived from project.voices on every render; `key` stands for it.
    [directory, project.language, project.pronunciation, key, voice?.license_url],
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

  if (!client?.capabilities.voice) return <p className="note">{t("voice.webLater")}</p>;
  if (!paragraphs.length) {
    return (
      <div className="step">
        <p className="note warn">{t("voice.needScript")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("script")}>
            {t("wizard.steps.script")}
          </button>
        </div>
      </div>
    );
  }

  const setSettings = (change: Partial<VoiceSettings>) =>
    update((p) => withVoiceSettings(p, { ...voiceSettingsOf(p), ...change }));

  const voiceParagraph = async (paragraph: Paragraph) => {
    const request = paragraphJob(paragraph, ctx);
    if (!request) return;
    const job = await submitProjectJob("voice.synthesize", request.params);
    update((p) => markVoiceJob(p, paragraph.id, job.id));
  };

  const voiceSegment = async (paragraph: Paragraph, segment: VoiceSegment) => {
    setError(null);
    try {
      const job = await submitProjectJob("voice.synthesize", segmentJob(paragraph, segment, ctx).params);
      update((p) => markVoiceJob(p, paragraph.id, job.id, segment.id));
    } catch (e) {
      setError(message(e));
    }
  };

  const statuses = paragraphs.map((p) => voiceStatus(p, key));
  const missing = paragraphs.filter((_, i) => NEEDS_VOICE.includes(statuses[i]!));
  const working = statuses.filter((s) => s === "working").length;
  const ready = statuses.filter((s) => s === "ready").length;
  const totalUs = paragraphs.reduce((sum, p) => sum + audioDurationUs(p.audio), 0);

  const voiceAll = async () => {
    setError(null);
    try {
      for (const paragraph of missing) await voiceParagraph(paragraph);
    } catch (e) {
      setError(message(e));
    }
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
                status={voiceStatus(paragraph, key)}
                directory={directory}
                canVoice={!!voice}
                onVoice={() => void voiceParagraph(paragraph).catch((e: unknown) => setError(message(e)))}
                onVoiceSegment={(segment) => void voiceSegment(paragraph, segment)}
              />
            ))}
        </section>
      ))}
    </div>
  );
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

  const preview = useCallback(async () => {
    const client = requireClient();
    if (!client.ttsPreview) return;
    setPreviewError(null);
    const sample = SAMPLE_TEXT[project.language];
    try {
      await play("sample", [{ url: async () => URL.createObjectURL(await client.ttsPreview!(settings, sample)) }]);
    } catch (e) {
      setPreviewError(message(e));
      stopPlayback();
    }
  }, [project.language, settings]);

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
            {(catalog?.providers ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {t(`voice.providers.${p.id}`, { defaultValue: p.name })}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t("voice.voice", { language: t(`languages.${project.language}`) })}</span>
          <select className="select" value={voice ? settings.voice : ""} onChange={(e) => onChange({ voice: e.target.value })}>
            {!voice && <option value="">{catalog ? t("voice.chooseVoice") : t("common.loading")}</option>}
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.gender ? ` · ${t(`voice.gender.${v.gender}`)}` : ""}
                {!v.installed && v.size_mb ? ` · ${t("voice.notDownloaded", { mb: Math.round(v.size_mb) })}` : ""}
              </option>
            ))}
          </select>
        </label>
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
        <span className="faint small grow">{t(`voice.providerHints.${settings.provider}`)}</span>
        {voice?.license_url && (
          <a className="small accent" href={voice.license_url} target="_blank" rel="noreferrer">
            {t("voice.license")}
          </a>
        )}
      </div>
      {download && <JobLine job={download} error={download.error} />}
      {(previewError || providerError || catalogError) && (
        <JobLine error={previewError ?? providerError ?? catalogError} />
      )}
    </div>
  );
}

function ParagraphVoice({
  paragraph,
  status,
  directory,
  canVoice,
  onVoice,
  onVoiceSegment,
}: {
  paragraph: Paragraph;
  status: VoiceStatus;
  directory: string;
  canVoice: boolean;
  onVoice: () => void;
  onVoiceSegment: (segment: VoiceSegment) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const playing = usePlayer((s) => s.playing);
  const project = useProject((s) => s.project)!;
  const job = useJob(paragraph.audio?.job_id);
  const alignJobState = useJob(paragraph.audio?.align_job_id);
  const segments = paragraph.audio?.segments ?? [];
  const playable = segments.filter((s) => s.asset_id);

  const urlOf = (segment: VoiceSegment) => () => {
    const asset = project.assets[segment.asset_id!] as { path: string } | undefined;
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
        <button className="btn ghost icon small" disabled={!segments.length} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <span className={`voice-dot ${status}`} title={t(`voice.status.${status}`)} />
        <span className="voice-text grow">{paragraph.text}</span>
        <span className="faint small">{playable.length ? formatDuration(audioDurationUs(paragraph.audio)) : t(`voice.status.${status}`)}</span>
        <button className="btn ghost icon small" disabled={!playable.length} title={t("voice.play")} onClick={() => playSegments(paragraph.id, playable)}>
          {playing === paragraph.id ? <Square size={13} /> : <Play size={13} />}
        </button>
        <button className="btn ghost icon small" disabled={!canVoice || status === "working"} title={t("voice.regenerate")} onClick={onVoice}>
          <RefreshCw size={13} />
        </button>
      </div>
      {job && <JobLine job={job} />}
      {paragraph.audio?.error && status === "error" && <JobLine error={paragraph.audio.error} />}
      {alignJobState && <JobLine job={alignJobState} />}
      {paragraph.audio?.align_error && !paragraph.audio.align_job_id && <JobLine error={paragraph.audio.align_error} />}
      {open && (
        <div className="voice-segments">
          {segments.map((segment) => (
            <SegmentRow
              key={segment.id}
              segment={segment}
              playing={playing === segment.id}
              canVoice={canVoice}
              onPlay={() => playSegments(segment.id, [segment])}
              onVoice={() => onVoiceSegment(segment)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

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
