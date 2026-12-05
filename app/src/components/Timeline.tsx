import { Eye, EyeOff, Lock, LockOpen, Volume2, VolumeX } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Track } from "../engine/types";
import { formatDuration } from "../lib/time";
import { useProject } from "../state/projectStore";

const AUDIO_TRACKS = new Set(["voice", "music", "sfx"]);
const MIN_VISIBLE_SECONDS = 600; // an empty project still shows 10 minutes

/** Stage-0 timeline: tracks, ruler and track toggles. Clip editing arrives in stage 2. */
export function Timeline({ pxPerSecond }: { pxPerSecond: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  if (!project) return null;

  const seconds = Math.max(MIN_VISIBLE_SECONDS, project.timeline.duration_us / 1e6 + 60);
  const width = Math.ceil(seconds * pxPerSecond);
  const step = tickStep(pxPerSecond);
  const ticks = Array.from({ length: Math.floor(seconds / step) + 1 }, (_, i) => i * step);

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

  return (
    <div className="timeline">
      <div className="tl-corner" />
      <div className="tl-ruler" style={{ width }}>
        {ticks.map((s) => (
          <span key={s} className="tl-tick" style={{ left: s * pxPerSecond }}>
            {formatDuration(s * 1e6)}
          </span>
        ))}
      </div>
      {project.timeline.tracks.map((track) => (
        <TrackRow key={track.id} track={track} width={width} onToggle={toggle} label={t(`editor.tracks.${track.kind}`)} />
      ))}
    </div>
  );
}

function TrackRow({
  track,
  width,
  label,
  onToggle,
}: {
  track: Track;
  width: number;
  label: string;
  onToggle: (id: string, key: "muted" | "hidden" | "locked") => void;
}) {
  const { t } = useTranslation();
  const isAudio = AUDIO_TRACKS.has(track.kind);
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
      />
    </>
  );
}

/** Seconds between ruler labels, so labels stay ~80 px apart. */
export function tickStep(pxPerSecond: number): number {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  return steps.find((s) => s * pxPerSecond >= 80) ?? 3600;
}
