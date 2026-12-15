import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { jobMessage, jobTitle } from "../lib/jobText";
import { requireClient, useEngine } from "../state/engineStore";

export function JobsDrawer({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const jobs = useEngine((s) => s.jobs);
  const list = Object.values(jobs)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 100);

  return (
    <div className="jobs-drawer">
      <div className="panel-header">
        <span>{t("jobs.title")}</span>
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
