import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { fallbackDetails, jobMessage, jobTitle, workerText } from "../lib/jobText";
import { requireClient, useEngine } from "../state/engineStore";

export function JobsDrawer({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const jobs = useEngine((s) => s.jobs);
  const list = Object.values(jobs)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 100);
  const active = Object.values(jobs).filter(
    (job) => job.status === "queued" || job.status === "running",
  );
  const cancelAll = async () => {
    if (!window.confirm(t("jobs.cancelAllConfirm", { count: active.length }))) return;
    // Queued jobs first, so none of them starts while the running ones stop.
    const ordered = [...active].sort(
      (a, b) => Number(a.status === "running") - Number(b.status === "running"),
    );
    for (const job of ordered) {
      await requireClient()
        .cancelJob(job.id)
        .catch(() => undefined);
    }
  };

  return (
    <div className="jobs-drawer">
      <div className="panel-header">
        <span>{t("jobs.title")}</span>
        {active.length > 1 && (
          <button
            className="btn ghost small"
            style={{ marginLeft: "auto" }}
            onClick={() => void cancelAll()}
          >
            {t("jobs.cancelAll")}
          </button>
        )}
        <button className="btn ghost icon" onClick={onClose} title={t("common.close")}>
          <X size={14} />
        </button>
      </div>
      <div className="jobs-list">
        {list.length === 0 && <div className="panel-empty">{t("jobs.empty")}</div>}
        {list.map((job) => {
          const active = job.status === "queued" || job.status === "running";
          return (
            <div className="job" key={job.id}>
              <div className="job-top">
                <span className="job-kind" title={job.kind}>
                  {jobTitle(job, t)}
                </span>
                <span className={`job-status ${job.status}`}>{t(`jobs.status.${job.status}`)}</span>
                {active && (
                  <button
                    className="btn ghost icon"
                    title={t("jobs.cancel")}
                    onClick={() => void requireClient().cancelJob(job.id)}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {job.worker && (
                <div className="job-message faint" title={fallbackDetails(job) || undefined}>
                  {workerText(job, t)}
                </div>
              )}
              {job.status === "running" && (
                <div className="progress">
                  <div style={{ width: `${Math.round(job.progress * 100)}%` }} />
                </div>
              )}
              {job.error ? (
                <div className="job-message error">{job.error}</div>
              ) : (
                job.message && <div className="job-message">{jobMessage(job.message, t)}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
