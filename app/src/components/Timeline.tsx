import { Eye, EyeOff, Lock, LockOpen, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { AudioAsset, Clip, MediaAsset, Project, Track } from "../engine/types";
import { clipLength } from "../lib/compositor";
import { peakBetween } from "../lib/peaks";
import { formatDuration } from "../lib/time";
import { TimelineMedia } from "../lib/timelineMedia";
import {
  anchoredScroll,
  CLIP_PAD,
  clampZoom,
  contentWidth,
  HEAD_W,
  LANE_H,
  laneAtY,
  RULER_H,
  rulerTicks,
  thumbnailTiles,
  timeAtX,
  TrackIndex,
  xAtTime,
  type Viewport,
} from "../lib/timelineView";
import { useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

export { tickStep } from "../lib/timelineView";

const AUDIO_TRACKS = new Set(["voice", "music", "sfx"]);
const PICTURE_TRACKS = new Set(["main_video", "overlay_video"]);
/** Zoom change per wheel notch with Ctrl. */
const WHEEL_ZOOM = 1.15;

interface Palette {
  bg0: string;
  bg1: string;
  border: string;
  text1: string;
  text2: string;
  text3: string;
  marker: string;
  playhead: string;
  mono: string;
  sans: string;
  tracks: Record<string, string>;
}

function readPalette(el: Element): Palette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const kinds = ["graphics", "overlay_video", "main_video", "voice", "music", "sfx", "subtitles"];
  return {
    bg0: v("--bg-0", "#0b0d12"),
    bg1: v("--bg-1", "#12151c"),
    border: v("--border", "#262b36"),
    text1: v("--text-1", "#e8ebf2"),
    text2: v("--text-2", "#a3aab8"),
    text3: v("--text-3", "#6b7280"),
    marker: v("--warning", "#e5a50a"),
    playhead: v("--danger", "#e5484d"),
    mono: v("--font-mono", "monospace"),
    sans: css.fontFamily || "sans-serif",
    tracks: Object.fromEntries(kinds.map((k) => [k, v(`--track-${k}`, "#3a5fcd")])),
  };
}

/** Text drawn on a clip: the words of a voice fragment, or a graphics or subtitle text. */
function clipLabel(project: Project, clip: Clip): string {
  const text = clip.params?.text;
  if (typeof text === "string") return text;
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as AudioAsset | MediaAsset | undefined) : undefined;
  if (asset?.kind === "audio") return asset.origin.prompt ?? "";
  return "";
}

/**
 * Timeline: track heads (DOM) and a canvas with the ruler, chapter markers, clips with
 * thumbnails and waveforms, and the playhead. Only what is in view is drawn, so a 60-minute
 * project with 700 clips scrolls and zooms at full frame rate. A transparent scroller over
 * the canvas provides native scrollbars and receives the mouse.
 */
