import { RefreshCw, Replace } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset } from "../engine/types";
import { clipsAt } from "../lib/compositor";
import { mediaState, mediaStatesVersion, mediaStateText, onMediaStates } from "../lib/mediaStatus";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";

/**
 * Over the preview: the picture under the playhead is still loading ("Loading… 40%"), or did
 * not load ("File not loaded", with Replace and Try again) — instead of a silent black frame
 * (ADR 0091).
 */
export function MediaStateOverlay({ time, onRetry }: { time: number; onRetry: (path: string) => void }) {
  const { t } = useTranslation();
  useSyncExternalStore(onMediaStates, mediaStatesVersion);
  const project = useProject((s) => s.project);
  const track = project?.timeline.tracks.find((tr) => tr.kind === "main_video");
  if (!project || !track || track.hidden) return null;
  // The clip on top at the playhead decides what is seen.
  const clip = clipsAt(track.clips, time).at(-1);
  const asset = clip ? (project.assets[clip.asset_id ?? ""] as MediaAsset | undefined) : undefined;
  if (!clip || !asset || (asset.kind !== "image" && asset.kind !== "video")) return null;
  const path = asset.proxy_path ?? asset.path;
  const state = mediaState(path);
  const text = mediaStateText(state, t);
  if (!text || !state) return null;
  const failed = state.state === "failed";
  return (
    <div className={`media-state ${failed ? "failed" : ""}`} title={failed ? state.error : undefined}>
      <span>{text}</span>
      {state.state === "loading" && state.progress !== null && (
        <span className="media-state-bar">
          <span style={{ width: `${Math.round(state.progress * 100)}%` }} />
        </span>
      )}
      {failed && (
        <span className="row">
          <button className="btn small" onClick={() => useEditor.getState().setReplacing(clip.id)}>
            <Replace size={13} /> {t("media.replace")}
          </button>
          <button className="btn small ghost" onClick={() => onRetry(path)}>
            <RefreshCw size={13} /> {t("media.retry")}
          </button>
        </span>
      )}
    </div>
  );
}
