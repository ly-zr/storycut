import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck, X, XCircle } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { problems, runSystemCheck, useSystemCheck, type CheckItem } from "../lib/systemCheck";
import { requireClient } from "../state/engineStore";
import { openProviderCard } from "./providers/ProvidersCard";

/** Launch check delay: the engine, local servers and the project start first. */
const LAUNCH_DELAY_MS = 15000;

function Mark({ item }: { item: CheckItem }) {
  if (item.level === "ok") return <CheckCircle2 size={15} className="ok-text" />;
  if (item.level === "warn") return <AlertTriangle size={15} className="warn-text" />;
  return <XCircle size={15} className="error-text" />;
}

function itemName(item: CheckItem, t: (key: string) => string) {
  return item.nameKey ? t(`check.items.${item.name}`) : item.name;
}

/** Settings → "Check everything": one list with a mark and the reason for each line. */
export function SystemCheckCard() {
  const { t } = useTranslation();
  const { running, items, at, error } = useSystemCheck();
  const groups = [...new Set(items.map((i) => i.group))];
  const bad = problems(items).length;
  const warn = items.filter((i) => i.level === "warn").length;
  return (
    <section className="card" id="system-check">
      <div className="row">
        <h3 className="grow">{t("check.title")}</h3>
        <button className="btn primary" disabled={running} onClick={() => void runSystemCheck(requireClient())}>
          {running ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />}
          {running ? t("check.running") : t("check.run")}
        </button>
      </div>
      <p className="muted">{t("check.hint")}</p>
      {error && <p className="error-text">{error}</p>}
      {at && !running && (
        <p className={bad ? "note warn" : "note"}>
          {bad ? t("check.summaryBad", { count: bad, warn }) : t("check.summaryOk", { warn })}
        </p>
      )}
      {groups.map((group) => (
        <div key={group} className="check-group">
          <h4 className="faint small">{t(`check.groups.${group}`)}</h4>
          <ul className="check-list">
            {items
              .filter((i) => i.group === group)
              .map((item) => (
                <li key={`${item.group}:${item.id}`} className={`check-item ${item.level}`}>
                  <Mark item={item} />
                  <div className="grow">
                    <div>
                      {item.group !== "system" && !item.nameKey ? (
                        <button className="check-link" onClick={() => openProviderCard(item.group, item.id)}>
                          {itemName(item, t)}
                        </button>
                      ) : (
                        <strong>{itemName(item, t)}</strong>
                      )}{" "}
                      — {t(`check.reason.${item.reason}`, item.values ?? {})}
                    </div>
                    {item.detail && <div className="faint small mono check-detail">{item.detail}</div>}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/**
 * A quiet check once after launch; the banner appears only when something enabled is broken,
 * so a working setup sees nothing. Offline: skipped (every online provider would fail).
 */
export function SystemCheckBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation();
  const { items, at, dismissed, running } = useSystemCheck();

  useEffect(() => {
    const timer = setTimeout(() => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (useSystemCheck.getState().at === null) void runSystemCheck(requireClient());
    }, LAUNCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  const bad = problems(items);
  if (dismissed || running || !at || bad.length === 0) return null;
  const names = bad.slice(0, 3).map((i) => itemName(i, t)).join(", ");
  return (
    <div className="banner warn-banner">
      <AlertTriangle size={14} />
      <span className="grow">{t("check.banner", { count: bad.length, names: bad.length > 3 ? `${names}…` : names })}</span>
      <button className="btn small primary" onClick={onOpenSettings}>
        {t("check.details")}
      </button>
      <button className="btn small ghost icon" title={t("check.later")} onClick={() => useSystemCheck.setState({ dismissed: true })}>
        <X size={13} />
      </button>
    </div>
  );
}