export function Timeline({
  pxPerSecond,
  onZoom,
  selected,
  onSelect,
}: {
  pxPerSecond: number;
  onZoom?: (pxPerSecond: number) => void;
  selected?: string | null;
  onSelect?: (clip: Clip | null) => void;
}) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  const update = useProject((s) => s.update);
  const client = useEngine((s) => s.client);
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 300 });
  const scroll = useRef({ left: 0, top: 0 });
  const palette = useRef<Palette | null>(null);
  const media = useRef<TimelineMedia | null>(null);
  const frame = useRef(0);
  const prevZoom = useRef(pxPerSecond);
  /** Where the zoom should stay anchored: canvas x of the mouse (Ctrl+wheel). */
  const zoomAnchor = useRef<number | null>(null);
  const pendingZoom = useRef<number | null>(null);

  const tracks = project?.timeline.tracks ?? [];
  const indexes = useMemo(() => tracks.map((tr) => new TrackIndex(tr.clips)), [tracks]);
  const width = contentWidth(project?.timeline.duration_us ?? 0, pxPerSecond);
  const height = RULER_H + LANE_H * tracks.length;

  const state = useRef({ project, indexes, pxPerSecond, selected, time, size });
  state.current = { project, indexes, pxPerSecond, selected, time, size };

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const { project: p, indexes: idx, pxPerSecond: pps, selected: sel, time: now, size: box } = state.current;
    if (!canvas || !p) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const pal = (palette.current ??= readPalette(canvas));
    const view: Viewport = {
      scrollLeft: scroll.current.left,
      scrollTop: scroll.current.top,
      width: box.width,
      height: box.height,
      pxPerSecond: pps,
    };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.bg0;
    ctx.fillRect(0, 0, box.width, box.height);
    const from = timeAtX(view, 0);
    const to = timeAtX(view, box.width);
    const thumbH = LANE_H - CLIP_PAD * 2;
    const thumbPx = Math.ceil(thumbH * dpr);

    p.timeline.tracks.forEach((track, i) => {
      const y = RULER_H + i * LANE_H - view.scrollTop;
      if (y + LANE_H < RULER_H || y > box.height) return;
      ctx.fillStyle = pal.border;
      ctx.fillRect(0, y + LANE_H - 1, box.width, 1);
      ctx.globalAlpha = track.muted || track.hidden ? 0.45 : 1;
      for (const clip of idx[i]!.visible(from, to)) drawClip(media.current, ctx, p, track, clip, view, y, pal, thumbH, thumbPx, clip.id === sel);
      ctx.globalAlpha = 1;
    });

    // Ruler with chapter markers, on top of the lanes.
    ctx.fillStyle = pal.bg1;
    ctx.fillRect(0, 0, box.width, RULER_H);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, RULER_H - 1, box.width, 1);
    ctx.font = `10px ${pal.mono}`;
    ctx.textBaseline = "middle";
    for (const s of rulerTicks(view)) {
      const x = Math.round(xAtTime(view, s * 1e6)) + 0.5;
      ctx.fillStyle = pal.border;
      ctx.fillRect(x, 0, 1, RULER_H);
      ctx.fillStyle = pal.text3;
      ctx.fillText(formatDuration(s * 1e6), x + 4, RULER_H / 2);
    }
    ctx.font = `10px ${pal.sans}`;
    for (const marker of p.timeline.markers) {
      const x = xAtTime(view, marker.at_us);
      if (x < -160 || x > box.width) continue;
      ctx.fillStyle = pal.bg1;
      const label = marker.label.length > 28 ? `${marker.label.slice(0, 27)}…` : marker.label;
      const w = Math.min(160, ctx.measureText(label).width + 8);
      ctx.fillRect(x, 0, w, RULER_H - 1);
      ctx.fillStyle = pal.marker;
      ctx.fillRect(x, 0, 2, RULER_H);
      ctx.fillStyle = pal.text2;
      ctx.fillText(label, x + 5, RULER_H / 2, w - 6);
    }

    // Playhead.
    const px = Math.round(xAtTime(view, now));
    if (px >= -6 && px <= box.width + 6) {
      ctx.fillStyle = pal.playhead;
      ctx.fillRect(px, 0, 1, Math.min(box.height, RULER_H + LANE_H * p.timeline.tracks.length - view.scrollTop));
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px + 0.5, 7);
      ctx.fill();
    }
  }, []);

  /** Draws on the next animation frame; many changes in one frame draw once. */
  const invalidate = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      draw();
    });
  }, [draw]);

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0; // StrictMode mounts twice: the next mount must be able to draw
    },
    [],
  );

  // Thumbnails and waveforms live as long as the project and engine.
  useEffect(() => {
    if (!client || !directory) return;
    const m = new TimelineMedia(client, directory, invalidate);
    media.current = m;
    invalidate();
    return () => {
      m.dispose();
      media.current = null;
    };
  }, [client, directory, invalidate]);

  // Canvas size follows the panel; the bitmap uses device pixels for sharp lines.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      setSize({ width: scroller.clientWidth, height: scroller.clientHeight });
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(size.width * dpr));
    canvas.height = Math.max(1, Math.round(size.height * dpr));
    draw();
  }, [size, draw]);

  // Zoom keeps the mouse (Ctrl+wheel) or the playhead (buttons) where it was on screen.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const from = prevZoom.current;
    prevZoom.current = pxPerSecond;
    pendingZoom.current = null;
    if (!scroller || from === pxPerSecond) return;
    const playheadX = (usePlayhead.getState().time_us / 1e6) * from - scroller.scrollLeft;
    const anchor =
      zoomAnchor.current ?? (playheadX >= 0 && playheadX <= scroller.clientWidth ? playheadX : 0);
    zoomAnchor.current = null;
    scroller.scrollLeft = anchoredScroll(scroller.scrollLeft, anchor, from, pxPerSecond);
    scroll.current.left = scroller.scrollLeft;
  }, [pxPerSecond]);

  useEffect(invalidate, [project, pxPerSecond, selected, time, invalidate]);

  // While playing, the view pages along with the playhead.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!playing || !scroller) return;
    const x = (time / 1e6) * pxPerSecond - scroller.scrollLeft;
    if (x < 0 || x > scroller.clientWidth - 40) scroller.scrollLeft = Math.max(0, (time / 1e6) * pxPerSecond - 80);
  }, [time, playing, pxPerSecond]);

  // Wheel: Ctrl zooms around the mouse, Shift scrolls tracks, plain wheel scrolls time.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // Several notches can arrive before React renders the previous zoom.
        const pps = pendingZoom.current ?? state.current.pxPerSecond;
        const next = clampZoom(pps * Math.pow(WHEEL_ZOOM, -Math.sign(e.deltaY)));
        if (next !== pps && onZoom) {
          zoomAnchor.current = e.clientX - scroller.getBoundingClientRect().left;
          pendingZoom.current = next;
          onZoom(next);
        }
      } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        scroller.scrollLeft += e.deltaY;
      }
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [onZoom]);

  const onScroll = () => {
    const scroller = scrollerRef.current!;
    scroll.current = { left: scroller.scrollLeft, top: scroller.scrollTop };
    if (headsRef.current) headsRef.current.style.transform = `translateY(${-scroller.scrollTop}px)`;
    invalidate();
  };

  const onMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current!;
    const rect = scroller.getBoundingClientRect();
    // Clicks on the scrollbars are not timeline clicks.
    if (e.clientX - rect.left > scroller.clientWidth || e.clientY - rect.top > scroller.clientHeight) return;
    const view = (): Viewport => ({
      scrollLeft: scroller.scrollLeft,
      scrollTop: scroller.scrollTop,
      width: scroller.clientWidth,
      height: scroller.clientHeight,
      pxPerSecond: state.current.pxPerSecond,
    });
    const x = e.clientX - rect.left;
    const lane = laneAtY(view(), e.clientY - rect.top, state.current.indexes.length);
    if (lane === -1) {
      // The ruler: seek, and keep seeking while the mouse is dragged.
      e.preventDefault();
      const { seek, setPlaying } = usePlayhead.getState();
      setPlaying(false);
      const seekAt = (clientX: number) => seek(Math.max(0, timeAtX(view(), clientX - rect.left)));
      seekAt(e.clientX);
      const move = (ev: MouseEvent) => seekAt(ev.clientX);
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return;
    }
    if (lane === null) {
      onSelect?.(null);
      return;
    }
    onSelect?.(state.current.indexes[lane]!.at(timeAtX(view(), x)));
  };

  const toggle = (trackId: string, key: "muted" | "hidden" | "locked") =>
    update((p) => ({
      ...p,
      timeline: {
        ...p.timeline,
        tracks: p.timeline.tracks.map((tr) => (tr.id === trackId ? { ...tr, [key]: !tr[key] } : tr)),
      },
    }));

  if (!project) return null;

  return (
    <div className="timeline">
      <div className="tl-heads">
        <div className="tl-corner" />
        <div className="tl-heads-scroll">
          <div ref={headsRef}>
            {tracks.map((track) => (
              <TrackHead key={track.id} track={track} label={t(`editor.tracks.${track.kind}`)} onToggle={toggle} />
            ))}
          </div>
        </div>
      </div>
      <div className="tl-body">
        <canvas ref={canvasRef} className="tl-canvas" style={{ width: size.width, height: size.height }} />
        <div className="tl-scroller" ref={scrollerRef} onScroll={onScroll} onMouseDown={onMouseDown}>
          <div style={{ width, height }} />
        </div>
      </div>
    </div>
  );
}

