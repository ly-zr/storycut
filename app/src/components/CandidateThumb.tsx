import { ImageOff, Sparkles, Video } from "lucide-react";
import type { MediaAsset, MediaCandidate } from "../engine/types";
import { AssetThumb } from "./AssetThumb";

/** The picture of a found or generated candidate; a generated one comes from its file in the project (ADR 0042). */
export function CandidateThumb({ candidate }: { candidate: MediaCandidate }) {
  if (!candidate.thumb_url && candidate.path) {
    const asset = {
      id: candidate.id,
      kind: candidate.kind === "video" ? "video" : "image",
      path: candidate.path,
      proxy_path: null,
      width: candidate.width,
      height: candidate.height,
      duration_us: candidate.duration_us,
    } as MediaAsset;
    return (
      <span className="thumb">
        <AssetThumb asset={asset} />
        <span className="thumb-badge">
          <Sparkles size={10} />
        </span>
      </span>
    );
  }
  if (!candidate.thumb_url) {
    return (
      <span className="thumb">
        <ImageOff size={16} className="thumb-missing" />
      </span>
    );
  }
  return (
    <span className="thumb">
      <img src={candidate.thumb_url} alt={candidate.title} loading="lazy" referrerPolicy="no-referrer" />
      {candidate.kind === "video" && (
        <span className="thumb-badge">
          <Video size={10} />
          {candidate.duration_us ? Math.round(candidate.duration_us / 1e6) : ""}
        </span>
      )}
    </span>
  );
}
