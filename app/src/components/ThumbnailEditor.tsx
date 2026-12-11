import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Project } from "../engine/types";
import { loadThemeFonts, themeOf } from "../motion/graphics";
import {
  frameCandidates,
  SMALL_H,
  SMALL_W,
  smallTextPx,
  stepFrame,
  THUMB_H,
  THUMB_LAYOUTS,
  THUMB_W,
  thumbnailFileName,
  thumbnails,
  withThumbnail,
  type Thumbnail,
  type ThumbnailSpec,
  type ThumbProblem,
} from "../lib/thumbnail";
import { cachedFrame, drawThumbnail, thumbnailPng } from "../lib/thumbnailDraw";
import { withYoutube } from "../lib/youtube";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

/** A changed thumbnail is drawn again this long after the last change. */
const DRAW_DELAY_MS = 150;

/** The three thumbnails of the YouTube package, each with its small copy (ADR 0066). */
export function ThumbnailEditor({ canSave }: { canSave: boolean }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const { timeline, assets } = project;
  const frames = useMemo(() => frameCandidates({ timeline, assets }), [timeline, assets]);
  const list = thumbnails(project, frames);

  const change = (i: number, patch: ThumbnailSpec) => update((p) => withYoutube(p, (s) => withThumbnail(s, i, patch)));

  return (
    <div className="youtube-field">
      <strong className="small">{t("youtube.thumbnails.heading")}</strong>
      {!frames.length && <span className="faint small">{t("youtube.thumbnails.noFrames")}</span>}
      <div className="thumb-grid">
        {list.map((thumb, i) => (
          <ThumbnailCard
            key={i}
            index={i}
            project={project}
            thumb={thumb}
            frameAt={thumb.frame ? frames.findIndex((f) => f.asset_id === thumb.frame!.asset_id) : -1}
            frameCount={frames.length}
            canSave={canSave}
            onChange={(patch) => change(i, patch)}
            onStep={(step) => {
              const next = stepFrame(frames, thumb.frame, step);
              if (next) change(i, { asset_id: next.asset_id });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function ThumbnailCard(props: {
  index: number;
  project: Project;
  thumb: Thumbnail;
  frameAt: number;
  frameCount: number;
  canSave: boolean;
  onChange: (patch: ThumbnailSpec) => void;
  onStep: (step: number) => void;
}) {
  const { index, project, thumb, frameAt, frameCount, canSave, onChange, onStep } = props;
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory);
  const big = useRef<HTMLCanvasElement>(null);
  const small = useRef<HTMLCanvasElement>(null);
  const [problems, setProblems] = useState<ThumbProblem[]>([]);
  const [smallPx, setSmallPx] = useState(0);
  const [loading, setLoading] = useState(false);
  const drawn = useRef(false);
  const theme = themeOf(project.timeline);
  const { text, layout, frame } = thumb;

  useEffect(() => {
    let live = true;
    const draw = async () => {
      setLoading(!!frame);
      await loadThemeFonts(theme);
      const picture = frame && client && directory ? await cachedFrame(client, directory, frame).catch(() => null) : null;
      const canvas = big.current;
      if (!live || !canvas) return;
      const drawn = drawThumbnail(canvas.getContext("2d")!, picture, { text, layout, frame }, theme);
      const mini = small.current?.getContext("2d");
      if (mini) {
        mini.imageSmoothingQuality = "high";
        mini.drawImage(canvas, 0, 0, SMALL_W, SMALL_H);
      }
      setProblems(picture || !frame ? drawn.problems : [...drawn.problems, "frameFailed"]);
      setSmallPx(smallTextPx(drawn.fitted.size));
      setLoading(false);
    };
    // Typing the text (or the title it falls back to) draws once the keys rest: a drawing with
    // its readability check takes tens of milliseconds.
    const timer = setTimeout(() => void draw(), drawn.current ? DRAW_DELAY_MS : 0);
    drawn.current = true;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, directory, theme, text, layout, frame]);

  const download = async () => {
    if (!client || !directory) return;
    const png = await thumbnailPng(client, directory, thumb, theme);
    const url = URL.createObjectURL(png);
    const link = document.createElement("a");
    link.href = url;
    link.download = thumbnailFileName(index);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="thumb-card">
      <div className="thumb-views">
        <canvas ref={big} className="thumb-big" width={THUMB_W} height={THUMB_H} />
        <div className="thumb-small-wrap" title={t("youtube.thumbnails.smallHint")}>
          <canvas ref={small} className="thumb-small" width={SMALL_W} height={SMALL_H} />
          <span className="faint small">{t("youtube.thumbnails.smallSize", { px: Math.round(smallPx) })}</span>
        </div>
      </div>
      <input
        className="input small"
        value={text}
        placeholder={t("youtube.thumbnails.textHint")}
        onChange={(e) => onChange({ text: e.target.value })}
      />
      <div className="row">
        <select className="input small" value={layout} onChange={(e) => onChange({ layout: e.target.value as Thumbnail["layout"] })}>
          {THUMB_LAYOUTS.map((l) => (
            <option key={l} value={l}>
              {t(`youtube.thumbnails.layout.${l}`)}
            </option>
          ))}
        </select>
        <button className="btn ghost icon" disabled={frameCount < 2} title={t("youtube.thumbnails.prevFrame")} onClick={() => onStep(-1)}>
          <ChevronLeft size={14} />
        </button>
        <span className="faint small">{frameCount ? t("youtube.thumbnails.frame", { n: frameAt + 1, count: frameCount }) : ""}</span>
        <button className="btn ghost icon" disabled={frameCount < 2} title={t("youtube.thumbnails.nextFrame")} onClick={() => onStep(1)}>
          <ChevronRight size={14} />
        </button>
        {loading && <span className="spinner small" />}
        <span className="grow" />
        {!canSave && (
          <button className="btn small" onClick={() => void download()}>
            <Download size={13} />
            {thumbnailFileName(index)}
          </button>
        )}
      </div>
      {problems.map((p) => (
        <div key={p} className={`small ${p === "contrast" || p === "tooLong" ? "error-text" : "faint"}`}>
          {t(`youtube.thumbnails.problem.${p}`)}
        </div>
      ))}
    </div>
  );
}
