import { useState } from "react";
import { useTranslation } from "react-i18next";

export const WIZARD_STEPS = [
  "direction",
  "narration",
  "plot",
  "script",
  "voice",
  "storyboard",
  "visuals",
  "motion",
  "sound",
  "edit",
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export function WizardScreen() {
  const { t } = useTranslation();
  const [step, setStep] = useState<WizardStep>("direction");
  const index = WIZARD_STEPS.indexOf(step);

  return (
    <div className="wizard">
      <aside className="wizard-steps">
        {WIZARD_STEPS.map((id, i) => (
          <button
            key={id}
            className={`wizard-step ${id === step ? "active" : ""}`}
            onClick={() => setStep(id)}
          >
            <span className="step-num">{i + 1}</span>
            {t(`wizard.steps.${id}`)}
          </button>
        ))}
      </aside>
      <section className="wizard-body">
        <span className="faint">
          {t("wizard.title")} · {index + 1} / {WIZARD_STEPS.length}
        </span>
        <h1>{t(`wizard.steps.${step}`)}</h1>
        <p className="muted">{t(`wizard.hints.${step}`)}</p>
        <div className="placeholder-card">{t("wizard.comingSoon")}</div>
      </section>
    </div>
  );
}
