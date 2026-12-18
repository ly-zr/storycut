import { Captions, Clapperboard, Copy, Gauge, Keyboard, Mic, Redo2, Replace, Scissors, ShieldCheck, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { ClipInspector } from "../components/ClipInspector";
import { ContextMenu } from "../components/ContextMenu";
import { ExportPanel } from "../components/ExportPanel";
import { YouTubePanel } from "../components/YouTubePanel";
import { GraphicsLibrary } from "../components/GraphicsLibrary";
import { HotkeysDialog } from "../components/HotkeysDialog";
import { LicensesDialog } from "../components/LicensesDialog";
import { MediaLibrary } from "../components/MediaLibrary";
import { Modal } from "../components/Modal";
import { PreviewPlayer } from "../components/PreviewPlayer";
import { ReplaceDialog } from "../components/ReplaceDialog";
import { SubtitlesDialog } from "../components/SubtitlePanel";
import { PaceList, PacePopover, paceSummary, type PaceActions } from "../components/PaceMap";
import { Timeline } from "../components/Timeline";
import { paceIssues, type PaceIssue } from "../lib/paceMap";
import { problemCount, projectLicenses } from "../lib/licenses";
import { runAction, type ActionContext } from "../lib/editorActions";
import { actionOf, comboOf, loadKeymap, type Action, type Keymap } from "../lib/hotkeys";
import { useProxies } from "../lib/proxies";
import { replaceable } from "../lib/library";
import { clampZoom } from "../lib/timelineView";
import { useEditor } from "../state/editor";
import { useEngine } from "../state/engineStore";
import { segmentOfClip } from "../lib/voice";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { ShortPage } from "../components/ShortsDialog";
import { openShort } from "../lib/shortCuts";

/** Keys typed into a field or a dialog are not editor hotkeys. */
function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("[role=dialog]")) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && !["range", "checkbox", "radio", "button"].includes((target as HTMLInputElement).type);
}

/** Sizes of the editor panels in pixels, dragged by the splitters and kept between sessions. */
interface PanelSizes {
  library: number;
  inspector: number;
  timeline: number;
}
const SIZES_KEY = "storycut.editorPanels";
const DEFAULT_SIZES: PanelSizes = { library: 260, inspector: 280, timeline: 300 };

function loadSizes(): PanelSizes {
  try {
    const raw = JSON.parse(localStorage.getItem(SIZES_KEY) ?? "null") as Partial<PanelSizes> | null;
    return { ...DEFAULT_SIZES, ...(raw ?? {}) };
  } catch {
    return DEFAULT_SIZES;
  }
}

/** Keeps every panel usable: the preview and the timeline never collapse. */
function clampSizes(s: PanelSizes, width: number, height: number): PanelSizes {
  const library = Math.min(Math.max(180, s.library), Math.max(180, width - 520 - s.inspector));
  const inspector = Math.min(Math.max(220, s.inspector), Math.max(220, width - 520 - library));
  const timeline = Math.min(Math.max(160, s.timeline), Math.max(160, height - 220));
  return { library, inspector, timeline };
}

/** Shows the binding of an action in a button's tooltip: "Split (S)". */
const withKey = (label: string, keymap: Keymap, action: Action) =>
  keymap[action].length ? `${label} (${keymap[action][0]})` : label;

