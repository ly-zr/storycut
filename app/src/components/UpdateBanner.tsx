import { Download, Loader2, X } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { checkForUpdate, installUpdate, useUpdater } from "../lib/updater";

/** Launch check delay: the engine and the project open first. */
const CHECK_DELAY_MS = 8000;

/** "A new version is available": shown under the top bar of the desktop app (ADR 0077). */
export function UpdateBanner() {
  const { t } = useTranslation();
  const { phase, version, progress, dismissed, error } = useUpdater();

  useEffect(() => {
    const timer = setTimeout(() => void checkForUpdate(true), CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  const busy = phase === "downloading" || phase === "installing";
  if (dismissed && !busy) return null;
  if (phase !== "available" && !busy && !(phase === "error" && version)) return null;

  return (
    <div className="banner update-banner">
      <span className="grow">
        {phase === "downloading"
          ? t("update.downloading", { percent: progress === null ? "…" : `${Math.round(progress * 100)}%` })
          : phase === "installing"
            ? t("update.installing")
            : phase === "error"
              ? t("update.failed", { error })
              : t("update.available", { version })}
      </span>
      {busy ? (
        <Loader2 size={14} className="spin" />
      ) : (
        <>
          <button className="btn small primary" onClick={() => void installUpdate()}>
            <Download size={13} />
            {t("update.install")}
          </button>
          <button className="btn small ghost icon" title={t("update.later")} onClick={() => useUpdater.setState({ dismissed: true })}>
            <X size={13} />
          </button>
        </>
      )}
    </div>
  );
}

/** Settings: the installed version and a manual check. */
export function UpdateSettings({ version: current }: { version: string | null }) {
  const { t } = useTranslation();
  const { phase, version, error } = useUpdater();
  return (
    <>
      <p className="muted">{t("update.current", { version: current ?? "?" })}</p>
      <div className="row">
        <button className="btn" disabled={phase === "checking" || phase === "downloading" || phase === "installing"} onClick={() => void checkForUpdate()}>
          {phase === "checking" && <Loader2 size={14} className="spin" />}
          {t("update.check")}
        </button>
        {phase === "available" && (
          <button className="btn primary" onClick={() => void installUpdate()}>
            <Download size={14} />
            {t("update.installVersion", { version })}
          </button>
        )}
        {phase === "none" && <span className="faint small">{t("update.upToDate")}</span>}
        {phase === "error" && <span className="note warn small">{t("update.failed", { error })}</span>}
      </div>
    </>
  );
}
