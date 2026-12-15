import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { EngineGate } from "./components/EngineGate";
import { AnimateScenesDialog } from "./components/AnimateScenesDialog";
import { BookendsDialog } from "./components/BookendsDialog";
import { HistoryDialog } from "./components/HistoryDialog";
import { SeriesPresetDialog } from "./components/SeriesPresetDialog";
import { JobsDrawer } from "./components/JobsDrawer";
import { LanguageVersionsDialog, useTranslationFlow } from "./components/LanguageVersions";
import { OpenShortBanner, ShortsDialog, useShortsFlow } from "./components/ShortsDialog";
import { TopBar, type Screen } from "./components/TopBar";
import { UpdateBanner } from "./components/UpdateBanner";
import { SystemCheckBanner } from "./components/SystemCheck";
import { isTauri } from "./lib/platform";
import { useApplyJobResults, useBordersSource, useVoiceRate } from "./lib/jobs";
import { useAutosave } from "./lib/useAutosave";
import { EditorScreen } from "./screens/EditorScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { StartScreen } from "./screens/StartScreen";
import { WizardScreen } from "./screens/WizardScreen";
import { useAutoPlaceWhenRead, useDirectorAfterAssembly } from "./components/AutoGraphics";
import { useAutoAmbienceFlow } from "./components/AutoAmbience";
import { useAutoSpotsFlow } from "./components/AutoSpots";
import { useAutoMusicFlow } from "./components/AutoMusic";
import { useEngine } from "./state/engineStore";
import { useProject } from "./state/projectStore";

export function App() {
  const { t } = useTranslation();
  const phase = useEngine((s) => s.phase);
  const connected = useEngine((s) => s.connected);
  const hasProject = useProject((s) => s.project !== null);
  const [screen, setScreen] = useState<Screen>("home");
  const [jobsOpen, setJobsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [seriesOpen, setSeriesOpen] = useState(false);
  const [bookendsOpen, setBookendsOpen] = useState(false);
  const [animateOpen, setAnimateOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [shortsOpen, setShortsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    void useEngine.getState().connect();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(timer);
  }, [toast]);

  const onSnapshot = useCallback(() => setToast(t("save.snapshot")), [t]);
  useAutosave(onSnapshot);
  useApplyJobResults();
  useVoiceRate();
  useAutoPlaceWhenRead();
  useDirectorAfterAssembly();
  useAutoMusicFlow();
  useAutoAmbienceFlow();
  useAutoSpotsFlow();
  useBordersSource();
  useTranslationFlow();
  useShortsFlow();

  if (phase !== "ready") return <EngineGate />;

  const current = !hasProject && (screen === "wizard" || screen === "editor") ? "home" : screen;

  return (
    <div className="app">
      <TopBar
        screen={current}
        onNavigate={setScreen}
        onToggleJobs={() => setJobsOpen((o) => !o)}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenSeries={() => setSeriesOpen(true)}
        onOpenBookends={() => setBookendsOpen(true)}
        onOpenAnimate={() => setAnimateOpen(true)}
        onOpenVersions={() => setVersionsOpen(true)}
        onOpenShorts={() => setShortsOpen(true)}
      />
      <OpenShortBanner />
      {connected === false && <div className="banner">{t("engine.disconnected")}</div>}
      {isTauri() && <UpdateBanner />}
      <SystemCheckBanner onOpenSettings={() => setScreen("settings")} />
      <main className="main">
        {current === "home" && <StartScreen onOpened={() => setScreen("wizard")} />}
        {current === "wizard" && <WizardScreen onOpenSettings={() => setScreen("settings")} onOpenEditor={() => setScreen("editor")} />}
        {current === "editor" && <EditorScreen />}
        {current === "settings" && <SettingsScreen />}
        {jobsOpen && <JobsDrawer onClose={() => setJobsOpen(false)} />}
      </main>
      {historyOpen && <HistoryDialog onClose={() => setHistoryOpen(false)} />}
      {seriesOpen && <SeriesPresetDialog onClose={() => setSeriesOpen(false)} />}
      {bookendsOpen && <BookendsDialog onClose={() => setBookendsOpen(false)} />}
      {animateOpen && <AnimateScenesDialog onClose={() => setAnimateOpen(false)} />}
      {versionsOpen && <LanguageVersionsDialog onClose={() => setVersionsOpen(false)} />}
      {shortsOpen && <ShortsDialog onClose={() => setShortsOpen(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
