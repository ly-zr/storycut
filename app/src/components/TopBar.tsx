import {
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  History,
  Languages,
  Library,
  ListChecks,
  Settings,
  Smartphone,
  Sparkles,
  Videotape,
  Wand2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { isShortOpen, shortsOf } from "../lib/shortCuts";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

export type Screen = "home" | "wizard" | "editor" | "settings";

interface Props {
  screen: Screen;
  onNavigate: (screen: Screen) => void;
  onToggleJobs: () => void;
  onOpenHistory: () => void;
  onOpenSeries: () => void;
  onOpenBookends: () => void;
  onOpenAnimate: () => void;
  onOpenVersions: () => void;
  onOpenShorts: () => void;
}

export function TopBar({ screen, onNavigate, onToggleJobs, onOpenHistory, onOpenSeries, onOpenBookends, onOpenAnimate, onOpenVersions, onOpenShorts }: Props) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const saveState = useProject((s) => s.saveState);
  const saveError = useProject((s) => s.saveError);
  const canExport = useEngine((s) => s.client?.exportProject !== undefined);
  const canSaveSeries = useEngine((s) => s.client?.saveSeriesPreset !== undefined);
  const canAnimate = useEngine((s) => !!s.client?.capabilities.animate);
  const activeJobs = useEngine(
    (s) => Object.values(s.jobs).filter((j) => j.status === "queued" || j.status === "running").length,
  );

  const exportProject = async () => {
    const { directory, save } = useProject.getState();
    if (!directory) return;
    await save();
    await requireClient().exportProject?.(directory);
  };

  const tab = (id: Screen, label: string, icon: React.ReactNode, disabled = false) => (
    <button
      className={`tab ${screen === id ? "active" : ""}`}
      onClick={() => onNavigate(id)}
      disabled={disabled}
    >
      {icon}
      {label}
    </button>
  );

  const saveLabel =
    saveState === "error"
      ? t("save.error", { error: saveError ?? "" })
      : t(`save.${saveState === "dirty" ? "unsaved" : saveState}`);

  return (
    <header className="topbar">
      <div className="logo">
        <div className="logo-mark">
          <Clapperboard size={13} />
        </div>
        StoryCut
      </div>
      <nav className="tabs">
        {tab("home", t("nav.home"), <FolderOpen size={14} />)}
        {tab("wizard", t("nav.wizard"), <Sparkles size={14} />, !project)}
        {tab("editor", t("nav.editor"), <Film size={14} />, !project)}
        {tab("settings", t("nav.settings"), <Settings size={14} />)}
      </nav>
      <div className="project-title">
        {project && (
          <>
            <strong>{project.title}</strong>
            <span className={`save-state ${saveState}`} title={saveError ?? undefined}>
              {saveLabel}
            </span>
          </>
        )}
      </div>
      {project && (
        <button
          className="btn ghost"
          title={isShortOpen(project) ? t("shortCuts.languageBlocked") : t("langVersions.title")}
          disabled={isShortOpen(project)}
          onClick={onOpenVersions}
        >
          <Languages size={16} />
          {project.language.toUpperCase()}
          {Object.keys(project.variants ?? {}).length > 0 && <span className="badge">{Object.keys(project.variants).length + 1}</span>}
        </button>
      )}
      {project && (
        <button className={`btn ghost${isShortOpen(project) ? " active" : ""}`} title={t("shortCuts.title")} onClick={onOpenShorts}>
          <Smartphone size={16} />
          {t("shortCuts.button")}
          {shortsOf(project).items.length > 0 && <span className="badge">{shortsOf(project).items.length}</span>}
        </button>
      )}
      {project && canExport && (
        <button className="btn ghost icon" title={t("web.export")} onClick={() => void exportProject()}>
          <Download size={16} />
        </button>
      )}
      {project && !isShortOpen(project) && (
        <button className="btn ghost icon" title={t("bookends.title")} onClick={onOpenBookends}>
          <Videotape size={16} />
        </button>
      )}
      {project && canAnimate && (
        <button className="btn ghost icon" title={t("animateScenes.title")} onClick={onOpenAnimate}>
          <Wand2 size={16} />
        </button>
      )}
      {project && canSaveSeries && (
        <button className="btn ghost icon" title={t("series.saveTitle")} onClick={onOpenSeries}>
          <Library size={16} />
        </button>
      )}
      {project && (
        <button className="btn ghost icon" title={t("nav.history")} onClick={onOpenHistory}>
          <History size={16} />
        </button>
      )}
      <button className="btn ghost" onClick={onToggleJobs} title={t("jobs.title")}>
        <ListChecks size={16} />
        {t("nav.jobs")}
        {activeJobs > 0 && <span className="badge">{activeJobs}</span>}
      </button>
    </header>
  );
}
