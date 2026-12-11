import { ScanEye, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { clipEnd } from "../lib/compositor";
import { submitProjectJob, useJob } from "../lib/jobs";
import { bakeGraphics, type GraphicsKeys } from "../motion/bake";
import { formatTimecode } from "../lib/time";
import { requireClient, useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

/** Length of the rendered piece, from the playhead on. */
const EXACT_US = 6_000_000;

interface Rendered {
  url: string;
  start_us: number;
  end_us: number;
}

/**
 * "Exact preview" (docs/timeline.md#предпросмотр, ADR 0014): renders a few seconds from the
 * playhead with the export's own renderer and shows them over the preview. "Show preview"
 * pauses the video and moves the playhead to the same frame, so the two can be compared.
 * The button sits in the player controls; the overlay covers the player stage.
 */
export function ExactPreview({ fps }: { fps: number }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.exactPreview && !!s.client.readMedia);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [showRender, setShowRender] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [baking, setBaking] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  // A finished job: fetch the file.
  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status === "failed" || job.status === "cancelled") {
      setError(job.error ?? job.status);
      setJobId(null);
      return;
    }
    if (job.status !== "done") return;
    const result = job.result as { path?: string; start_us?: number; end_us?: number } | null;
    setJobId(null);
    const { directory } = useProject.getState();
    const client = requireClient();
    if (!result?.path || !directory || !client.readMedia) return;
    client
      .readMedia(directory, result.path)
      .then((blob) => {
        setRendered({ url: URL.createObjectURL(blob), start_us: result.start_us ?? 0, end_us: result.end_us ?? 0 });
        setShowRender(true);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [job, jobId]);

  useEffect(() => () => {
    if (rendered) URL.revokeObjectURL(rendered.url);
  }, [rendered]);

  if (!available) return null;

  const start = async () => {
    const { directory, save } = useProject.getState();
    if (!directory) return;
    setError(null);
    usePlayhead.getState().setPlaying(false);
    try {
      await save(); // the engine renders the project as saved on disk
      const project = useProject.getState().project!;
      const startUs = Math.round(usePlayhead.getState().time_us);
      // Graphics in the piece are drawn here first; the engine lays their frames over the picture.
      setBaking(true);
      let graphics: GraphicsKeys;
      try {
        graphics = await bakeGraphics(requireClient(), directory, project, project.settings.resolution, undefined, undefined, (c) =>
          c.start_us < startUs + EXACT_US && clipEnd(c) > startUs,
        );
      } finally {
        setBaking(false);
      }
      const submitted = await submitProjectJob("render.exact", { directory, start_us: startUs, duration_us: EXACT_US, graphics });
      setJobId(submitted.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const toPreview = () => {
    const v = video.current;
    if (v && rendered) {
      v.pause();
      // The frame on screen is the one before the next frame boundary.
      const at = rendered.start_us + Math.floor(v.currentTime * fps + 1e-3) * (1e6 / fps);
      usePlayhead.getState().setPlaying(false);
      usePlayhead.getState().seek(Math.min(rendered.end_us - 1, at));
    }
    setShowRender(false);
  };

  const toRender = () => {
    const v = video.current;
    if (v && rendered) {
      v.pause();
      const at = usePlayhead.getState().time_us;
      v.currentTime = Math.max(0, Math.min(rendered.end_us - rendered.start_us, at - rendered.start_us)) / 1e6 + 0.5 / fps;
    }
    setShowRender(true);
  };

  const close = () => {
    setRendered(null);
    setError(null);
  };

  const running = !!jobId || baking;
  return (
    <>
      <button className="btn ghost small" title={t("exact.hint")} disabled={running} onClick={() => void start()}>
        {running ? <span className="spinner small" /> : <ScanEye size={15} />}
        {running ? `${Math.round((job?.progress ?? 0) * 100)}%` : t("exact.button")}
      </button>
      {(rendered || error) && (
        <div className={`exact-preview${rendered && showRender ? "" : " collapsed"}`}>
          <div className="exact-bar">
            {error ? (
              <span className="small error-text grow">{t("exact.failed", { message: error })}</span>
            ) : (
              <span className="small grow">
                {showRender ? t("exact.showingRender") : t("exact.showingPreview")} · {formatTimecode(rendered!.start_us, fps)}–{formatTimecode(rendered!.end_us, fps)}
              </span>
            )}
            {rendered && (
              <button className="btn small" onClick={showRender ? toPreview : toRender}>
                {showRender ? t("exact.toPreview") : t("exact.toRender")}
              </button>
            )}
            <button className="btn ghost icon" title={t("exact.close")} onClick={close}>
              <X size={14} />
            </button>
          </div>
          {rendered && <video ref={video} className="exact-video" src={rendered.url} controls loop muted autoPlay playsInline hidden={!showRender} />}
        </div>
      )}
    </>
  );
}
