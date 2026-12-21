import { ClipboardPaste, Copy, FileUp, FolderOpen, Search, Sparkles } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset, MediaCandidate } from "../engine/types";
import { clipScenes } from "../lib/library";
import { downloadCandidate, replaceWith } from "../lib/libraryActions";
import { useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { CandidateGrid, type Tab } from "./ReplaceDialog";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The scene's candidates right in the inspector of a picture clip: one click puts another
 * one in. Below them, the other ways to change the picture open the "Replace" dialog at
 * that tab (generate, by hand, search, library, file).
 */
export function ClipCandidates({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const client = useEngine((s) => s.client);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scenes = useMemo(() => clipScenes(project, clip), [project, clip]);
  const candidates = useMemo(() => {
    const seen = new Set<string>();
    return scenes.flatMap((s) => s.candidates).filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  }, [scenes]);
  const chosen = scenes.find((s) => s.chosen === clip.asset_id)?.chosen_candidate ?? null;

  const pick = async (c: MediaCandidate) => {
    setBusy(c.id);
    setError(null);
    try {
      const assetId = await downloadCandidate(c);
      if (!replaceWith(clip.id, assetId, c.id)) setError(t("replace.doesNotFit"));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const open = (tab: Tab | "like") => useEditor.getState().setReplacing(clip.id, tab);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  const generates = !!client?.capabilities.mediaSearch && scenes.length > 0;
  const ways: { tab: Tab | "like"; label: string; icon: ReactNode; show: boolean }[] = [
    // A new picture that keeps this one's faces, costumes and place (IP-Adapter, ADR 0043).
    { tab: "like", label: "replace.generateLike", icon: <Copy size={13} />, show: generates && asset?.kind === "image" },
    { tab: "generate", label: "replace.tabs.generate", icon: <Sparkles size={13} />, show: generates },
    { tab: "manual", label: "replace.tabs.manual", icon: <ClipboardPaste size={13} />, show: !!client?.importMedia && scenes.length > 0 },
    { tab: "search", label: "replace.tabs.search", icon: <Search size={13} />, show: !!client?.capabilities.mediaSearch },
    { tab: "library", label: "replace.tabs.library", icon: <FolderOpen size={13} />, show: true },
    { tab: "file", label: "replace.tabs.file", icon: <FileUp size={13} />, show: !!client?.importMedia },
  ];

  return (
    <div className="clip-candidates">
      <div className="inspector-subhead small">{t("replace.tabs.candidates")}</div>
      {scenes[0] && <p className="faint small clip-candidates-scene">{scenes[0].visual_description || scenes[0].text}</p>}
      {candidates.length ? (
        <div className="clip-candidates-grid">
          <CandidateGrid items={candidates} selected={chosen} busy={busy} onPick={(c) => void pick(c)} />
        </div>
      ) : (
        <p className="faint small">{t(scenes.length ? "replace.noCandidates" : "replace.noScene")}</p>
      )}
      {error && <p className="note warn small pre">{error}</p>}
      <div className="clip-candidates-ways">
        {ways
          .filter((w) => w.show)
          .map((w) => (
            <button
              key={w.tab}
              className="btn small"
              title={w.tab === "like" ? t("replace.generateLikeHint") : undefined}
              onClick={() => open(w.tab)}
            >
              {w.icon}
              {t(w.label)}
            </button>
          ))}
      </div>
    </div>
  );
}
