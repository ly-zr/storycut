import type { TFunction } from "i18next";
import { mediaState, mediaStateText, onMediaStates } from "../lib/mediaStatus";
import { Eye, EyeOff, Lock, LockOpen, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { isPendingSuggestion } from "../motion/autoplace";
import { paramsOf } from "../motion/graphics";
import type { AudioAsset, Clip, MediaAsset, Project, Track } from "../engine/types";
import { clipEnd, clipLength } from "../lib/compositor";
import { duckFloor, duckGain, duckSettings, timelineDuck } from "../lib/ducking";
import { envelopeCorners, envelopeGain } from "../lib/envelope";
import {
  clampDelta,
  clipEdges,
  clipsInBox,
  move,
  setTrack,
  snapOffset,
  sourceLimit,
  trim,
  wordBoundaries,
  type TrimMode,
} from "../lib/edit";
import { registerDropTarget } from "../lib/assetDrag";
import { insertAsset, targetTrack } from "../lib/library";
import { insertAt } from "../lib/libraryActions";
import { peakBetween } from "../lib/peaks";
import { issueAt, type PaceIssue } from "../lib/paceMap";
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
  laneOrder,
  xAtTime,
  type Viewport,
} from "../lib/timelineView";
import { useEditor } from "../state/editor";
import { useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { graphicOf, isMotionSound } from "../motion/sound/sound";

export { tickStep } from "../lib/timelineView";

const NO_ISSUES: PaceIssue[] = [];
const AUDIO_TRACKS = new Set(["voice", "music", "sfx"]);
const PICTURE_TRACKS = new Set(["main_video", "overlay_video"]);
/** Zoom change per wheel notch with Ctrl. */
const WHEEL_ZOOM = 1.15;
/** A clip edge this close to the mouse is grabbed for trimming. */
const EDGE_PX = 6;
/** Dragged edges snap to targets this close. */
const SNAP_PX = 8;
/** The mouse must move this far before a click becomes a drag. */
const DRAG_PX = 4;
/** The pace band along the bottom of the ruler (ADR 0057), and how high a click on it reaches. */
const PACE_H = 4;
const PACE_HIT_H = 9;

/** What a drag draws over the clips: the selection band and the line of a snap. */
interface Overlay {
  /** Band corners in content coordinates (scroll included). */
  band: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Where a dragged library item would land; `ok` false when there is no room. */
  drop: { lane: number; startUs: number; lengthUs: number; ok: boolean } | null;
  snapUs: number | null;
}

interface Hit {
  clip: Clip;
  lane: number;
  edge: "start" | "end" | null;
}

/** The clip (and edge of it) under canvas point x of a lane. */
function hitTest(view: Viewport, index: TrackIndex, lane: number, x: number): Hit | null {
  const t = timeAtX(view, x);
  const tol = (EDGE_PX / view.pxPerSecond) * 1e6;
  let best: Hit | null = null;
  let bestDist = EDGE_PX + 0.01;
  for (const clip of index.visible(t - tol, t + tol)) {
    const left = xAtTime(view, clip.start_us);
    const right = xAtTime(view, clipEnd(clip));
    // Tiny clips are grabbed by their body.
    if (right - left < EDGE_PX * 3) continue;
    for (const [edge, ex] of [["start", left], ["end", right]] as const) {
      // At a joint the mouse picks the clip on its side.
      const inside = edge === "start" ? x >= ex - 1 : x <= ex + 1;
      const d = Math.abs(x - ex) + (inside ? 0 : 0.005);
      if (d < bestDist) {
        bestDist = d;
        best = { clip, lane, edge };
      }
    }
  }
  if (best) return best;
  const clip = index.at(t);
  return clip ? { clip, lane, edge: null } : null;
}

/** Follows the mouse until the button is released. */
function dragWith(onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void): void {
  const up = (e: MouseEvent) => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", up);
    onUp(e);
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", up);
}

interface Palette {
  bg0: string;
  bg1: string;
  border: string;
  text1: string;
  text2: string;
  text3: string;
  marker: string;
  playhead: string;
  pace: Record<PaceIssue["kind"], string>;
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
    pace: {
      no_hook: v("--accent", "#2f6feb"),
      long_shot: v("--warning", "#d9a13b"),
      dense_speech: v("--danger", "#d9534f"),
      silence: v("--danger", "#d9534f"),
      no_accents: v("--track-graphics", "#7a5bd6"),
    },
    mono: v("--font-mono", "monospace"),
    sans: css.fontFamily || "sans-serif",
    tracks: Object.fromEntries(kinds.map((k) => [k, v(`--track-${k}`, "#3a5fcd")])),
  };
}

