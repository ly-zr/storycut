import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Job } from "../../engine/types";
import { requireClient } from "../../state/engineStore";

/** A specific explanation for errors the user can act on, as an i18n key. */
function errorHintKey(error: string): string | null {
  if (error.includes("edge: unavailable") || error.includes("edge: bad_response")) return "voice.errors.edge";
  if (error.includes("Windows blocked a Piper module")) return "voice.errors.piperBlocked";
  if (error.includes("piper: unavailable")) return "voice.errors.piperDownload";
  if (error.includes("no media source is enabled")) return "visuals.errors.noSources";
  if (error === "nothing found") return "visuals.errors.nothing";
  if (error.includes("wikimedia: auth")) return "visuals.errors.wikimediaBlocked";
  if (/(pexels|pixabay): (quota|auth)/.test(error)) return "visuals.errors.stockLimit";
  if (error.includes("FFmpeg was not found")) return "export.errors.noFfmpeg";
  if (error.includes("is open in another program")) return "export.errors.fileOpen";
  if (error.includes("the timeline is empty")) return "export.errors.empty";
  if (error.includes("missing file:")) return "export.errors.missingFile";
  return null;
}

/** Progress of a running job, or the error of the last one, with a hint where to fix it. */
export function JobLine({
  job,
  error,
  onOpenSettings,
}: {
  job?: Job;
  error?: string | null;
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const errorHint = (e: string) => {
    const key = errorHintKey(e);
    return key ? t(key) : null;
  };
  if (job &&(job.status === "queued" || job.status === "running")) {
    return (
      <div className="job-line">
        <span className="spinner small" />
        <span className="grow">
          {job.status === "queued" ? t("jobs.status.queued") : job.message || t("jobs.status.running")}
        </span>
        <button className="btn ghost icon" title={t("jobs.cancel")} onClick={() => void requireClient().cancelJob(job.id)}>
          <X size={14} />
        </button>
      </div>
    );
  }
  if (!error || error === "cancelled") return null;
  const noProvider = error.includes("no text provider") || error.includes("no_key");
  return (
    <div className="job-line error">
      <span className="grow">{noProvider ? t("wizard.noProvider") : (errorHint(error) ?? t("wizard.failed"))}</span>
      {noProvider && onOpenSettings && (
        <button className="btn" onClick={onOpenSettings}>
          {t("wizard.openSettings")}
        </button>
      )}
      <details>
        <summary>{t("wizard.details")}</summary>
        <pre>{error}</pre>
      </details>
    </div>
  );
}
