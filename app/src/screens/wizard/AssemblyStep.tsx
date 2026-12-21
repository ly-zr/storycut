import { Film, Wand2 } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ExportPanel } from "../../components/ExportPanel";
import { YouTubePanel } from "../../components/YouTubePanel";
import { LicensesDialog } from "../../components/LicensesDialog";
import { PreviewPlayer } from "../../components/PreviewPlayer";
import { applyAssembly, assemble, assemblyDiffers, isAssembled } from "../../lib/assembly";
import { narrationLayout, scenesOf } from "../../lib/storyboard";
import { formatDuration } from "../../lib/time";
import { snapshotBefore, useProject } from "../../state/projectStore";

export function AssemblyStep({
  onGoTo,
  onOpenEditor,
}: {
  onGoTo: (step: "voice" | "storyboard" | "visuals" | "motion" | "sound") => void;
  onOpenEditor: () => void;
}) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);

  const layout = useMemo(() => narrationLayout(project), [project.script, project.voices, project.brief]);
  // Only what the assembly reads: typing a YouTube title on this step does not assemble again.
  const assembly = useMemo(
    () => assemble(project, layout),
    [layout, project.timeline, project.scenes, project.assets, project.script, project.voices, project.brief, project.settings, project.style_bible, project.pronunciation, project.language, project.title],
  );
  const { report } = assembly;
  const assembled = isAssembled(project);
  const differs = useMemo(() => assembled && assemblyDiffers(project, assembly), [assembled, project.timeline, assembly]);

  if (!scenesOf(project).length) {
    return (
      <div className="step">
        <p className="note warn">{t("assembly.needStoryboard")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("storyboard")}>
            {t("wizard.steps.storyboard")}
          </button>
        </div>
      </div>
    );
  }

  const blocked = report.staleScenes > 0;
  // The whole assembly is one step of the editor's undo history; a reassembly is also a
  // version snapshot, since it replaces manual edits of the timeline.
  const run = async () => {
    if (assembled) await snapshotBefore("assembly");
    edit("history.assembly", () => applyAssembly(useProject.getState().project!, assembly).timeline);
  };

  return (
    <div className="step">
      <div className="card">
        <div className="script-head">
          <div className="grow">
            <strong>
              {t("assembly.summary", {
                scenes: report.scenes,
                clips: report.clips,
                duration: formatDuration(report.duration_us),
              })}
            </strong>
            <div className="muted small">{t("assembly.details", { transitions: report.transitions })}</div>
          </div>
          {assembled && (
            <button className="btn" onClick={onOpenEditor}>
              <Film size={15} />
              {t("assembly.openEditor")}
            </button>
          )}
          <button className={`btn ${assembled && !differs ? "" : "primary"}`} disabled={blocked} onClick={() => void run()}>
            <Wand2 size={15} />
            {assembled ? t("assembly.reassemble") : t("assembly.assemble")}
          </button>
        </div>
        <p className="faint small">{t("assembly.hint")}</p>
        {blocked && (
          <div className="row note warn">
            <span className="grow">{t("assembly.staleScenes", { count: report.staleScenes })}</span>
            <button className="btn small" onClick={() => onGoTo("storyboard")}>
              {t("wizard.steps.storyboard")}
            </button>
          </div>
        )}
        {report.missingVisuals > 0 && (
          <div className="row note warn">
            <span className="grow">{t("assembly.missingVisuals", { count: report.missingVisuals })}</span>
            <button className="btn small" onClick={() => onGoTo("visuals")}>
              {t("wizard.steps.visuals")}
            </button>
          </div>
        )}
        {report.unvoiced > 0 && (
          <div className="row note warn">
            <span className="grow">{t("assembly.unvoiced", { count: report.unvoiced })}</span>
            <button className="btn small" onClick={() => onGoTo("voice")}>
              {t("wizard.steps.voice")}
            </button>
          </div>
        )}
        {differs && !blocked && <p className="note">{t("assembly.outdated")}</p>}
      </div>
      {assembled && (
        <>
          <div className="card">
            <PreviewPlayer inline />
          </div>
          <div className="card">
            <strong>{t("wizard.assemblyExtras.title")}</strong>
            <p className="faint small">{t("wizard.assemblyExtras.hint")}</p>
            <div className="row">
              <button className="btn" onClick={() => onGoTo("motion")}>
                {t("wizard.steps.motion")}
              </button>
              <button className="btn" onClick={() => onGoTo("sound")}>
                {t("wizard.steps.sound")}
              </button>
            </div>
          </div>
          <div className="card">
            <strong>{t("export.title")}</strong>
            <ExportPanel />
          </div>
          <div className="card">
            <strong>{t("youtube.heading")}</strong>
            <YouTubePanel />
          </div>
          <LicensesDialog canReplace={false} />
        </>
      )}
    </div>
  );
}
