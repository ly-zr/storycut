import { Pause, Play, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Timeline } from "../components/Timeline";
import { formatTimecode } from "../lib/time";
import { useProject } from "../state/projectStore";

export function EditorScreen() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const [zoom, setZoom] = useState(8); // pixels per second
  const [playing, setPlaying] = useState(false);
  if (!project) return null;
  const fps = project.settings.fps;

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
          <span className="faint">
            {project.settings.resolution.join("×")} · {fps} fps
          </span>
        </div>
        <div className="preview-stage">
          <div className="preview-frame">16:9</div>
        </div>
        <div className="preview-controls">
          <button
            className="btn icon"
            title={t("editor.play")}
            onClick={() => setPlaying((p) => !p)}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <span className="timecode">
            {formatTimecode(0, fps)} / {formatTimecode(project.timeline.duration_us, fps)}
          </span>
        </div>
      </section>
      <section className="panel">
        <div className="panel-header">{t("editor.inspector")}</div>
        <div className="panel-body">
          <div className="panel-empty">{t("editor.inspectorEmpty")}</div>
        </div>
      </section>
      <section className="panel timeline-panel">
        <div className="panel-header">
          <span />
          <div className="row">
            <button
              className="btn ghost icon"
              title={t("editor.zoomOut")}
              onClick={() => setZoom((z) => Math.max(1, z / 2))}
            >
              <ZoomOut size={14} />
            </button>
            <button
              className="btn ghost icon"
              title={t("editor.zoomIn")}
              onClick={() => setZoom((z) => Math.min(256, z * 2))}
            >
              <ZoomIn size={14} />
            </button>
          </div>
        </div>
        <Timeline pxPerSecond={zoom} />
      </section>
    </div>
  );
}
