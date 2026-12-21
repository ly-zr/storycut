import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "../engine/types";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

// Thumbnails of the media library: asked for only when an item scrolls into view, a few at
// once, and kept as object URLs (a bounded number) while the project is open.

const HEIGHT = 96;
const MAX_URLS = 400;
const PARALLEL = 4;

const urls = new Map<string, string>();
let running = 0;
const waiting: (() => void)[] = [];

async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function remember(key: string, url: string): void {
  urls.set(key, url);
  while (urls.size > MAX_URLS) {
    const [oldest, old] = urls.entries().next().value as [string, string];
    urls.delete(oldest);
    URL.revokeObjectURL(old);
  }
}

export function AssetThumb({ asset }: { asset: MediaAsset }) {
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory);
  // The light copy decodes faster; the frame is the same.
  const path = asset.proxy_path ?? asset.path;
  const key = `${directory}|${path}|${asset.kind}`;
  const [url, setUrl] = useState<string | null>(() => urls.get(key) ?? null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const known = urls.get(key);
    setUrl(known ?? null);
    setFailed(false);
    if (known || !client?.thumbnail || !directory || !box.current) return;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void limited(async () => {
        if (cancelled) return;
        // A video's first frame is often black: a second in shows the shot.
        const at = asset.kind === "video" ? Math.min(1_000_000, Math.floor((asset.duration_us ?? 0) / 2)) : 0;
        const blob = await client.thumbnail!(directory, path, asset.kind, at, HEIGHT);
        const made = URL.createObjectURL(blob);
        remember(key, made);
        if (!cancelled) setUrl(made);
      }).catch(() => !cancelled && setFailed(true));
    });
    observer.observe(box.current);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [client, directory, key, path, asset.kind, asset.duration_us]);

  return (
    <span className="thumb" ref={box}>
      {url ? <img src={url} alt="" draggable={false} /> : failed ? <ImageOff size={16} className="thumb-missing" /> : null}
    </span>
  );
}
