import { FileUp, Loader2, Search, Sparkles, Video } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset, MediaCandidate } from "../engine/types";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { clipScenes, fileName, IMPORT_TYPES, libraryAssets, replaceable } from "../lib/library";
import { assetFor, canGenerate, generateRequests, patchScenes, withGenerated } from "../lib/storyboard";
import { downloadCandidate, importFiles, replaceWith } from "../lib/libraryActions";
import { pickMediaFiles } from "../lib/platform";
import { formatDuration } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { CandidateThumb } from "./CandidateThumb";
import { Modal } from "./Modal";

type Tab = "candidates" | "search" | "library" | "file";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Replace": another picture for a clip, from its scene's candidates, a search, the library or a file (ADR 0015). */
export function ReplaceDialog({ clipId }: { clipId: string }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const close = () => useEditor.getState().setReplacing(null);
  const target = replaceable(project, clipId);
  const scenes = useMemo(() => (target ? clipScenes(project, target.clip) : []), [project, target]);
  const candidates = useMemo(() => {
    const seen = new Set<string>();
    return scenes.flatMap((s) => s.candidates).filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  }, [scenes]);
  const searchable = !!client?.capabilities.mediaSearch;
  const [tab, setTab] = useState<Tab>(candidates.length ? "candidates" : searchable ? "search" : "library");
  const [query, setQuery] = useState(scenes[0]?.search_queries[0] ?? "");
  const [found, setFound] = useState<MediaCandidate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canPaint, setCanPaint] = useState(false);

  useEffect(() => {
    if (!client?.capabilities.mediaSearch) return;
    // An image generator is enabled (ComfyUI, ADR 0042): the dialog can make a new picture.
    client.providers().then(
      (s) => setCanPaint((s.settings.image ?? []).some((e) => e.enabled && s.providers.some((p) => p.id === e.id))),
      () => setCanPaint(false),
    );
  }, [client]);

  if (!target) return null;
  const current = target.clip.asset_id;
  const chosenCandidate = scenes.find((s) => s.chosen === current)?.chosen_candidate ?? null;

  const attempt = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const put = (assetId: string, candidateId: string | null) => {
    if (replaceWith(clipId, assetId, candidateId)) close();
    else setError(t("replace.doesNotFit"));
  };

  const pickCandidate = (c: MediaCandidate) => attempt(c.id, async () => put(await downloadCandidate(c), c.id));

  const paintScene = scenes.find(canGenerate);
  // The clip's picture can steer a new one (IP-Adapter, ADR 0043): the same face, place, look.
  const currentAsset = current ? (project.assets[current] as MediaAsset | undefined) : undefined;
  const reference = currentAsset?.kind === "image" ? currentAsset.path : undefined;
  const generate = (like?: string) =>
    attempt(like ? "generateLike" : "generate", async () => {
      const request = generateRequests([paintScene!], directory, like)[0]!;
      const job = await submitProjectJob("image.generate", request.params);
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      type Made = { candidates: MediaCandidate[]; chosen: Parameters<typeof assetFor>[2] | null; error: string | null };
      const item = ((done.result?.items as Made[] | undefined) ?? [])[0];
      const made = item?.candidates[0];
      if (!made || !item?.chosen) throw new Error(item?.error || t("replace.nothingMade"));
      let assetId = "";
      useProject.getState().update((p) => {
        const assets: Record<string, unknown> = { ...p.assets };
        assetId = assetFor(assets, made, item.chosen!);
        return { ...patchScenes(p, [paintScene!.id], (s) => ({ ...s, candidates: withGenerated(s, made) })), assets };
      });
      put(assetId, made.id);
    });

  const search = () =>
    attempt("search", async () => {
      const scene = scenes[0];
      const job = await submitProjectJob("media.search", {
        directory,
        download: false,
        per_scene: 12,
        scenes: [{ id: scene?.id ?? "replace", queries: [query.trim()], shot_type: scene?.shot_type ?? "archive_photo", avoid: [] }],
      });
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const item = ((done.result?.items as { candidates: MediaCandidate[]; error: string | null }[] | undefined) ?? [])[0];
      if (item?.error && !item.candidates.length) throw new Error(item.error);
      setFound(item?.candidates ?? []);
    });

  const pickFile = () =>
    attempt("file", async () => {
      const files = await pickMediaFiles(t("library.importTitle"), t("library.fileTypes"), [...IMPORT_TYPES.image, ...IMPORT_TYPES.video]);
      if (!files.length) return;
      const { assetIds, failed } = await importFiles(files.slice(0, 1));
      if (!assetIds.length) throw new Error(failed.map((f) => `${f.name}: ${f.error}`).join("\n") || t("replace.nothingImported"));
      put(assetIds[0]!, null);
    });

  const visuals = libraryAssets(project).filter((a): a is MediaAsset => a.kind !== "audio");
  const tabs: Tab[] = ["candidates", ...(searchable ? (["search"] as Tab[]) : []), "library", ...(client?.importMedia ? (["file"] as Tab[]) : [])];

  return (
    <Modal title={t("replace.title")} onClose={close} wide>
      <div className="replace">
        <div className="tabs">
          {tabs.map((id) => (
            <button key={id} className={`tab ${tab === id ? "active" : ""}`} onClick={() => setTab(id)}>
              {t(`replace.tabs.${id}`)}
            </button>
          ))}
        </div>
        {scenes[0] && <p className="faint small replace-scene">{scenes[0].visual_description || scenes[0].text}</p>}

        {tab === "candidates" && canPaint && paintScene && (
          <div className="row">
            <button className="btn" disabled={!!busy} title={paintScene.image_prompt} onClick={() => void generate()}>
              {busy === "generate" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
              {t("replace.generate")}
            </button>
            {reference && (
              <button className="btn" disabled={!!busy} title={t("replace.generateLikeHint")} onClick={() => void generate(reference)}>
                {busy === "generateLike" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                {t("replace.generateLike")}
              </button>
            )}
            <span className="faint small">{t("replace.generateHint")}</span>
          </div>
        )}
        {tab === "candidates" &&
          (candidates.length ? (
            <CandidateGrid items={candidates} selected={chosenCandidate} busy={busy} onPick={(c) => void pickCandidate(c)} />
          ) : (
            <p className="note">{t(scenes.length ? "replace.noCandidates" : "replace.noScene")}</p>
          ))}

        {tab === "search" && (
          <>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim()) void search();
              }}
            >
              <input className="input grow" autoFocus placeholder={t("visuals.ownQuery")} value={query} onChange={(e) => setQuery(e.target.value)} />
              <button className="btn primary" type="submit" disabled={!!busy || !query.trim()}>
                {busy === "search" ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
                {t("visuals.search")}
              </button>
            </form>
            <p className="faint small">{t("replace.searchHint")}</p>
            {found && (found.length ? <CandidateGrid items={found} selected={chosenCandidate} busy={busy} onPick={(c) => void pickCandidate(c)} /> : <p className="note">{t("library.nothing")}</p>)}
          </>
        )}

        {tab === "library" &&
          (visuals.length ? (
            <div className="replace-grid">
              {visuals.map((asset) => (
                <button
                  key={asset.id}
                  className={`candidate ${asset.id === current ? "selected" : ""}`}
                  disabled={!!busy || asset.id === current}
                  title={fileName(asset.path)}
                  onClick={() => put(asset.id, null)}
                >
                  <AssetThumb asset={asset} />
                  {asset.kind === "video" && (
                    <span className="thumb-badge">
                      <Video size={10} />
                      {asset.duration_us ? formatDuration(asset.duration_us) : ""}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <p className="note">{t("library.nothing")}</p>
          ))}

        {tab === "file" && (
          <div className="column">
            <p className="small">{t("replace.fileHint")}</p>
            <div className="row">
              <button className="btn primary" disabled={!!busy} onClick={() => void pickFile()}>
                {busy === "file" ? <Loader2 size={14} className="spin" /> : <FileUp size={14} />}
                {t("replace.chooseFile")}
              </button>
            </div>
            <p className="faint small">{t("replace.ownLicense")}</p>
          </div>
        )}

        {error && <p className="note warn small pre">{error}</p>}
      </div>
    </Modal>
  );
}

function CandidateGrid({
  items,
  selected,
  busy,
  onPick,
}: {
  items: MediaCandidate[];
  selected: string | null;
  busy: string | null;
  onPick: (c: MediaCandidate) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="replace-grid">
      {items.map((c) => (
        <button
          key={c.id}
          className={`candidate ${c.id === selected ? "selected" : ""}`}
          disabled={!!busy || c.id === selected}
          title={[c.title, c.author, c.license, `${c.width}×${c.height}`, t(`visuals.providers.${c.provider}`, { defaultValue: c.provider })].filter(Boolean).join(" · ")}
          onClick={() => onPick(c)}
        >
          <CandidateThumb candidate={c} />
          {busy === c.id && (
            <span className="thumb-busy">
              <Loader2 size={18} className="spin" />
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
