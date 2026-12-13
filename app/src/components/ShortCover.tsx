import { ChevronLeft, ChevronRight, Download, Save, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { loadThemeFonts, themeOf } from "../motion/graphics";
import { COVER_H, COVER_W } from "../lib/cover";
import { bestCoverFrame, coverPng, drawCover } from "../lib/coverDraw";
import { frameCandidates, stepFrame, type ThumbFrame } from "../lib/thumbnail";
import { cachedFrame } from "../lib/thumbnailDraw";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

/** The preview is drawn at a fifth of the cover. */
const PREVIEW = 0.2;

/**
 * The cover of a Short (ADR 0089): the best of its first frames, picked when it opens, with the
 * title over it. Other frames can be stepped through; the cover is saved to the publish folder
 * (or downloaded in the web version).
 */
export function ShortCover({ title, folder, fileName }: { title: string; folder: string; fileName: string }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const client = useEngine((s) => s.client);
  const { timeline, assets } = project;
  const frames = useMemo(() => frameCandidates({ timeline, assets }), [timeline, assets]);
  const framesKey = frames.map((f) => `${f.asset_id}@${f.at_us}`).join("|");
  const [frame, setFrame] = useState<ThumbFrame | null>(null);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = themeOf(timeline);

  const pickBest = () => {
    if (!client || !directory || !frames.length) return;
    setPicking(true);
    bestCoverFrame(client, directory, frames)
      .then((best) => setFrame(best ?? frames[0] ?? null))
      .catch(() => setFrame(frames[0] ?? null))
      .finally(() => setPicking(false));
  };

  // The best frame is picked again when the pictures of the Short change.
  useEffect(pickBest, [client, directory, framesKey]);

  useEffect(() => {
    let live = true;
    void (async () => {
      await loadThemeFonts(theme);
      const picture = frame && client && directory ? await cachedFrame(client, directory, frame).catch(() => null) : null;
      const ctx = canvas.current?.getContext("2d");
      if (!live || !ctx) return;
      ctx.save();
      ctx.setTransform(PREVIEW, 0, 0, PREVIEW, 0, 0);
      drawCover(ctx, picture, title, theme);
      ctx.restore();
    })();
    return () => {
      live = false;
    };
  }, [client, directory, frame, title, theme]);

  const save = async () => {
    if (!client || !directory) return;
    setSaving(true);
    setError(null);
    try {
      const png = await coverPng(client, directory, frame, title, theme);
      if (client.putPublishFile) {
        const done = await client.putPublishFile(directory, folder, fileName, png);
        setSaved(done.absolute_path || done.path);
      } else {
        const url = URL.createObjectURL(png);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const at = frame ? frames.findIndex((f) => f.asset_id === frame.asset_id && f.at_us === frame.at_us) : -1;
  return (
    <div className="youtube-field">
      <strong className="small">{t("shortCover.heading")}</strong>
      <span className="faint small">{t("shortCover.hint")}</span>
      {!frames.length && <span className="faint small">{t("youtube.thumbnails.noFrames")}</span>}
      <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
        <canvas ref={canvas} width={Math.round(COVER_W * PREVIEW)} height={Math.round(COVER_H * PREVIEW)} style={{ borderRadius: 6, background: "#11151c" }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="row">
            <button className="btn ghost icon" disabled={frames.length < 2} title={t("youtube.thumbnails.prevFrame")} onClick={() => setFrame(stepFrame(frames, frame, -1))}>
              <ChevronLeft size={14} />
            </button>
            <span className="faint small">{frames.length ? t("youtube.thumbnails.frame", { n: at + 1, count: frames.length }) : ""}</span>
            <button className="btn ghost icon" disabled={frames.length < 2} title={t("youtube.thumbnails.nextFrame")} onClick={() => setFrame(stepFrame(frames, frame, 1))}>
              <ChevronRight size={14} />
            </button>
          </div>
          <button className="btn small" disabled={picking || !frames.length} onClick={pickBest}>
            <Sparkles size={13} />
            {picking ? t("shortCover.picking") : t("shortCover.best")}
          </button>
          <button className="btn small" disabled={saving || picking} onClick={() => void save()}>
            {client?.putPublishFile ? <Save size={13} /> : <Download size={13} />}
            {client?.putPublishFile ? t("shortCover.save") : t("shortCover.download")}
          </button>
          {saved && <span className="faint small">{t("shortCover.saved", { path: saved })}</span>}
          {error && <span className="small error-text">{error}</span>}
        </div>
      </div>
    </div>
  );
}
