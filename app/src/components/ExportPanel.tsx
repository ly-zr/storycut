import { Clapperboard, Download, FolderOpen, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isAssembled } from "../lib/assembly";
import { encoderLabel, exportStage, formatSize, isAudioPreset, presetSize, presetsFor, renderOf, withRender, type AudioFormat, type ExportPreset } from "../lib/exportVideo";
import { submitProjectJob, useJob } from "../lib/jobs";
import { isTauri, revealPath } from "../lib/platform";
import { shortFileName } from "../lib/shortCuts";
import { formatDuration } from "../lib/time";
import { bakeGraphics, type BakeProgress, type GraphicsKeys } from "../motion/bake";
import { JobLine } from "../screens/wizard/JobLine";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { bakeSounds, type SoundKeys } from "../motion/sound/sound";

/** Export of the assembled video to MP4, or of its sound alone (ADR 0098): preset, progress, and the finished file. */
export function ExportPanel() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const canRender = useEngine((s) => s.client?.capabilities.render ?? false);
  const web = useEngine((s) => s.client?.kind === "browser");
  const masterCopy = useEngine((s) => s.client?.capabilities.masterCopy ?? false);
  const mp3 = useEngine((s) => s.client?.capabilities.audioMp3 ?? false);
  const state = renderOf(project);
  const job = useJob(state.job_id);
  const presets = presetsFor(masterCopy);
  const [preset, setPreset] = useState<ExportPreset>(state.preset && presets.includes(state.preset) ? state.preset : "youtube_1080p");
  const [stems, setStems] = useState(state.stems ?? false);
  const [fade, setFade] = useState(state.fade ?? false);
  const [audioFormat, setAudioFormat] = useState<AudioFormat>(mp3 && state.audioFormat === "mp3" ? "mp3" : "wav");
  const audioOnly = isAudioPreset(preset);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [baking, setBaking] = useState<BakeProgress | null>(null);
  const bakeAbort = useRef<AbortController | null>(null);

  if (!canRender) return <p className="faint small">{t("export.webLater")}</p>;

  const running = !!state.job_id;
  const start = async () => {
    const { directory, save } = useProject.getState();
    if (!directory) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await save(); // the engine renders the project as saved on disk
      // Graphics are drawn here, with the preview's code; the engine lays their frames over
      // the picture (ADR 0018). Frames already drawn are kept by the engine.
      const abort = new AbortController();
      bakeAbort.current = abort;
      let graphics: GraphicsKeys = {};
      let sounds: SoundKeys;
      try {
        // Audio-only presets draw no picture (ADR 0098).
        if (!isAudioPreset(preset)) {
          graphics = await bakeGraphics(requireClient(), directory, useProject.getState().project!, presetSize(preset, useProject.getState().project!), setBaking, abort.signal);
        }
        // Sounds of graphics are synthesized here too and written to the engine's cache (ADR 0030).
        sounds = await bakeSounds(requireClient(), directory, useProject.getState().project!, abort.signal);
      } finally {
        bakeAbort.current = null;
        setBaking(null);
      }
      // A Short gets its own file next to the long video's (ADR 0088).
      const name = shortFileName(useProject.getState().project!);
      const params = audioOnly ? { directory, preset, sounds, audio_format: audioFormat } : { directory, preset, graphics, sounds, stems, fade };
      const submitted = await submitProjectJob("render.export", { ...params, ...(name ? { name } : {}) });
      update((p) => withRender(p, (r) => ({ ...r, job_id: submitted.id, preset, stems, fade, audioFormat, error: null })));
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setSubmitError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  /** Web version: the file is in the site's storage; hand it to the browser's downloads. */
  const download = async (path: string) => {
    const { directory } = useProject.getState();
    const client = requireClient();
    if (!directory || !client.readMedia) return;
    setSubmitError(null);
    try {
      const url = URL.createObjectURL(await client.readMedia(directory, path));
      const link = document.createElement("a");
      link.href = url;
      link.download = path.split("/").pop() ?? "video.mp4";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : String(e));
    }
  };

  const stage = job ? exportStage(job.message) : null;
  const last = state.last;

  return (
    <div className="export-panel">
      <div className="row">
        <select
          className="select small"
          value={preset}
          disabled={running}
          onChange={(e) => setPreset(e.target.value as ExportPreset)}
          aria-label={t("export.preset")}
        >
          {presets.map((id) => (
            <option key={id} value={id}>
              {t(`export.presets.${id}`)}
            </option>
          ))}
        </select>
        {audioOnly ? (
          mp3 && (
            <select
              className="select small"
              value={audioFormat}
              disabled={running}
              onChange={(e) => setAudioFormat(e.target.value as AudioFormat)}
              aria-label={t("export.audioFormat")}
            >
              <option value="wav">WAV</option>
              <option value="mp3">MP3 320</option>
            </select>
          )
        ) : (
          <>
            <label className="check small" title={t("export.stemsHint")}>
              <input type="checkbox" checked={stems} disabled={running} onChange={(e) => setStems(e.target.checked)} />
              {t("export.stems")}
            </label>
            <label className="check small" title={t("export.fadeHint")}>
              <input type="checkbox" checked={fade} disabled={running} onChange={(e) => setFade(e.target.checked)} />
              {t("export.fade")}
            </label>
          </>
        )}
        <button className="btn primary" disabled={running || submitting || !isAssembled(project)} onClick={() => void start()}>
          <Clapperboard size={15} />
          {t("export.start")}
        </button>
      </div>
      {baking && (
        <div className="job-line">
          <span className="spinner small" />
          <div className="grow">
            <div className="small">
              {t("export.stages.graphics")} · {baking.total ? Math.round((baking.done / baking.total) * 100) : 0}%
            </div>
            <div className="progress">
              <div style={{ width: `${baking.total ? Math.round((baking.done / baking.total) * 100) : 0}%` }} />
            </div>
          </div>
          <button className="btn ghost icon" title={t("jobs.cancel")} onClick={() => bakeAbort.current?.abort()}>
            <X size={14} />
          </button>
        </div>
      )}
      {running && (
        <div className="job-line">
          <span className="spinner small" />
          <div className="grow">
            <div className="small">
              {job?.status === "queued" || !stage
                ? t("jobs.status.queued")
                : t(`export.stages.${stage.key}`, { part: stage.part })}{" "}
              · {Math.round((job?.progress ?? 0) * 100)}%
            </div>
            <div className="progress">
              <div style={{ width: `${Math.round((job?.progress ?? 0) * 100)}%` }} />
            </div>
          </div>
          {job && (
            <button className="btn ghost icon" title={t("jobs.cancel")} onClick={() => void requireClient().cancelJob(job.id)}>
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <JobLine error={submitError ?? (running ? null : state.error)} />
      {last && !running && (
        <div className="row note">
          <div className="grow">
            <div className="small">
              <strong>{t("export.ready")}</strong> {last.path}
            </div>
            <div className="faint small">
              {[
                t(`export.presets.${last.preset}`),
                formatDuration(last.duration_us),
                formatSize(last.size_bytes),
                encoderLabel(last.encoder),
                t("export.took", { seconds: Math.round(last.seconds) }),
              ].join(" · ")}
              {last.reused_parts > 0 && ` · ${t("export.reused", { done: last.reused_parts, total: last.parts })}`}
            </div>
            {last.subtitles_path && (
              <div className="faint small">
                {t("export.subtitles")} {last.subtitles_path}
                {web && (
                  <button className="btn link small" onClick={() => void download(last.subtitles_path!)}>
                    {t("export.download")}
                  </button>
                )}
              </div>
            )}
            {!!last.stems?.length && (
              <div className="faint small">
                {t("export.stemsReady")}{" "}
                {last.stems.map((path) => (
                  <span key={path} className="export-stem">
                    {path.split("/").pop()}
                    {web && (
                      <button className="btn link small" onClick={() => void download(path)}>
                        {t("export.download")}
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
            {last.encoder_note && (
              <div className="faint small" title={last.encoder_note}>
                {t(/driver|nvenc API/i.test(last.encoder_note) ? "export.nvencDriver" : "export.nvencOff")}
              </div>
            )}
          </div>
          {web && (
            <button className="btn small" onClick={() => void download(last.path)}>
              <Download size={14} />
              {t("export.download")}
            </button>
          )}
          {isTauri() && (
            <button className="btn small" onClick={() => void revealPath(last.absolute_path)}>
              <FolderOpen size={14} />
              {t("export.showInFolder")}
            </button>
          )}
        </div>
      )}
      {preset !== "youtube_1080p" && preset !== "draft_720p" && <p className="faint small">{t(`export.presetHints.${preset}`)}</p>}
      <p className="faint small">{t(web ? "export.hintWeb" : "export.hint")}</p>
    </div>
  );
}