/** Draws one clip: color, thumbnails or waveform, transition shade, label, selection. */
function drawClip(
  m: TimelineMedia | null,
  ctx: CanvasRenderingContext2D,
  p: Project,
  track: Track,
  clip: Clip,
  view: Viewport,
  laneY: number,
  pal: Palette,
  thumbH: number,
  thumbPx: number,
  isSelected: boolean,
) {
  const x = xAtTime(view, clip.start_us);
  const w = Math.max(2, (clipLength(clip) / 1e6) * view.pxPerSecond);
  const y = laneY + CLIP_PAD;
  const h = LANE_H - CLIP_PAD * 2;
  const left = Math.max(x, -2);
  const right = Math.min(x + w, view.width + 2);
  const color = pal.tracks[track.kind] ?? "#3a5fcd";
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, y, right - left, h);
  ctx.clip();
  ctx.globalAlpha *= 0.8;
  ctx.fillStyle = color;
  ctx.fillRect(left, y, right - left, h);
  ctx.globalAlpha /= 0.8;

  const asset = clip.asset_id ? (p.assets[clip.asset_id] as AudioAsset | MediaAsset | undefined) : undefined;
  if (m && asset && PICTURE_TRACKS.has(track.kind) && (asset.kind === "image" || asset.kind === "video") && w >= 12) {
    const pic = asset as MediaAsset;
    const aspect = pic.width && pic.height ? pic.width / pic.height : 16 / 9;
    const tileW = Math.max(12, Math.round(thumbH * aspect));
    for (const tile of thumbnailTiles(clip, view, tileW)) {
      const bitmap =
        m.thumbnail(pic.path, pic.kind, tile.sourceUs, thumbPx) ?? m.anyThumbnail(pic.path, pic.kind, thumbPx);
      if (bitmap) ctx.drawImage(bitmap, tile.x, y, tileW, h);
      if (pic.kind === "image") {
        // A picture repeats its single thumbnail; ask once and fill the rest from it.
        if (!bitmap) break;
      }
    }
  } else if (m && asset?.kind === "audio" && AUDIO_TRACKS.has(track.kind) && w >= 4) {
    const wave = m.waveform(asset.path);
    if (wave) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      const mid = y + h / 2;
      const usPerPx = (1e6 / view.pxPerSecond) * (clip.speed || 1);
      const gain = clip.audio ? Math.pow(10, clip.audio.volume_db / 20) : 1;
      for (let px = Math.floor(left); px < right; px += 2) {
        const src = clip.in_us + (px - x) * usPerPx;
        const peak = Math.min(1, peakBetween(wave.peaks, wave.rate, src, src + usPerPx * 2) * gain);
        const bar = Math.max(1, peak * (h - 6));
        ctx.fillRect(px, mid - bar / 2, 1.5, bar);
      }
    }
  }

  if (clip.transition_in) {
    const tw = (clip.transition_in.duration_us / 1e6) * view.pxPerSecond;
    const gradient = ctx.createLinearGradient(x, 0, x + tw, 0);
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.55)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, tw, h);
  }

  const label = w > 40 ? clipLabel(p, clip) : "";
  if (label) {
    ctx.font = `11px ${pal.sans}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = pal.text1;
    ctx.fillText(label, Math.max(x, 0) + 5, y + 4, Math.min(w, right - Math.max(x, 0)) - 10);
  }
  // Edge between neighbouring clips.
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.fillRect(x + w - 1, y, 1, h);
  ctx.restore();
  if (isSelected) {
    ctx.strokeStyle = pal.text1;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }
}

function TrackHead({
  track,
  label,
  onToggle,
}: {
  track: Track;
  label: string;
  onToggle: (id: string, key: "muted" | "hidden" | "locked") => void;
}) {
  const { t } = useTranslation();
  const isAudio = AUDIO_TRACKS.has(track.kind);
  return (
    <div className="tl-head" style={{ height: LANE_H, width: HEAD_W }}>
      <span className="tl-color" style={{ background: `var(--track-${track.kind})` }} />
      <span className="tl-name">{track.name || label}</span>
      {isAudio ? (
        <button
          className={`btn ghost icon ${track.muted ? "on" : ""}`}
          title={t("editor.mute")}
          onClick={() => onToggle(track.id, "muted")}
        >
          {track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
      ) : (
        <button
          className={`btn ghost icon ${track.hidden ? "on" : ""}`}
          title={t("editor.hide")}
          onClick={() => onToggle(track.id, "hidden")}
        >
          {track.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      )}
      <button
        className={`btn ghost icon ${track.locked ? "on" : ""}`}
        title={t("editor.lock")}
        onClick={() => onToggle(track.id, "locked")}
      >
        {track.locked ? <Lock size={13} /> : <LockOpen size={13} />}
      </button>
    </div>
  );
}
