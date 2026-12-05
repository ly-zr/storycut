import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Job } from "../../engine/types";
import { requireClient } from "../../state/engineStore";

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
  if (job && (job.status === "queued" || job.status === "running")) {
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
      <span className="grow">{noProvider ? t("wizard.noProvider") : t("wizard.failed")}</span>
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