export function EditorScreen() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const undoLabel = useProject((s) => s.past[s.past.length - 1]?.label ?? null);
  const redoLabel = useProject((s) => s.future[s.future.length - 1]?.label ?? null);
  const selected = useEditor((s) => s.selected);
  const shuttle = useEditor((s) => s.shuttle);
  const replacing = useEditor((s) => s.replacing);
  const subtitlesOpen = useEditor((s) => s.subtitlesOpen);
  const canVoice = useEngine((s) => s.client?.capabilities.voice ?? false);
  const [menu, setMenu] = useState<{ clipId: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [zoom, setZoom] = useState(8); // pixels per second
  const [exporting, setExporting] = useState(false);
  const openShortItem = useProject((s) => (s.project ? openShort(s.project) : null));
  const [libraryTab, setLibraryTab] = useState<"media" | "graphics">("media");
  const [keymap, setKeymap] = useState<Keymap>(loadKeymap);
  const [showKeys, setShowKeys] = useState(false);
  const [paceOpen, setPaceOpen] = useState(false);
  const [paceIssue, setPaceIssue] = useState<{ issue: PaceIssue; x: number; y: number } | null>(null);
  const closePaceIssue = useCallback(() => setPaceIssue(null), []);
  const issues = useMemo(() => (project ? paceIssues(project) : []), [project]);
  const licenseProblems = useMemo(() => (project ? problemCount(projectLicenses(project)) : 0), [project]);
  const paceActions = useMemo<PaceActions>(() => ({ openGraphics: () => setLibraryTab("graphics") }), []);
  useProxies();

  // Resizable panels: three splitters between the library, preview, inspector and timeline.
  const editorRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<PanelSizes>(loadSizes);
  const [box, setBox] = useState({ width: 1440, height: 860 });
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setBox({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, [project === null]);
  const panel = clampSizes(sizes, box.width, box.height);
  const startResize = (which: keyof PanelSizes, e: ReactMouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const from = panel;
    let last = from;
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      const next =
        which === "library" ? { ...from, library: from.library + dx } : which === "inspector" ? { ...from, inspector: from.inspector - dx } : { ...from, timeline: from.timeline - dy };
      last = next;
      setSizes(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.classList.remove("resizing");
      try {
        localStorage.setItem(SIZES_KEY, JSON.stringify(last));
      } catch {
        // Sizes are a convenience: without storage they reset next time.
      }
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const resetSizes = () => {
    setSizes(DEFAULT_SIZES);
    try {
      localStorage.removeItem(SIZES_KEY);
    } catch {
      // nothing to forget
    }
  };
  const gridStyle: CSSProperties = {
    gridTemplateColumns: `${panel.library}px 1fr ${panel.inspector}px`,
    gridTemplateRows: `minmax(200px, 1fr) ${panel.timeline}px`,
  };

  const ctx = useMemo<ActionContext>(() => ({ setZoom: (change) => setZoom((z) => clampZoom(change(z))) }), []);
  const act = useCallback((action: Action) => runAction(action, ctx), [ctx]);

  // Hotkeys of the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingTarget(e.target) || e.defaultPrevented) return;
      // While a dialog is open, keys belong to it, even with nothing in it focused.
      if (document.querySelector(".modal-backdrop")) return;
      const combo = comboOf(e);
      const action = combo ? actionOf(keymap, combo) : null;
      if (!action) return;
      // A focused toolbar button would also take the key (Space clicks it): let it go.
      if (e.target instanceof HTMLButtonElement) e.target.blur();
      if (act(action)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keymap, act]);

  // J/L shuttle: the playhead runs silently at the shuttle speed.
  useEffect(() => {
    if (!shuttle) return;
    usePlayhead.getState().setPlaying(false);
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const { time_us, seek } = usePlayhead.getState();
      const duration = useProject.getState().project?.timeline.duration_us ?? 0;
      const next = time_us + (now - last) * 1000 * shuttle;
      last = now;
      if (next <= 0 || next >= duration) {
        seek(Math.min(Math.max(0, next), duration));
        useEditor.getState().setShuttle(0);
        return;
      }
      seek(next);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [shuttle]);

  // A new project starts with nothing selected.
  const projectId = project?.id;
  useEffect(() => {
    useEditor.getState().select([]);
    useEditor.getState().setReplacing(null);
    useEditor.getState().setSubtitlesOpen(false);
    useEditor.getState().setLicensesOpen(false);
  }, [projectId]);

  if (!project) return null;
  const fps = project.settings.fps;
  const picked = project.timeline.tracks.flatMap((track) => track.clips.filter((c) => selected.has(c.id)).map((clip) => ({ clip, track })));

  return (
    <div className="editor" ref={editorRef} style={gridStyle}>
      <div className="splitter col" style={{ left: panel.library - 3, bottom: panel.timeline }} title={t("editor.resizeHint")} onMouseDown={(e) => startResize("library", e)} onDoubleClick={resetSizes} />
      <div className="splitter col" style={{ right: panel.inspector - 3, bottom: panel.timeline }} title={t("editor.resizeHint")} onMouseDown={(e) => startResize("inspector", e)} onDoubleClick={resetSizes} />
      <div className="splitter row" style={{ bottom: panel.timeline - 3 }} title={t("editor.resizeHint")} onMouseDown={(e) => startResize("timeline", e)} onDoubleClick={resetSizes} />
      <section className="panel">
        <div className="panel-header">
          <span className="seg" role="tablist">
            {(["media", "graphics"] as const).map((tab) => (
              <button key={tab} role="tab" aria-selected={libraryTab === tab} className={`seg-btn ${libraryTab === tab ? "on" : ""}`} onClick={() => setLibraryTab(tab)}>
                {t(`editor.${tab}`)}
              </button>
            ))}
          </span>
        </div>
        <div className="panel-body library-body">{libraryTab === "media" ? <MediaLibrary /> : <GraphicsLibrary />}</div>
      </section>
      <section className="panel preview">
        <div className="panel-header">
          <span>{t("editor.preview")}</span>
          <span className="row">
            <span className="faint">
              {project.settings.resolution.join("×")} · {fps} fps
            </span>
            <button className="btn small" onClick={() => setExporting(true)}>
              <Clapperboard size={14} />
              {t("export.title")}
            </button>
          </span>
        </div>
        <PreviewPlayer />
      </section>
      <section className="panel">
        <div className="panel-header">{t("editor.inspector")}</div>
        <div className="panel-body">
          {picked.length ? <ClipInspector clips={picked} fps={fps} /> : <div className="panel-empty">{t("editor.inspectorEmpty")}</div>}
        </div>
      </section>
      <section className="panel timeline-panel">
        <div className="panel-header">
          <div className="row tl-tools">
            <button className="btn ghost icon" title={withKey(undoLabel ? t("editor.undoWhat", { what: t(undoLabel) }) : t("editor.undo"), keymap, "undo")} disabled={!undoLabel} onClick={() => act("undo")}>
              <Undo2 size={14} />
            </button>
            <button className="btn ghost icon" title={withKey(redoLabel ? t("editor.redoWhat", { what: t(redoLabel) }) : t("editor.redo"), keymap, "redo")} disabled={!redoLabel} onClick={() => act("redo")}>
              <Redo2 size={14} />
            </button>
            <span className="tl-sep" />
            <button className="btn ghost icon" title={withKey(t("editor.split"), keymap, "split")} onClick={() => act("split")}>
              <Scissors size={14} />
            </button>
            <button className="btn ghost icon" title={withKey(t("editor.duplicate"), keymap, "duplicate")} disabled={!picked.length} onClick={() => act("duplicate")}>
              <Copy size={14} />
            </button>
            <button className="btn ghost icon" title={withKey(t("editor.delete"), keymap, "delete")} disabled={!picked.length} onClick={() => act("delete")}>
              <Trash2 size={14} />
            </button>
            <span className="tl-sep" />
            <button className="btn ghost small" title={t("subtitles.buttonHint")} onClick={() => useEditor.getState().setSubtitlesOpen(true)}>
              <Captions size={14} />
              {t("subtitles.button")}
            </button>
            <span className="tl-sep" />
            <button className={`btn ghost small ${issues.length ? "pace-button warn" : "pace-button"}`} title={paceSummary(project, issues, t)} onClick={() => setPaceOpen(true)}>
              <Gauge size={14} />
              {t("pace.button", { count: issues.length })}
            </button>
            <button className={`btn ghost small license-button ${licenseProblems ? "warn" : ""}`} title={t("licenses.buttonHint")} onClick={() => useEditor.getState().setLicensesOpen(true)}>
              <ShieldCheck size={14} />
              {licenseProblems ? t("licenses.button", { count: licenseProblems }) : t("licenses.title")}
            </button>
            {shuttle !== 0 && <span className="faint small">{t("editor.shuttle", { speed: shuttle })}</span>}
          </div>
          <div className="row">
            <span className="faint small tl-hint">{t("editor.trimHint")}</span>
            <button className="btn ghost icon" title={t("hotkeys.title")} onClick={() => setShowKeys(true)}>
              <Keyboard size={14} />
            </button>
            <button className="btn ghost icon" title={withKey(t("editor.zoomOut"), keymap, "zoomOut")} onClick={() => act("zoomOut")}>
              <ZoomOut size={14} />
            </button>
            <button className="btn ghost icon" title={withKey(t("editor.zoomIn"), keymap, "zoomIn")} onClick={() => act("zoomIn")}>
              <ZoomIn size={14} />
            </button>
          </div>
        </div>
        <Timeline
          pxPerSecond={zoom}
          onZoom={setZoom}
          onClipMenu={(clipId, x, y) => setMenu({ clipId, x, y })}
          pace={issues}
          onPaceIssue={(issue, x, y) => setPaceIssue({ issue, x, y })}
        />
      </section>
      {exporting && (
        <Modal title={t("export.title")} onClose={() => setExporting(false)}>
          <ExportPanel />
          {/* A Short has its own page text (ADR 0088); the package is the long video's. */}
          {openShortItem ? (
            <ShortPage />
          ) : (
            <>
              <h3 className="youtube-heading">{t("youtube.heading")}</h3>
              <YouTubePanel />
            </>
          )}
        </Modal>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            {
              label: t("replace.menu"),
              icon: <Replace size={14} />,
              disabled: !replaceable(project, menu.clipId),
              onSelect: () => useEditor.getState().setReplacing(menu.clipId),
            },
            ...(project && canVoice && segmentOfClip(project, menu.clipId)
              ? [{ label: t("revoice.menu"), icon: <Mic size={14} />, onSelect: () => useEditor.getState().setRevoicing(menu.clipId) }]
              : []),
            { label: t("editor.split"), icon: <Scissors size={14} />, hint: keymap.split[0], onSelect: () => act("split") },
            { label: t("editor.duplicate"), icon: <Copy size={14} />, hint: keymap.duplicate[0], onSelect: () => act("duplicate") },
            { label: t("editor.delete"), icon: <Trash2 size={14} />, hint: keymap.delete[0], onSelect: () => act("delete") },
          ]}
        />
      )}
      {replacing && <ReplaceDialog clipId={replacing} />}
      {subtitlesOpen && <SubtitlesDialog />}
      <LicensesDialog />
      {paceOpen && (
        <Modal title={t("pace.title")} onClose={() => setPaceOpen(false)}>
          <PaceList issues={issues} actions={paceActions} onDone={() => setPaceOpen(false)} />
        </Modal>
      )}
      {paceIssue && <PacePopover issue={paceIssue.issue} x={paceIssue.x} y={paceIssue.y} actions={paceActions} onClose={closePaceIssue} />}
      {showKeys && <HotkeysDialog keymap={keymap} onChange={setKeymap} onClose={() => setShowKeys(false)} />}
    </div>
  );
}
