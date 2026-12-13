import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AssemblyStep } from "./wizard/AssemblyStep";
import { DirectionStep } from "./wizard/DirectionStep";
import { MotionStep, SoundStep } from "./wizard/MotionSoundSteps";
import { NarrationStep } from "./wizard/NarrationStep";
import { PlotStep } from "./wizard/PlotStep";
import { ScriptStep } from "./wizard/ScriptStep";
import { StoryboardStep } from "./wizard/StoryboardStep";
import { VisualsStep } from "./wizard/VisualsStep";
import { VoiceStep } from "./wizard/VoiceStep";
import { useProject } from "../state/projectStore";
import { canSwitch, closeShort, isShortOpen } from "../lib/shortCuts";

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

/** The wizard builds the long video: while one of its Shorts is open, it asks to go back (ADR 0088). */
export function WizardScreen(props: { onOpenSettings: () => void; onOpenEditor: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  if (project && isShortOpen(project)) {
    return (
      <div className="wizard-blocked">
        <p>{t("shortCuts.wizardBlocked")}</p>
        <button className="btn primary" disabled={!canSwitch(project)} title={canSwitch(project) ? undefined : t("shortCuts.busy")} onClick={() => update((p) => closeShort(p))}>
          {t("shortCuts.back")}
        </button>
      </div>
    );
  }
  return <WizardSteps {...props} />;
}

function WizardSteps({ onOpenSettings, onOpenEditor }: { onOpenSettings: () => void; onOpenEditor: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<WizardStep>("direction");
  const index = WIZARD_STEPS.indexOf(step);
  const prev = WIZARD_STEPS[index - 1];
  const next = WIZARD_STEPS[index + 1];

  let body;
  switch (step) {
    case "direction":
      body = <DirectionStep onOpenSettings={onOpenSettings} />;
      break;
    case "narration":
      body = <NarrationStep />;
      break;
    case "plot":
      body = <PlotStep onOpenSettings={onOpenSettings} onGoTo={setStep} />;
      break;
    case "script":
      body = <ScriptStep onOpenSettings={onOpenSettings} onGoTo={setStep} />;
      break;
    case "voice":
      body = <VoiceStep onGoTo={setStep} />;
      break;
    case "storyboard":
      body = <StoryboardStep onOpenSettings={onOpenSettings} onGoTo={setStep} />;
      break;
    case "visuals":
      body = <VisualsStep onOpenSettings={onOpenSettings} onGoTo={setStep} />;
      break;
    case "motion":
      body = <MotionStep onGoTo={setStep} onOpenEditor={onOpenEditor} />;
      break;
    case "sound":
      body = <SoundStep onGoTo={setStep} onOpenEditor={onOpenEditor} />;
      break;
    case "edit":
      body = <AssemblyStep onGoTo={setStep} onOpenEditor={onOpenEditor} />;
      break;
    default:
      body = <div className="placeholder-card">{t("wizard.comingSoon")}</div>;
  }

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
        <div className="wizard-content">
          <span className="faint">
            {t("wizard.title")} · {index + 1} / {WIZARD_STEPS.length}
          </span>
          <h1>{t(`wizard.steps.${step}`)}</h1>
          <p className="muted">{t(`wizard.hints.${step}`)}</p>
          {body}
          <div className="wizard-nav">
            {prev && (
              <button className="btn" onClick={() => setStep(prev)}>
                <ChevronLeft size={15} />
                {t(`wizard.steps.${prev}`)}
              </button>
            )}
            <span className="grow" />
            {next && (
              <button className="btn primary" onClick={() => setStep(next)}>
                {t(`wizard.steps.${next}`)}
                <ChevronRight size={15} />
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
