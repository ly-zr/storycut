import { Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IpAdapterStatus } from "../engine/api";
import { submitProjectJob, useJob, waitForJob } from "../lib/jobs";
import { JobLine } from "../screens/wizard/JobLine";
import { useEngine } from "../state/engineStore";

/**
 * One-click IP-Adapter install into the user's ComfyUI (ADR 0127): the custom node and its
 * two model files, needed for "a picture like this one" (ADR 0043).
 */
export function IpAdapterCard() {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const [status, setStatus] = useState<IpAdapterStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const job = useJob(jobId);

  const load = useCallback(() => {
    if (!client?.ipAdapterStatus) return;
    setError(null);
    client.ipAdapterStatus().then(setStatus, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [client]);
  useEffect(load, [load]);

  if (!client?.capabilities.comfyAddons) return null;

  const install = async () => {
    setError(null);
    setDone(false);
    try {
      const started = await submitProjectJob("comfyui.ipadapter.install", {});
      setJobId(started.id);
      await waitForJob(started.id);
      setDone(true);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const running = job?.status === "queued" || job?.status === "running";
  const items = status ? [["ComfyUI_IPAdapter_plus", status.node] as const, ...Object.entries(status.files)] : [];

  return (
    <section className="card">
      <div className="row">
        <h3 className="grow">{t("ipAdapter.title")}</h3>
        <button className="btn ghost icon" title={t("common.refresh")} onClick={load}>
          <RefreshCw size={14} />
        </button>
      </div>
      <p className="muted small">{t("ipAdapter.hint")}</p>
      {status && !status.folder && <p className="note small">{t("ipAdapter.noFolder")}</p>}
      {status?.folder && <p className="faint small mono">{t("ipAdapter.folder", { folder: status.folder })}</p>}
      {items.map(([name, ok]) => (
        <div className="row small" key={name}>
          <span className="grow mono">{name}</span>
          <span className={ok ? "provider-key ok" : "provider-key"}>{ok ? t("ipAdapter.ready") : t("ipAdapter.missing")}</span>
        </div>
      ))}
      {status?.folder && !status.ready && (
        <div className="row">
          <button className="btn primary small" disabled={running} onClick={() => void install()}>
            <Download size={13} />
            {t("ipAdapter.install")}
          </button>
        </div>
      )}
      {done && status?.ready && <p className="small">{t("ipAdapter.done")}</p>}
      {job && running && <JobLine job={job} />}
      {(error || job?.error) && <JobLine error={error ?? job?.error ?? null} />}
    </section>
  );
}
