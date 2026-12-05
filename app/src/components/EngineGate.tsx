import { useTranslation } from "react-i18next";
import { useEngine } from "../state/engineStore";

export function EngineGate() {
  const { t } = useTranslation();
  const { phase, detail, connect } = useEngine();

  if (phase === "error") {
    return (
      <div className="gate">
        <div className="gate-box">
          <h2 className="error-text">{t("engine.error")}</h2>
          {detail && <pre>{detail}</pre>}
          <button className="btn primary" onClick={() => void connect()}>
            {t("engine.retry")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="gate">
      <div className="gate-box">
        <div className="spinner" />
        <h2>{t("engine.starting")}</h2>
        {detail && <p className="muted">{detail}</p>}
        <p className="faint">{t("engine.firstRunHint")}</p>
      </div>
    </div>
  );
}
