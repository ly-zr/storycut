import { Download, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SfxPackStatus } from "../engine/api";
import { submitProjectJob, useJob, waitForJob } from "../lib/jobs";
import { JobLine } from "../screens/wizard/JobLine";
import { useEngine } from "../state/engineStore";

const mb = (bytes: number) => Math.max(1, Math.round(bytes / (1024 * 1024)));

/**
 * StoryCut's own CC0 sound pack (ADR 0091): categories downloaded on demand from the
 * repository's releases; sound search asks the installed pack first, then Freesound.
 */
export function SfxPackCard() {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const [status, setStatus] = useState<SfxPackStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);

  const load = useCallback(() => {
    if (!client?.sfxPackStatus) return;
    setError(null);
    client.sfxPackStatus().then(setStatus, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [client]);
  useEffect(load, [load]);

  if (!client?.capabilities.sfxPack) return null;

  const install = async (categories: string[]) => {
    setError(null);
    try {
      const started = await submitProjectJob("sfxpack.install", { categories });
      setJobId(started.id);
      await waitForJob(started.id);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm(t("sfxPack.removeConfirm", { name: t(`sfxPack.categories.${id}`) }))) return;
    await client.removeSfxPackCategory?.(id).catch((e: unknown) => setError(String(e)));
    load();
  };

  const published = new Map((status?.manifest?.categories ?? []).map((c) => [c.id, c]));
  const running = job?.status === "queued" || job?.status === "running";
  const missing = [...published.keys()].filter((id) => !status?.installed[id] || status.installed[id]!.sha256 !== published.get(id)!.sha256);

  return (
    <section className="card">
      <div className="row">
        <h3 className="grow">{t("sfxPack.title")}</h3>
        <button className="btn ghost icon" title={t("common.refresh")} onClick={load}>
          <RefreshCw size={14} />
        </button>
      </div>
      <p className="muted small">{t("sfxPack.hint")}</p>
      {status?.error && <p className="note small">{t("sfxPack.unavailable", { error: status.error })}</p>}
      {(status?.categories ?? []).map((c) => {
        const pub = published.get(c.id);
        const own = status?.installed[c.id];
        const outdated = own && pub && own.sha256 && own.sha256 !== pub.sha256;
        return (
          <div className="row" key={c.id}>
            <span className="grow">
              {t(`sfxPack.categories.${c.id}`)}
              <span className="faint small">
                {own ? ` · ${t("sfxPack.installed", { count: own.count })}` : ""}
                {pub ? ` · ${t("sfxPack.size", { count: pub.count, mb: mb(pub.size) })}` : ""}
                {outdated ? ` · ${t("sfxPack.update")}` : ""}
              </span>
            </span>
            {pub && (!own || outdated) && (
              <button className="btn small" disabled={running} onClick={() => void install([c.id])}>
                <Download size={13} />
                {outdated ? t("sfxPack.updateButton") : t("sfxPack.download")}
              </button>
            )}
            {own && (
              <button className="btn ghost icon small" disabled={running} title={t("sfxPack.remove")} onClick={() => void remove(c.id)}>
                <Trash2 size={13} />
              </button>
            )}
          </div>
        );
      })}
      {missing.length > 1 && (
        <div className="row">
          <button className="btn primary small" disabled={running} onClick={() => void install(missing)}>
            <Download size={13} />
            {t("sfxPack.downloadAll", { count: missing.length })}
          </button>
        </div>
      )}
      {job && running && <JobLine job={job} />}
      {(error || job?.error) && <JobLine error={error ?? job?.error ?? null} />}
    </section>
  );
}
