import { Eye, EyeOff, Lock, LockOpen, Volume2, VolumeX } from "lucide-react";
import { useCallback, useRef, useState, type MouseEvent, type UIEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, Marker, Track } from "../engine/types";
import { clipLength } from "../lib/compositor";
import { formatDuration } from "../lib/time";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

const AUDIO_TRACKS = new Set(["voice", "music", "sfx"]);
const MIN_VISIBLE_SECONDS = 600; // an empty project still shows 10 minutes
const HEAD_W = 180;
const RULER_H = 26;
const LANE_H = 40;
/** Clips this far outside the visible area are still drawn, so scrolling shows no gaps. */
const OVERSCAN_PX = 400;

/**
 * Timeline: tracks, ruler with chapter markers, clips and the playhead. Only clips in view
 * are rendered, so 700-scene projects scroll smoothly. Clip editing arrives in stage 2.
 */
export function Timeline({
  pxPerSecond,
  selected,
  onSelect,
}: {
  pxPerSecond: number;
  selected?: string | null;
  onSelect?: (clip: Clip | null) => void;
}) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  const time = usePlayhead((s) => s.time_us);
  const [view, setView] = useState({ left: 0, width: 2000 });
  const frame = useRef(0);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setView({ left: el.scrollLeft, width: el.clientWidth }));
  }, []);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (el) setView({ left: el.scrollLeft, width: el.clientWidth });
  }, []);

  if (!project) return null;

  const seconds = Math.max(MIN_VISIBLE_SECONDS, project.timeline.duration_us / 1e6 + 60);
  const width = Math.ceil(seconds * pxPerSecond);
  const step = tickStep(pxPerSecond);
  const firstTick = Math.max(0, Math.floor((view.left - OVERSCAN_PX) / pxPerSecond / step) * step);
  const lastTick = Math.min(seconds, (view.left + view.width + OVERSCAN_PX) / pxPerSecond);
  const ticks: number[] = [];
  for (let s = firstTick; s <= lastTick; s += step) ticks.push(s);
  const range: [number, number] = [
    ((view.left - HEAD_W - OVERSCAN_PX) / pxPerSecond) * 1e6,
    ((view.left + view.width + OVERSCAN_PX) / pxPerSecond) * 1e6,
  ];

  const toggle = (trackId: string, key: "muted" | "hidden" | "locked") =>
    update((p) => ({
      ...p,
      timeline: {
        ...p.timeline,
        tracks: p.timeline.tracks.map((tr) =>
          tr.id === trackId ? { ...tr, [key]: !tr[key] } : tr,
        ),
      },
    }));

  const seekTo = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    usePlayhead.getState().setPlaying(false);
    usePlayhead.getState().seek(((e.clientX - rect.left) / pxPerSecond) * 1e6);
  };

  const height = RULER_H + LANE_H * project.timeline.tracks.length;

  return (
    <div className="timeline" onScroll={onScroll} ref={measure}>
      <div className="tl-corner" />
      <div className="tl-ruler" style={{ width }} onMouseDown={seekTo}>
        {ticks.map((s) => (
          <span key={s} className="tl-tick" style={{ left: s * pxPerSecond }}>
            {formatDuration(s * 1e6)}
          </span>
        ))}
        {project.timeline.markers.map((m) => (
          <MarkerFlag key={m.id} marker={m} pxPerSecond={pxPerSecond} />
        ))}
      </div>
      {project.timeline.tracks.map((track) => (
        <TrackRow
          key={track.id}
          track={track}
          width={width}
          pxPerSecond={pxPerSecond}
          range={range}
          selected={selected ?? null}
          onSelect={onSelect}
          onToggle={toggle}
          label={t(`editor.tracks.${track.kind}`)}
        />
      ))}
      <div className="tl-playhead" style={{ left: HEAD_W + (time / 1e6) * pxPerSecond, height }} />
    </div>
  );
}

function MarkerFlag({ marker, pxPerSecond }: { marker: Marker; pxPerSecond: number }) {
  return (
    <span className={`tl-marker ${marker.kind}`} style={{ left: (marker.at_us / 1e6) * pxPerSecond }} title={marker.label}>
      {marker.label}
    </span>
  );
}

function TrackRow({
  track,
  width,
  pxPerSecond,
  range,
  selected,
  label,
  onSelect,
  onToggle,
}: {
  track: Track;
  width: number;
  pxPerSecond: number;
  range: [number, number];
  selected: string | null;
  label: string;
  onSelect?: (clip: Clip | null) => void;
  onToggle: (id: string, key: "muted" | "hidden" | "locked") => void;
}) {
  const { t } = useTranslation();
  const isAudio = AUDIO_TRACKS.has(track.kind);
  const visible = track.clips.filter((c) => c.start_us + clipLength(c) >= range[0] && c.start_us <= range[1]);
  return (
    <>
      <div className="tl-head">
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
      <div
        className={`tl-lane ${track.muted || track.hidden ? "dimmed" : ""}`}
        style={{ width }}
        onMouseDown={(e) => e.target === e.currentTarget && onSelect?.(null)}
      >
        {visible.map((clip) => (
          <div
            key={clip.id}
            className={`tl-clip ${clip.id === selected ? "selected" : ""}`}
            style={{
              left: (clip.start_us / 1e6) * pxPerSecond,
              width: Math.max(2, (clipLength(clip) / 1e6) * pxPerSecond),
              background: `var(--track-${track.kind})`,
            }}
            onMouseDown={() => onSelect?.(clip)}
          >
            {clip.transition_in && (
              <span className="tl-transition" style={{ width: (clip.transition_in.duration_us / 1e6) * pxPerSecond }} />
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** Seconds between ruler labels, so labels stay ~80 px apart. */
export function tickStep(pxPerSecond: number): number {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  return steps.find((s) => s * pxPerSecond >= 80) ?? 3600;
}
