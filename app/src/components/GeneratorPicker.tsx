import { Wallet } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatUsd, isPaid, modelOf, priceOf, type Generator, type GeneratorChoice } from "../lib/generators";
import { requireClient } from "../state/engineStore";

interface Props {
  generators: Generator[];
  value: GeneratorChoice;
  onChange: (choice: GeneratorChoice) => void;
  disabled?: boolean;
  /** What the price is for: one picture, or the seconds of one clip. */
  units?: number;
}

/**
 * The generator for one job (ADR 0071): free ones (Pollinations, Cloudflare, ComfyUI) or a
 * paid one (kie.ai) with its model, approximate price and the balance on the service.
 */
export function GeneratorPicker({ generators, value, onChange, disabled, units = 1 }: Props) {
  const { t } = useTranslation();
  const [balance, setBalance] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const current = generators.find((g) => g.info.id === value.provider);
  const models = current?.info.prices ? Object.keys(current.info.prices) : [];
  const price = current ? priceOf(current.info, value.model) : null;

  const checkBalance = async () => {
    if (!current) return;
    setChecking(true);
    try {
      const health = await requireClient().testProvider(current.info.id);
      setBalance(health.message);
    } catch (e) {
      setBalance(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="column">
      <div className="row">
        <select
          className="input grow"
          value={value.provider}
          disabled={disabled}
          onChange={(e) => {
            const next = generators.find((g) => g.info.id === e.target.value);
            setBalance(null);
            if (next) onChange({ provider: next.info.id, model: modelOf(next) });
          }}
        >
          {generators.map((g) => (
            <option key={g.info.id} value={g.info.id} disabled={!g.ready}>
              {g.info.name}
              {isPaid(g.info) ? ` · ${t("generators.paid")}` : ` · ${t("generators.free")}`}
              {g.ready ? "" : ` (${t("providers.noKey")})`}
            </option>
          ))}
        </select>
        {models.length > 0 && (
          <select className="input" value={value.model} disabled={disabled} onChange={(e) => onChange({ ...value, model: e.target.value })}>
            {models.map((m) => (
              <option key={m} value={m}>
                {m} · {formatUsd(current!.info.prices![m]!)}
                {current!.info.price_unit === "second" ? t("generators.perSecond") : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      {current && isPaid(current.info) && (
        <div className="row">
          <span className="small grow">
            {price !== null && t("generators.estimate", { price: formatUsd(price * units) })}
            {balance && <span className="faint"> · {balance}</span>}
          </span>
          <button className="btn ghost small" disabled={checking} onClick={() => void checkBalance()}>
            <Wallet size={13} />
            {t("generators.balance")}
          </button>
        </div>
      )}
    </div>
  );
}
