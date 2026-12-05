import { Clapperboard, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExportPanel } from "../components/ExportPanel";
import { Modal } from "../components/Modal";
import { PreviewPlayer } from "../components/PreviewPlayer";
import { Timeline } from "../components/Timeline";
import type { Clip, MediaAsset } from "../engine/types";
import { clipLength } from "../lib/compositor";
import { isKenBurns } from "../lib/kenBurns";
import { formatTimecode } from "../lib/time";
import { clampZoom } from "../lib/timelineView";
import { useProxies } from "../lib/proxies";
import { fromClipType } from "../lib/transitions";
import { useProject } from "../state/projectStore";

export function EditorScreen() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const [zoom, setZoom] = useState(8); // pixels per second
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  useProxies();
  if (!project) return null;
  const fps = project.settings.fps;
  const selected = selectedId
    ? project.timeline.tracks.flatMap((tr) => tr.clips).find((c) => c.id === selectedId) ?? null
    : null;

  return (
    <div className="editor">
      <section className="panel">
        <div className="panel-header">{t("editor.media")}</div>
        <div className="panel-body">
          <div className="panel-empty">{t("editor.mediaEmpty")}</div>
        </div>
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
          {selected ? <ClipInspector clip={selected} fps={fps} /> : <div className="panel-empty">{t("editor.inspectorEmpty")}</div>}
        </div>
      </section>
      <section className="panel timeline-panel">
        <div className="panel-header">
          <span />
          <div className="row">
            <button
              className="btn ghost icon"
              title={t("editor.zoomOut")}
              onClick={() => setZoom((z) => clampZoom(z / 2))}
            >
              <ZoomOut size={14} />
            </button>
            <button
              className="btn ghost icon"
              title={t("editor.zoomIn")}
              onClick={() => setZoom((z) => clampZoom(z * 2))}
            >
              <ZoomIn size={14} />
            </button>
          </div>
        </div>
        <Timeline pxPerSecond={zoom} onZoom={setZoom} selected={selectedId} onSelect={(c) => setSelectedId(c?.id ?? null)} />
      </section>
      {exporting && (
        <Modal title={t("export.title")} onClose={() => setExporting(false)}>
          <ExportPanel />
        </Modal>
      )}
    </div>
  );
}

/** Read-only clip properties until clip editing arrives in stage 2. */
function ClipInspector({ clip, fps }: { clip: Clip; fps: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  const transition = fromClipType(clip.transition_in?.type);
  const rows: [string, string][] = [
    [t("inspector.start"), formatTimecode(clip.start_us, fps)],
    [t("inspector.duration"), `${(clipLength(clip) / 1e6).toFixed(2)} s`],
  ];
  if (asset) rows.push([t("inspector.file"), asset.path]);
  if (asset?.origin.license) rows.push([t("inspector.license"), [asset.origin.author, asset.origin.license].filter(Boolean).join(" · ")]);
  if (isKenBurns(clip.motion)) rows.push([t("inspector.motion"), t(`inspector.patterns.${clip.motion.pattern}`)]);
  if (transition) {
    rows.push([
      t("inspector.transition"),
      `${t(`inspector.transitions.${transition}`)} · ${((clip.transition_in?.duration_us ?? 0) / 1e6).toFixed(2)} s`,
    ]);
  }
  return (
    <dl className="inspector">
      {rows.map(([k, v]) => (
        <div key={k} className="inspector-row">
          <dt className="faint small">{k}</dt>
          <dd className="small">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
