import { ClipboardPaste, ExternalLink, FileUp, Loader2, Search, Sparkles, Video } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset, MediaCandidate, ProvidersState } from "../engine/types";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { clipScenes, fileName, IMPORT_TYPES, libraryAssets, replaceable } from "../lib/library";
import { bibleOf } from "../lib/styleBible";
import { assetFor, canGenerate, generateRequests, patchScenes, withGenerated } from "../lib/storyboard";
import { downloadCandidate, importFiles, replaceWith } from "../lib/libraryActions";
import { budgetFor, defaultChoice, formatUsd, generatorsOf, likeChoice, priceOf, type GeneratorChoice } from "../lib/generators";
import { MANUAL_SERVICES, manualPrompt, manualService, markManual, pastedPicture } from "../lib/manualAi";
import { openUrl, pickMediaFiles } from "../lib/platform";
import { formatDuration } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { CandidateThumb } from "./CandidateThumb";
import { GeneratorPicker } from "./GeneratorPicker";
import { Modal } from "./Modal";
import { isShortProject } from "../lib/frame";

export type Tab = "generate" | "manual" | "candidates" | "search" | "library" | "file";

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
  // "like" (the inspector's "Generate a similar one") opens the generate tab and starts at once.
  const [tab, setTab] = useState<Tab | null>(() => {
    const asked = useEditor.getState().replaceTab;
    return (asked === "like" ? "generate" : asked) as Tab | null;
  });
  const wantLike = useRef(useEditor.getState().replaceTab === "like");
  const [query, setQuery] = useState(scenes[0]?.search_queries[0] ?? "");
  const [found, setFound] = useState<MediaCandidate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProvidersState | null>(null);
  const [choice, setChoice] = useState<GeneratorChoice | null>(null);
  const [serviceId, setServiceId] = useState(MANUAL_SERVICES[0]!.id);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!client?.capabilities.mediaSearch) return;
    // Image generators (ADR 0042, 0071): free ones and paid ones, chosen for this picture.
    client.providers().then(
      (s) => {
        setProviders(s);
        setChoice((c) => c ?? defaultChoice(generatorsOf(s, "image")));
      },
      () => setProviders(null),
    );
  }, [client]);

  // A picture pasted anywhere in the window while the manual tab is open (ADR 0045).
  const pasteRef = useRef<(files: ArrayLike<File>) => void>(() => {});
  useEffect(() => {
    if (tab !== "manual") return;
    const onPaste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length) return;
      e.preventDefault();
      pasteRef.current(e.clipboardData.files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [tab]);

  // Started from the inspector: run "like this one" once the generators are known.
  const autoLike = useRef<() => void>(() => {});
  useEffect(() => {
    if (!providers || !wantLike.current) return;
    wantLike.current = false;
    autoLike.current();
  }, [providers]);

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
  const generators = generatorsOf(providers, "image");
  const canPaint = !!choice && generators.some((g) => g.ready);
  const chosen = generators.find((g) => g.info.id === choice?.provider);
  const price = chosen && choice ? priceOf(chosen.info, choice.model) : null;
  // "Like this one" always goes to ComfyUI with SDXL: only it follows a reference picture.
  const like = likeChoice(generators, choice);
  const generate = (reference?: string) =>
    attempt(reference ? "generateLike" : "generate", async () => {
      const request = generateRequests([paintScene!], directory, { reference, bible: bibleOf(project), vertical: isShortProject(project) })[0]!;
      const use = reference ? like! : choice!;
      const job = await submitProjectJob("image.generate", {
        ...request.params,
        provider: use.provider,
        model: use.model,
        // A paid generator gets a limit just above one picture (ADR 0071).
        ...(!reference && price !== null ? { budget_usd: budgetFor(price) } : {}),
      });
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
  autoLike.current = () => {
    if (paintScene && reference && like) void generate(reference);
    else setError(t("replace.generateLikeNeedsComfy"));
  };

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

  // Manual mode (ADR 0045): the prompt goes to a web generator, the picture comes back by paste or drop.
  const manualScene = scenes[0];
  const prompt = manualScene ? manualPrompt(manualScene, bibleOf(project)) : "";
  const service = manualService(serviceId);
  const openService = () =>
    attempt("manualOpen", async () => {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      await openUrl(service.url);
    });
  const takePicture = (files: ArrayLike<File>) => {
    const picture = pastedPicture(files);
    if (!picture) {
      setError(t("replace.manualNoPicture"));
      return;
    }
    void attempt("manualPaste", async () => {
      const { assetIds, failed } = await importFiles([picture]);
      if (!assetIds.length) throw new Error(failed.map((f) => `${f.name}: ${f.error}`).join("\n") || t("replace.nothingImported"));
      useProject.getState().update((p) => markManual(p, assetIds[0]!, service, prompt));
      put(assetIds[0]!, null);
    });
  };
  pasteRef.current = takePicture;

  const visuals = libraryAssets(project).filter((a): a is MediaAsset => a.kind !== "audio");
  const tabs: Tab[] = [
    ...(canPaint && paintScene ? (["generate"] as Tab[]) : []),
    ...(client?.importMedia && manualScene ? (["manual"] as Tab[]) : []),
    "candidates", ...(searchable ? (["search"] as Tab[]) : []), "library", ...(client?.importMedia ? (["file"] as Tab[]) : [])];

  // Generate or paste by hand first (the two ways to change one picture), then the rest.
  const shown: Tab = tab && tabs.includes(tab) ? tab : tabs.includes("generate") ? "generate" : candidates.length ? "candidates" : searchable ? "search" : "library";

  return (
    <Modal title={t("replace.title")} onClose={close} wide>
      <div className="replace">
        <div className="tabs">
          {tabs.map((id) => (
            <button key={id} className={`tab ${shown === id ? "active" : ""}`} onClick={() => setTab(id)}>
              {t(`replace.tabs.${id}`)}
            </button>
          ))}
        </div>
        {scenes[0] && <p className="faint small replace-scene">{scenes[0].visual_description || scenes[0].text}</p>}

        {shown === "generate" && paintScene && choice && (
          <div className="column">
            <p className="small">{t("replace.generateTabHint")}</p>
            <GeneratorPicker generators={generators} value={choice} onChange={setChoice} disabled={!!busy} />
            <div className="row">
              <button className="btn primary" disabled={!!busy || !chosen?.ready} title={paintScene.image_prompt} onClick={() => void generate()}>
                {busy === "generate" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                {t("replace.generate")}
                {price !== null && ` · ≈${formatUsd(price)}`}
              </button>
              {reference && like && (
                <button className="btn" disabled={!!busy} title={t("replace.generateLikeHint")} onClick={() => void generate(reference)}>
                  {busy === "generateLike" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {t("replace.generateLike")}
                </button>
              )}
            </div>
            {reference && !like && <p className="faint small">{t("replace.generateLikeNeedsComfy")}</p>}
            <textarea className="input" readOnly rows={3} value={paintScene.image_prompt} />
            <p className="faint small">{t("replace.generateHint")}</p>
          </div>
        )}
        {shown === "candidates" &&
          (candidates.length ? (
            <CandidateGrid items={candidates} selected={chosenCandidate} busy={busy} onPick={(c) => void pickCandidate(c)} />
          ) : (
            <p className="note">{t(scenes.length ? "replace.noCandidates" : "replace.noScene")}</p>
          ))}

        {shown === "search" && (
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

        {shown === "library" &&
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

        {shown === "manual" && manualScene && (
          <div className="column">
            <p className="small">{t("replace.manualHint")}</p>
            <div className="row">
              <select className="input" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                {MANUAL_SERVICES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button className="btn primary" disabled={!!busy} onClick={() => void openService()}>
                <ExternalLink size={14} />
                {t("replace.manualOpen")}
              </button>
              {copied && <span className="faint small">{t("replace.manualCopied")}</span>}
            </div>
            <textarea className="input" readOnly rows={4} value={prompt} onFocus={(e) => e.currentTarget.select()} />
            <div
              className="drop-zone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                takePicture(e.dataTransfer.files);
              }}
            >
              {busy === "manualPaste" ? <Loader2 size={18} className="spin" /> : <ClipboardPaste size={18} />}
              {t("replace.manualDrop")}
            </div>
            <p className="faint small">{t("replace.manualTerms")}</p>
          </div>
        )}

        {shown === "file" && (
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

export function CandidateGrid({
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