/** Text drawn on a clip: the words of a voice fragment, or a graphics or subtitle text. */
function clipLabel(project: Project, clip: Clip): string {
  const text = clip.params?.text;
  if (typeof text === "string") return text;
  if (isMotionSound(clip)) {
    const graphic = graphicOf(project.timeline, clip);
    return graphic ? `♪ ${clipLabel(project, graphic)}` : "♪";
  }
  if (clip.template_id) return Object.values(paramsOf(clip)).filter(Boolean).join(" · ");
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
  onClipMenu,
  pace,
  onPaceIssue,
}: {
  pxPerSecond: number;
  /** Problems of the pace map, drawn as a band along the ruler (ADR 0057). */
  pace?: PaceIssue[];
  /** A click on a problem of the band: where to show it. */
  onPaceIssue?: (issue: PaceIssue, clientX: number, clientY: number) => void;
  onZoom?: (pxPerSecond: number) => void;
  /** Right click on a clip (it is selected first): where to show the clip's menu. */
  onClipMenu?: (clipId: string, clientX: number, clientY: number) => void;
}) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  const edit = useProject((s) => s.edit);
  const selected = useEditor((s) => s.selected);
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
  const overlay = useRef<Overlay>({ band: null, snapUs: null, drop: null });

  const projectTracks = project?.timeline.tracks;
  // Lanes in display order (laneOrder): every lane index below is an index of `tracks`.
  const tracks = useMemo(() => laneOrder(projectTracks ?? []), [projectTracks]);
  const indexes = useMemo(() => tracks.map((tr) => new TrackIndex(tr.clips)), [tracks]);
  const width = contentWidth(project?.timeline.duration_us ?? 0, pxPerSecond);
  const height = RULER_H + LANE_H * tracks.length;

  const issues = pace ?? NO_ISSUES;
  const state = useRef({ project, lanes: tracks, indexes, pxPerSecond, selected, time, size, issues, onPaceIssue });
  state.current = { project, lanes: tracks, indexes, pxPerSecond, selected, time, size, issues, onPaceIssue };

  const tRef = useRef(t);
  tRef.current = t;
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const { project: p, lanes, indexes: idx, pxPerSecond: pps, selected: sel, time: now, size: box, issues: problems } = state.current;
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

    lanes.forEach((track, i) => {
      const y = RULER_H + i * LANE_H - view.scrollTop;
      if (y + LANE_H < RULER_H || y > box.height) return;
      ctx.fillStyle = pal.border;
      ctx.fillRect(0, y + LANE_H - 1, box.width, 1);
      ctx.globalAlpha = track.muted || track.hidden ? 0.45 : 1;
      for (const clip of idx[i]!.visible(from, to)) drawClip(media.current, ctx, p, track, clip, view, y, pal, thumbH, thumbPx, sel.has(clip.id), tRef.current);
      ctx.globalAlpha = 1;
    });

    // The selection band and the snap line of a drag.
    const { band, snapUs, drop } = overlay.current;
    if (drop) {
      const dx = xAtTime(view, drop.startUs);
      const dy = RULER_H + drop.lane * LANE_H - view.scrollTop + CLIP_PAD;
      const dw = Math.max(4, (drop.lengthUs / 1e6) * view.pxPerSecond);
      ctx.fillStyle = drop.ok ? "rgba(120, 160, 255, 0.35)" : "rgba(217, 83, 79, 0.35)";
      ctx.strokeStyle = drop.ok ? "rgba(120, 160, 255, 0.9)" : "rgba(217, 83, 79, 0.9)";
      ctx.lineWidth = 1;
      ctx.fillRect(dx, dy, dw, LANE_H - CLIP_PAD * 2);
      ctx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, LANE_H - CLIP_PAD * 2 - 1);
    }
    if (band) {
      const bx = Math.min(band.x0, band.x1) - view.scrollLeft;
      const by = Math.min(band.y0, band.y1) - view.scrollTop;
      ctx.fillStyle = "rgba(120, 160, 255, 0.12)";
      ctx.strokeStyle = "rgba(120, 160, 255, 0.8)";
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, Math.abs(band.x1 - band.x0), Math.abs(band.y1 - band.y0));
      ctx.strokeRect(bx + 0.5, by + 0.5, Math.abs(band.x1 - band.x0), Math.abs(band.y1 - band.y0));
    }
    if (snapUs !== null) {
      const sx = Math.round(xAtTime(view, snapUs)) + 0.5;
      ctx.fillStyle = pal.marker;
      ctx.fillRect(sx, RULER_H, 1, box.height - RULER_H);
    }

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

    // The pace band: problems of the pace map, shorter ones over longer ones.
    const byLength = [...problems].sort((a, b) => b.end_us - b.start_us - (a.end_us - a.start_us));
    ctx.globalAlpha = 0.85;
    for (const issue of byLength) {
      const x0 = Math.max(0, xAtTime(view, issue.start_us));
      const x1 = Math.min(box.width, xAtTime(view, issue.end_us));
      if (x1 < 0 || x0 > box.width) continue;
      ctx.fillStyle = pal.pace[issue.kind];
      ctx.fillRect(x0, RULER_H - 1 - PACE_H, Math.max(2, x1 - x0), PACE_H);
    }
    ctx.globalAlpha = 1;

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

  useEffect(invalidate, [project, pxPerSecond, selected, time, issues, invalidate]);
  // Media loading in the preview shows on its clips.
  useEffect(() => onMediaStates(invalidate), [invalidate]);

  // While playing, the view pages along with the playhead; a jump out of view (a problem of
  // the pace map, a marker) brings the playhead into view.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const x = (time / 1e6) * pxPerSecond - scroller.scrollLeft;
    const away = playing ? x < 0 || x > scroller.clientWidth - 40 : x < 0 || x > scroller.clientWidth;
    if (away) scroller.scrollLeft = Math.max(0, (time / 1e6) * pxPerSecond - 80);
  }, [time, playing, pxPerSecond]);

  // Wheel: Ctrl zooms around the mouse, Shift scrolls time, plain wheel scrolls the tracks.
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
      } else if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        scroller.scrollLeft += e.deltaY;
      }
      // A plain wheel scrolls the lanes up and down natively; a touchpad still scrolls sideways.
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [onZoom]);

  // Library items dragged onto the lanes (ADR 0015): a shade shows where they would land.
  useEffect(() => {
    const plan = (asset: Parameters<typeof insertAt>[0], clientX: number, clientY: number) => {
      const scroller = scrollerRef.current;
      const p = state.current.project;
      if (!scroller || !p) return null;
      const rect = scroller.getBoundingClientRect();
      const view = viewOf(scroller);
      const lane = laneAtY(view, clientY - rect.top, p.timeline.tracks.length);
      const lanes = state.current.lanes;
      const track = targetTrack(p.timeline, asset.kind, lane !== null && lane >= 0 ? lanes[lane]!.id : null);
      if (!track) return null;
      let at = Math.max(0, timeAtX(view, clientX - rect.left));
      at += snapOffset([at], snapTargets(p, new Set()), (SNAP_PX / view.pxPerSecond) * 1e6);
      const result = insertAsset(p.timeline, track.id, asset, at, () => "drop", p.settings.resolution);
      const placed = result?.timeline.tracks.find((tr) => tr.id === track.id)?.clips.find((c) => c.id === "drop");
      const nominal = asset.kind === "image" ? 5_000_000 : (asset.duration_us ?? 5_000_000);
      return {
        trackId: track.id,
        at,
        shade: {
          lane: lanes.findIndex((tr) => tr.id === track.id),
          startUs: placed?.start_us ?? at,
          lengthUs: placed ? clipLength(placed) : nominal,
          ok: !!placed,
        },
      };
    };
    return registerDropTarget({
      contains: (x, y) => {
        const r = scrollerRef.current?.getBoundingClientRect();
        return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      },
      hover: (asset, x, y) => {
        overlay.current.drop = plan(asset, x, y)?.shade ?? null;
        invalidate();
      },
      leave: () => {
        overlay.current.drop = null;
        invalidate();
      },
      drop: (asset, x, y) => {
        const target = plan(asset, x, y);
        overlay.current.drop = null;
        invalidate();
        if (target?.shade.ok) insertAt(asset, target.trackId, target.at);
      },
    });
    // viewOf and snapTargets only read refs.
  }, [invalidate]);

  /** Right click on a clip selects it and asks for its menu. */
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const scroller = scrollerRef.current!;
    const rect = scroller.getBoundingClientRect();
    const lane = laneAtY(viewOf(scroller), e.clientY - rect.top, state.current.indexes.length);
    if (lane === null || lane < 0) return;
    const hit = hitTest(viewOf(scroller), state.current.indexes[lane]!, lane, e.clientX - rect.left);
    if (!hit) return;
    const { selected: now, select } = useEditor.getState();
    if (!now.has(hit.clip.id)) select([hit.clip.id]);
    onClipMenu?.(hit.clip.id, e.clientX, e.clientY);
  };

  const onScroll = () => {
    const scroller = scrollerRef.current!;
    scroll.current = { left: scroller.scrollLeft, top: scroller.scrollTop };
    if (headsRef.current) headsRef.current.style.transform = `translateY(${-scroller.scrollTop}px)`;
    invalidate();
  };

  const viewOf = (scroller: HTMLDivElement): Viewport => ({
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
    width: scroller.clientWidth,
    height: scroller.clientHeight,
    pxPerSecond: state.current.pxPerSecond,
  });

  /** Where a drag may snap: clip edges, the playhead, markers and the words of the voice. */
  const snapTargets = (p: Project, except: ReadonlySet<string>): number[] => [
    ...clipEdges(p.timeline, except),
    usePlayhead.getState().time_us,
    ...p.timeline.markers.map((m) => m.at_us),
    ...wordBoundaries(p),
  ];

  const onMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current!;
    const rect = scroller.getBoundingClientRect();
    // Clicks on the scrollbars are not timeline clicks.
    if (e.clientX - rect.left > scroller.clientWidth || e.clientY - rect.top > scroller.clientHeight) return;
    if (e.button !== 0) return;
    // A field being edited in the inspector commits now, to the clips it was showing.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const p = state.current.project;
    if (!p) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const lane = laneAtY(viewOf(scroller), y, state.current.indexes.length);
    if (lane === -1) {
      e.preventDefault();
      // The pace band: the problem under the mouse.
      const report = state.current.onPaceIssue;
      if (report && y >= RULER_H - PACE_HIT_H) {
        const issue = issueAt(state.current.issues, timeAtX(viewOf(scroller), x));
        if (issue) {
          report(issue, e.clientX, e.clientY + 8);
          return;
        }
      }
      // The ruler: seek, and keep seeking while the mouse is dragged.
      const { seek, setPlaying } = usePlayhead.getState();
      setPlaying(false);
      useEditor.getState().setShuttle(0);
      const seekAt = (clientX: number) => seek(Math.max(0, timeAtX(viewOf(scroller), clientX - rect.left)));
      seekAt(e.clientX);
      dragWith(
        (ev) => seekAt(ev.clientX),
        () => undefined,
      );
      return;
    }
    e.preventDefault();
    const { select } = useEditor.getState();
    const hit = lane === null ? null : hitTest(viewOf(scroller), state.current.indexes[lane]!, lane, x);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const lanes = state.current.lanes;
    if (!hit || lanes[hit.lane]!.locked) {
      startBand(scroller, rect, x, y, additive);
      return;
    }
    const pps = state.current.pxPerSecond;
    const { beginGesture, gesture, endGesture } = useProject.getState();
    const limit = sourceLimit(p.assets);
    const x0 = e.clientX;
    const y0 = e.clientY;
    let started = false;
    let targets: number[] = [];

    if (hit.edge) {
      // Trimming: plain, Shift = ripple, Alt = roll.
      const mode: TrimMode = e.altKey ? "roll" : e.shiftKey ? "ripple" : "trim";
      const clip = hit.clip;
      select([clip.id]);
      const edgeUs = hit.edge === "start" ? clip.start_us : clipEnd(clip);
      dragWith(
        (ev) => {
          if (!started) {
            if (Math.abs(ev.clientX - x0) < DRAG_PX) return;
            started = true;
            beginGesture();
            targets = snapTargets(p, new Set([clip.id]));
          }
          let dt = ((ev.clientX - x0) / pps) * 1e6;
          const snap = snapOffset([edgeUs + dt], targets, (SNAP_PX / pps) * 1e6);
          dt += snap;
          overlay.current.snapUs = snap ? edgeUs + dt : null;
          gesture((base) => clampDelta(dt, (d) => trim(base, clip.id, hit.edge!, d, mode, limit))?.result ?? null);
          invalidate();
        },
        () => {
          overlay.current.snapUs = null;
          if (started) endGesture(`history.${mode}`);
          invalidate();
        },
      );
      return;
    }

    // A clip: select it (Shift adds, Ctrl toggles) and drag the selection.
    const id = hit.clip.id;
    const wasSelected = useEditor.getState().selected.has(id);
    if (e.ctrlKey || e.metaKey) select([id], "toggle");
    else if (e.shiftKey) select([id], "add");
    else if (!wasSelected) select([id]);
    const ids = useEditor.getState().selected;
    if (!ids.has(id)) return;
    const moving = p.timeline.tracks.flatMap((tr) => tr.clips.filter((c) => ids.has(c.id)));
    const edges = moving.flatMap((c) => [c.start_us, clipEnd(c)]);
    dragWith(
      (ev) => {
        if (!started) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_PX) return;
          started = true;
          beginGesture();
          targets = snapTargets(p, ids);
        }
        let dt = ((ev.clientX - x0) / pps) * 1e6;
        const now = laneAtY(viewOf(scroller), ev.clientY - rect.top, state.current.indexes.length);
        // Lanes are shown in another order than the project keeps: move by project tracks.
        const trackAt = (lane: number) => p.timeline.tracks.findIndex((tr) => tr.id === lanes[lane]!.id);
        const laneDelta = now !== null && now >= 0 ? trackAt(now) - trackAt(hit.lane) : 0;
        const snap = snapOffset(edges.map((v) => v + dt), targets, (SNAP_PX / pps) * 1e6);
        dt += snap;
        overlay.current.snapUs = snap ? (edges.map((v) => v + dt).find((v) => targets.some((t) => Math.abs(t - v) < 2)) ?? null) : null;
        gesture((base) => clampDelta(dt, (d) => move(base, ids, d, laneDelta))?.result ?? null);
        invalidate();
      },
      () => {
        overlay.current.snapUs = null;
        if (started) endGesture("history.move");
        // A click on one clip of a multiple selection selects only it.
        else if (wasSelected && !additive && ids.size > 1) select([id]);
        invalidate();
      },
    );
  };

  /** Rubber-band selection from an empty place of the lanes. */
  const startBand = (scroller: HTMLDivElement, rect: DOMRect, x: number, y: number, additive: boolean) => {
    const { select, selected: before } = useEditor.getState();
    const keep = additive ? [...before] : [];
    const ox = x + scroller.scrollLeft;
    const oy = y + scroller.scrollTop;
    let moved = false;
    dragWith(
      (ev) => {
        const cx = ev.clientX - rect.left + scroller.scrollLeft;
        const cy = ev.clientY - rect.top + scroller.scrollTop;
        if (!moved && Math.hypot(cx - ox, cy - oy) < DRAG_PX) return;
        moved = true;
        overlay.current.band = { x0: ox, y0: oy, x1: cx, y1: cy };
        const pps = state.current.pxPerSecond;
        const laneOf = (yc: number) => Math.floor((yc - RULER_H) / LANE_H);
        const p = state.current.project!;
        const found = clipsInBox(
          { ...p.timeline, tracks: state.current.lanes },
          (Math.min(ox, cx) / pps) * 1e6,
          (Math.max(ox, cx) / pps) * 1e6,
          laneOf(Math.min(oy, cy)),
          laneOf(Math.max(oy, cy)),
        );
        select([...keep, ...found]);
        invalidate();
      },
      () => {
        overlay.current.band = null;
        if (!moved && !additive) select([]);
        invalidate();
      },
    );
  };

  /** The cursor shows when an edge can be trimmed. */
  const onHover = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.buttons) return;
    const scroller = scrollerRef.current!;
    const rect = scroller.getBoundingClientRect();
    const view = viewOf(scroller);
    const lane = laneAtY(view, e.clientY - rect.top, state.current.indexes.length);
    const p = state.current.project;
    let cursor = "default";
    if (lane !== null && lane >= 0 && p && !state.current.lanes[lane]!.locked) {
      const hit = hitTest(view, state.current.indexes[lane]!, lane, e.clientX - rect.left);
      if (hit?.edge) cursor = "ew-resize";
    }
    if (scroller.style.cursor !== cursor) scroller.style.cursor = cursor;
  };

  const setVolume = (trackId: string, volume_db: number) =>
    edit("history.volume", (tl) => setTrack(tl, trackId, { volume_db }));

  const toggle = (trackId: string, key: "muted" | "hidden" | "locked" | "solo") =>
    edit(`history.${key}`, (tl) => {
      const track = tl.tracks.find((tr) => tr.id === trackId);
      return track ? setTrack(tl, trackId, { [key]: !(track[key] ?? false) }) : null;
    });

  if (!project) return null;

  return (
    <div className="timeline">
      <div className="tl-heads">
        <div className="tl-corner" />
        <div className="tl-heads-scroll">
          <div ref={headsRef}>
            {tracks.map((track) => (
              <TrackHead key={track.id} track={track} label={t(track.params?.ambience === true ? "editor.tracks.ambience" : track.params?.atmosphere === true ? "editor.tracks.atmosphere" : track.params?.spots === true ? "editor.tracks.spots" : `editor.tracks.${track.kind}`)} onToggle={toggle} onVolume={setVolume} />
            ))}
          </div>
        </div>
      </div>
      <div className="tl-body">
        <canvas ref={canvasRef} className="tl-canvas" style={{ width: size.width, height: size.height }} />
        <div className="tl-scroller" ref={scrollerRef} onScroll={onScroll} onMouseDown={onMouseDown} onMouseMove={onHover} onContextMenu={onContextMenu}>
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
  t: TFunction,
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
      // A clip that ducks shows its waveform lowered under the voice (ADR 0032).
      const floor = clip.audio?.ducking ? duckFloor(duckSettings(track)) : 1;
      const duck = floor < 1 ? timelineDuck(p.timeline) : null;
      // And with its volume envelope: swells and silences (ADR 0034).
      const shape = envelopeCorners(clip.audio?.envelope, clip.in_us, clip.speed || 1);
      for (let px = Math.floor(left); px < right; px += 2) {
        const src = clip.in_us + (px - x) * usPerPx;
        const local = ((px - x) * 1e6) / view.pxPerSecond;
        const ducked = duck ? duckGain(duck, floor, clip.start_us + local) : 1;
        const shaped = shape.length ? envelopeGain(shape, local) : 1;
        const peak = Math.min(1, peakBetween(wave.peaks, wave.rate, src, src + usPerPx * 2) * gain * ducked * shaped);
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
  // A picture still loading or not loaded says so on its clip (ADR 0091).
  if (asset && PICTURE_TRACKS.has(track.kind) && (asset.kind === "image" || asset.kind === "video") && w > 40) {
    const pic = asset as MediaAsset;
    const state = mediaState(pic.proxy_path ?? pic.path) ?? mediaState(pic.path);
    const text = mediaStateText(state, t);
    if (text && state) {
      const failed = state.state === "failed";
      if (failed) {
        ctx.fillStyle = "rgba(120, 20, 20, 0.45)";
        ctx.fillRect(left, y, right - left, h);
      }
      ctx.font = `10px ${pal.sans}`;
      ctx.textBaseline = "bottom";
      ctx.fillStyle = failed ? "#ffb4a8" : pal.text1;
      ctx.fillText(text, Math.max(x, 0) + 5, y + h - 3, Math.min(w, right - Math.max(x, 0)) - 10);
    }
  }
  // Edge between neighbouring clips.
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.fillRect(x + w - 1, y, 1, h);
  ctx.restore();
  if (isSelected) {
    ctx.strokeStyle = pal.text1;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  } else if (isPendingSuggestion(clip)) {
    // A suggested graphic not accepted yet (ADR 0031).
    ctx.save();
    ctx.strokeStyle = pal.text1;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    ctx.restore();
  }
}

function TrackHead({
  track,
  label,
  onToggle,
  onVolume,
}: {
  track: Track;
  label: string;
  onToggle: (id: string, key: "muted" | "hidden" | "locked" | "solo") => void;
  onVolume: (id: string, volumeDb: number) => void;
}) {
  const { t } = useTranslation();
  const isAudio = AUDIO_TRACKS.has(track.kind);
  const saved = track.volume_db ?? 0;
  // The slider moves freely and commits one undo step when released.
  const [draft, setDraft] = useState<number | null>(null);
  const volume = draft ?? saved;
  const commit = () => {
    if (draft !== null && draft !== saved) onVolume(track.id, draft);
    setDraft(null);
  };
  return (
    <div className="tl-head" style={{ height: LANE_H, width: HEAD_W }}>
      <span className="tl-color" style={{ background: `var(--track-${track.kind})` }} />
      <span className="tl-name-box">
        <span className="tl-name">{track.name || label}</span>
        {isAudio && (
          <input
            className="tl-volume"
            type="range"
            min={-30}
            max={12}
            step={1}
            value={volume}
            title={t("editor.trackVolume", { db: volume > 0 ? `+${volume}` : `${volume}` })}
            onChange={(e) => setDraft(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            onDoubleClick={() => onVolume(track.id, 0)}
          />
        )}
      </span>
      {isAudio && (
        <button
          className={`btn ghost icon solo ${track.solo ? "on" : ""}`}
          title={t("editor.solo")}
          onClick={() => onToggle(track.id, "solo")}
        >
          S
        </button>
      )}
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
