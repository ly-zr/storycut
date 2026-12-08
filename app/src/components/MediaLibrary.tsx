import { Check, FileUp, Image as ImageIcon, Music, Plus, RefreshCw, Search, Video } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ImportSource } from "../engine/api";
import type { LibraryAsset } from "../engine/types";
import { startAssetDrag } from "../lib/assetDrag";
import { fileName, IMPORT_EXTENSIONS, libraryAssets, replaceable, usage, type LibraryFilter } from "../lib/library";
import { importFiles, insertAtPlayhead, replaceWith } from "../lib/libraryActions";
import { isTauri, pickMediaFiles } from "../lib/platform";
import { formatDuration } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { AutoAmbience } from "./AutoAmbience";
import { AutoSpots } from "./AutoSpots";
import { AutoMusic } from "./AutoMusic";

const FILTERS: LibraryFilter[] = ["all", "image", "video", "audio"];

/** The editor's media library: the project's pictures, videos and sounds (ADR 0015). */
export function MediaLibrary() {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const selected = useEditor((s) => s.selected);
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null);
  const [dropping, setDropping] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  const assets = project.assets;
  const items = useMemo(() => libraryAssets(project, filter, query), [assets, filter, query]);
  const used = useMemo(() => usage(project), [project.timeline]);
  const target = selected.size === 1 ? replaceable(project, [...selected][0]!) : null;
  const canImport = !!client?.importMedia;

  const run = async (files: ImportSource[]) => {
    if (!files.length) return;
    setBusy(true);
    setNotice(null);
    try {
      const { assetIds, failed } = await importFiles(files);
      const lines = failed.map((f) => `${f.name}: ${f.error}`);
      setNotice(
        failed.length
          ? { text: [t("library.importedSome", { count: assetIds.length }), ...lines].join("\n"), warn: true }
          : { text: t("library.imported", { count: assetIds.length }), warn: false },
      );
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : String(error), warn: true });
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => run(await pickMediaFiles(t("library.importTitle"), t("library.fileTypes"), IMPORT_EXTENSIONS));

  // Files dropped from Explorer: the app's shell hands over their paths.
  useEffect(() => {
    if (!isTauri() || !canImport) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview()
        .onDragDropEvent((event) => {
          const box = panel.current?.getBoundingClientRect();
          const scale = window.devicePixelRatio || 1;
          const inside = (p: { x: number; y: number }) =>
            !!box && p.x / scale >= box.left && p.x / scale <= box.right && p.y / scale >= box.top && p.y / scale <= box.bottom;
          const { payload } = event;
          if (payload.type === "over") setDropping(inside(payload.position));
          else if (payload.type === "leave") setDropping(false);
          else if (payload.type === "drop") {
            setDropping(false);
            if (inside(payload.position)) void run(payload.paths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path })));
          }
        })
        .then((unlisten) => (gone ? unlisten() : (stop = unlisten))),
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [canImport]);

  return (
    <div
      ref={panel}
      className={`library ${dropping ? "dropping" : ""}`}
      onDragOver={(e) => {
        if (isTauri() || !canImport || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        if (isTauri() || !canImport) return;
        e.preventDefault();
        setDropping(false);
        void run([...e.dataTransfer.files].map((file) => ({ file, name: file.name })));
      }}
    >
      <div className="library-tools">
        <div className="seg">
          {FILTERS.map((f) => (
            <button key={f} className={`seg-btn ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
              {t(`library.filters.${f}`)}
            </button>
          ))}
        </div>
        {canImport && (
          <button className="btn small" disabled={busy} onClick={() => void pick()} title={t("library.importHint")}>
            <FileUp size={13} />
            {busy ? t("library.importing") : t("library.import")}
          </button>
        )}
      </div>
      <label className="library-search">
        <Search size={13} />
        <input className="input small" placeholder={t("library.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {notice && <p className={`note small library-note ${notice.warn ? "warn" : ""}`}>{notice.text}</p>}
      {filter === "audio" && <AutoMusic />}
      {filter === "audio" && <AutoAmbience />}
      {filter === "audio" && <AutoSpots />}
      {items.length ? (
        <div className="library-grid">
          {items.map((asset) => (
            <LibraryItem
              key={asset.id}
              asset={asset}
              uses={used.get(asset.id) ?? 0}
              canReplace={!!target && asset.kind !== "audio" && target.clip.asset_id !== asset.id}
              onReplace={() => target && replaceWith(target.clip.id, asset.id)}
            />
          ))}
        </div>
      ) : (
        <div className="panel-empty">{query || filter !== "all" ? t("library.nothing") : t(canImport ? "library.empty" : "editor.mediaEmpty")}</div>
      )}
    </div>
  );
}

function LibraryItem({ asset, uses, canReplace, onReplace }: { asset: LibraryAsset; uses: number; canReplace: boolean; onReplace: () => void }) {
  const { t } = useTranslation();
  const name = fileName(asset.path);
  const origin = asset.origin;
  const credit =
    origin?.type === "user"
      ? t("library.ownFile")
      : [origin?.author, origin?.license, origin?.provider && t(`visuals.providers.${origin.provider}`, { defaultValue: origin.provider })].filter(Boolean).join(" · ");
  const size = asset.kind !== "audio" && asset.width ? `${asset.width}×${asset.height}` : "";
  const title = [name, size, asset.duration_us ? formatDuration(asset.duration_us) : "", credit, t("library.dragHint")].filter(Boolean).join("\n");

  return (
    <div
      className="library-item"
      title={title}
      onMouseDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
        e.preventDefault();
        startAssetDrag(asset, name, e.clientX, e.clientY);
      }}
      onDoubleClick={() => insertAtPlayhead(asset)}
    >
      <div className="library-thumb">
        {asset.kind === "audio" ? (
          <span className="library-audio">
            <Music size={20} />
          </span>
        ) : (
          <AssetThumb asset={asset} />
        )}
        <span className="thumb-badge">
          {asset.kind === "video" ? <Video size={10} /> : asset.kind === "image" ? <ImageIcon size={10} /> : <Music size={10} />}
          {asset.duration_us ? formatDuration(asset.duration_us) : ""}
        </span>
        {uses > 0 && (
          <span className="library-used" title={t("library.used", { count: uses })}>
            <Check size={10} />
          </span>
        )}
        <span className="library-actions">
          <button className="btn icon small" title={t("library.addAtPlayhead")} onClick={() => insertAtPlayhead(asset)}>
            <Plus size={12} />
          </button>
          {canReplace && (
            <button className="btn icon small" title={t("library.replaceSelected")} onClick={onReplace}>
              <RefreshCw size={12} />
            </button>
          )}
        </span>
      </div>
      <span className="library-name small">{name}</span>
    </div>
  );
}
