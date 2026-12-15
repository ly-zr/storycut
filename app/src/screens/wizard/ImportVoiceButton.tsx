// Import a ready voice-over (ADR 0074): the user's recording is recognized, matched to the
// script (or becomes it) and cut into the paragraphs' audio.
import { FileAudio, Loader2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { submitProjectJob, useJob, waitForJob } from "../../lib/jobs";
import { pickMediaFiles } from "../../lib/platform";
import { voiceImportParams } from "../../lib/voiceImport";
import { briefOf, scriptOf, withBrief } from "../../lib/wizard";
import { requireClient, useEngine } from "../../state/engineStore";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { jobMessage } from "../../lib/jobText";

const AUDIO_EXTENSIONS = ["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "webm"];

export function ImportVoiceButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const update = useProject((s) => s.update);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const brief = briefOf(project);
  const jobId = brief.jobs?.voice_import ?? null;
  const job = useJob(jobId);
  const voiced = scriptOf(project).chapters.some((c) => c.paragraphs.some((p) => p.audio?.segments.some((s) => s.asset_id)));

  if (!client?.importMedia) return null;

  const start = async () => {
    setError(null);
    const files = await pickMediaFiles(t("importVoice.pickTitle"), t("importVoice.fileTypes"), AUDIO_EXTENSIONS);
    const file = files[0];
    if (!file) return;
    if (voiced && !window.confirm(t("importVoice.replaceConfirm"))) return;
    setBusy(true);
    try {
      if (voiced) await snapshotBefore("voice");
      // The recording is copied into the project first (media.import), then recognized and cut.
      const copied = await waitForJob((await requireClient().importMedia!(directory, [file], project.id)).id);
      const item = ((copied.result?.items ?? []) as { path?: string; error?: string }[])[0];
      if (copied.status !== "done" || !item?.path) throw new Error(item?.error ?? copied.error ?? copied.status);
      const current = useProject.getState().project!;
      const params = voiceImportParams(current, directory, item.path, t("importScript.chapter", { n: "{n}" }));
      const started = await submitProjectJob("voice.import", params);
      update((p) =>
        withBrief(p, (b) => {
          const errors = { ...b.errors };
          delete errors.voice_import;
          return { ...b, jobs: { ...b.jobs, voice_import: started.id }, errors };
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const failed = brief.errors?.voice_import ?? error;
  return (
    <>
      {jobId ? (
        <span className="row small">
          <Loader2 size={14} className="spin" />
          {t("importVoice.working")} {job?.progress !== undefined && `${Math.round(job.progress * 100)}%`} {job?.message && jobMessage(job.message, t)}
          <button className="btn ghost icon small" title={t("voice.stop")} onClick={() => void requireClient().cancelJob(jobId).catch(() => undefined)}>
            <X size={13} />
          </button>
        </span>
      ) : (
        <button className={compact ? "btn" : "btn primary"} disabled={busy} onClick={() => void start()} title={t("importVoice.hint")}>
          {busy ? <Loader2 size={15} className="spin" /> : <FileAudio size={15} />}
          {t("importVoice.button")}
        </button>
      )}
      {failed && <JobLine error={failed} />}
    </>
  );
}
