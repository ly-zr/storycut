import { Clapperboard, Film, Music, Sparkles, Wand2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimateScenesDialog } from "../../components/AnimateScenesDialog";
import { AutoAmbience } from "../../components/AutoAmbience";
import { AutoGraphics } from "../../components/AutoGraphics";
import { AutoParallax } from "../../components/AutoParallax";
import { AutoMusic } from "../../components/AutoMusic";
import { AutoSpots } from "../../components/AutoSpots";
import { BookendsDialog } from "../../components/BookendsDialog";
import { applyAssembly, assemble, isAssembled } from "../../lib/assembly";
import { narrationLayout, scenesOf } from "../../lib/storyboard";
import { useProject } from "../../state/projectStore";

type GoTo = (step: "storyboard" | "visuals" | "edit") => void;

/**
 * Graphics, music and sound are placed on the timeline, so steps 8 and 9 need a draft
 * assembly first. This card makes it in one click (the same assembly as step 10).
 */
function AssembleFirst({ onGoTo, children }: { onGoTo: GoTo; children: ReactNode }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const assembled = isAssembled(project);
  const hasScenes = scenesOf(project).length > 0;
  const layout = useMemo(() => (assembled || !hasScenes ? null : narrationLayout(project)), [assembled, hasScenes, project]);
  const assembly = useMemo(() => (layout ? assemble(project, layout) : null), [layout, project]);

  if (assembled) return <>{children}</>;
  if (!hasScenes || !assembly) {
    return (
      <div className="step">
        <p className="note warn">{t("assembly.needStoryboard")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("storyboard")}>
            {t("wizard.steps.storyboard")}
          </button>
          <button className="btn" onClick={() => onGoTo("visuals")}>
            {t("wizard.steps.visuals")}
          </button>
        </div>
      </div>
    );
  }
  const blocked = assembly.report.staleScenes > 0;
  return (
    <div className="step">
      <div className="card">
        <strong>{t("wizard.assembleFirst.title")}</strong>
        <p className="faint small">{t("wizard.assembleFirst.hint")}</p>
        {blocked && <p className="note warn small">{t("assembly.staleScenes", { count: assembly.report.staleScenes })}</p>}
        <div className="row">
          <button
            className="btn primary"
            disabled={blocked}
            onClick={() => edit("history.assembly", () => applyAssembly(useProject.getState().project!, assembly).timeline)}
          >
            <Wand2 size={15} />
            {t("wizard.assembleFirst.button")}
          </button>
          {blocked && (
            <button className="btn" onClick={() => onGoTo("storyboard")}>
              {t("wizard.steps.storyboard")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Step 8: graphics from the script, animated shots, opening and closing titles. */
export function MotionStep({ onGoTo, onOpenEditor }: { onGoTo: GoTo; onOpenEditor: () => void }) {
  const { t } = useTranslation();
  const [animate, setAnimate] = useState(false);
  const [bookends, setBookends] = useState(false);
  return (
    <AssembleFirst onGoTo={onGoTo}>
      <div className="step">
        <div className="card">
          <AutoGraphics />
        </div>
        <AutoParallax />
        <div className="card">
          <strong>{t("wizard.motionMore.title")}</strong>
          <p className="faint small">{t("wizard.motionMore.hint")}</p>
          <div className="row wrap">
            <button className="btn" onClick={() => setAnimate(true)}>
              <Sparkles size={15} />
              {t("animateScenes.title")}
            </button>
            <button className="btn" onClick={() => setBookends(true)}>
              <Clapperboard size={15} />
              {t("bookends.title")}
            </button>
            <button className="btn" onClick={onOpenEditor}>
              <Film size={15} />
              {t("wizard.motionMore.editor")}
            </button>
          </div>
        </div>
      </div>
      {animate && <AnimateScenesDialog onClose={() => setAnimate(false)} />}
      {bookends && <BookendsDialog onClose={() => setBookends(false)} />}
    </AssembleFirst>
  );
}

/** Step 9: music by chapters, ambience and spot sound effects. */
export function SoundStep({ onGoTo, onOpenEditor }: { onGoTo: GoTo; onOpenEditor: () => void }) {
  const { t } = useTranslation();
  return (
    <AssembleFirst onGoTo={onGoTo}>
      <div className="step">
        <div className="card">
          <AutoMusic />
        </div>
        <div className="card">
          <AutoAmbience />
          <AutoSpots />
        </div>
        <div className="row">
          <button className="btn" onClick={onOpenEditor}>
            <Music size={15} />
            {t("wizard.soundMore.editor")}
          </button>
        </div>
      </div>
    </AssembleFirst>
  );
}
