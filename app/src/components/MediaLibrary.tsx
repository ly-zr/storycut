import { Check, FileUp, Image as ImageIcon, Music, Play, Plus, RefreshCw, Scissors, Search, Square, Video } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ImportSource } from "../engine/api";
import type { LibraryAsset, MediaAsset } from "../engine/types";
import { startAssetDrag } from "../lib/assetDrag";
import { cachedUrl, play, stopPlayback, usePlayer } from "../lib/audioPlayer";
import { fileName, IMPORT_EXTENSIONS, libraryAssets, replaceable, usage, type LibraryFilter } from "../lib/library";
import { importFiles, insertAtPlayhead, replaceWith } from "../lib/libraryActions";
import { isTauri, pickMediaFiles } from "../lib/platform";
import { useGridWindow } from "../lib/gridWindow";
import { formatDuration } from "../lib/time";
import { useStable } from "../lib/useStable";
import { requireClient, useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { AutoAmbience } from "./AutoAmbience";
import { AutoSpots } from "./AutoSpots";
import { AutoMusic } from "./AutoMusic";
import { TrimDialog } from "./TrimDialog";

const FILTERS: LibraryFilter[] = ["all", "image", "video", "audio"];
/** The grid's CSS (.library-grid): narrowest column and gap; a row's height before it is measured. */
const ITEM_MIN_PX = 96;
const ITEM_GAP_PX = 8;
const ITEM_ROW_PX = 90;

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
  const [trimming, setTrimming] = useState<MediaAsset | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const assets = project.assets;
  const items = useMemo(() => libraryAssets(project, filter, query), [assets, filter, query]);
  const used = useMemo(() => usage(project), [project.timeline]);
  const target = selected.size === 1 ? replaceable(project, [...selected][0]!) : null;
  const targetClip = target?.clip.id ?? null;
  const targetAsset = target?.clip.asset_id ?? null;
  // One handler for all items: a project of an hour has hundreds of them, and a change renders
  // only the items whose props changed.
  const onReplace = useStable((assetId: string) => targetClip && replaceWith(targetClip, assetId));
  const canImport = !!client?.importMedia;
  const canTrim = !!client?.capabilities.trim;
  const onTrim = useStable((asset: LibraryAsset) => asset.kind === "video" && setTrimming(asset as MediaAsset));
  const shown = useGridWindow(panel, grid, items.length, ITEM_MIN_PX, ITEM_GAP_PX, ITEM_ROW_PX);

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
        <div className="library-grid" ref={grid} style={{ paddingTop: shown.before, paddingBottom: shown.after }}>
          {items.slice(shown.start, shown.end).map((asset) => (
            <LibraryItem
              key={asset.id}
              asset={asset}
              uses={used.get(asset.id) ?? 0}
              canReplace={!!targetClip && asset.kind !== "audio" && targetAsset !== asset.id}
              onReplace={onReplace}
              onTrim={canTrim && asset.kind === "video" && (asset.duration_us ?? 0) > 1_000_000 ? onTrim : undefined}
            />
          ))}
        </div>
      ) : (
        <div className="panel-empty">{query || filter !== "all" ? t("library.nothing") : t(canImport ? "library.empty" : "editor.mediaEmpty")}</div>
      )}
      {trimming && (
        <TrimDialog
          asset={trimming}
          onClose={() => setTrimming(null)}
          onDone={() => {
            setTrimming(null);
            setNotice({ text: t("trim.done"), warn: false });
          }}
        />
      )}
    </div>
  );
}

const LibraryItem = memo(function LibraryItem({
  asset,
  uses,
  canReplace,
  onReplace,
  onTrim,
}: {
  asset: LibraryAsset;
  uses: number;
  canReplace: boolean;
  onReplace: (assetId: string) => void;
  onTrim?: (asset: LibraryAsset) => void;
}) {
  const { t } = useTranslation();
  const name = fileName(asset.path);
  const origin = asset.origin;
  const credit =
    origin?.type === "user"
      ? t("library.ownFile")
      : [origin?.author, origin?.license, origin?.provider && t(`visuals.providers.${origin.provider}`, { defaultValue: origin.provider })].filter(Boolean).join(" · ");
  const size = asset.kind !== "audio" && asset.width ? `${asset.width}×${asset.height}` : "";
  const isAudio = asset.kind === "audio";
  const title = [name, size, asset.duration_us ? formatDuration(asset.duration_us) : "", credit, t(isAudio ? "library.listenHint" : "library.dragHint")].filter(Boolean).join("\n");
  const listening = usePlayer((s) => s.playing === `library:${asset.id}`);
  // A click on a sound plays it (again: stops); it goes to the timeline only by "+" or a drag.
  const listen = () => {
    if (listening) {
      stopPlayback();
      return;
    }
    const directory = useProject.getState().directory;
    const client = requireClient();
    if (!directory || !client.readMedia) return;
    void play(`library:${asset.id}`, [{ url: () => cachedUrl(`${directory}|${asset.path}`, () => client.readMedia!(directory, asset.path)) }]);
  };

  return (
    <div
      className="library-item"
      title={title}
      onMouseDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
        e.preventDefault();
        startAssetDrag(asset, name, e.clientX, e.clientY);
      }}
      onClick={(e) => {
        if (isAudio && !(e.target as HTMLElement).closest("button")) listen();
      }}
      onDoubleClick={() => {
        if (!isAudio) insertAtPlayhead(asset);
      }}
    >
      <div className="library-thumb">
        {asset.kind === "audio" ? (
          <span className={`library-audio ${listening ? "playing" : ""}`}>
            {listening ? <Square size={18} /> : <Play size={20} />}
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
            <button className="btn icon small" title={t("library.replaceSelected")} onClick={() => onReplace(asset.id)}>
              <RefreshCw size={12} />
            </button>
          )}
          {onTrim && (
            <button className="btn icon small" title={t("trim.open")} onClick={() => onTrim(asset)}>
              <Scissors size={12} />
            </button>
          )}
        </span>
      </div>
      <span className="library-name small">{name}</span>
    </div>
  );
});
