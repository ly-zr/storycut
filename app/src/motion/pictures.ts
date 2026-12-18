// Pictures of the project's media library inside graphics clips (ADR 0110): a magnifier, then
// and now, a portrait that comes alive. A template keeps only the picture's path (relative to
// the project folder) in a "picture" parameter; the open project supplies the files, the same
// way it supplies the historical borders of maps (ADR 0025). Templates draw a placeholder
// until a picture has arrived; a render waits for every picture (loadGraphicsAssets).

export type PictureSource = (path: string) => Promise<Blob>;

type Entry = { status: "loading"; done: Promise<void> } | { status: "ready"; image: ImageBitmap } | { status: "failed"; error: string };

let source: PictureSource | null = null;
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

/** Where pictures come from: the open project's files; null when no project is open. */
export function setPictureSource(next: PictureSource | null): void {
  if (next === source) return;
  source = next;
  for (const e of entries.values()) if (e.status === "ready") e.image.close?.();
  entries.clear();
}

/** Called when a picture has arrived (the preview draws again). */
export function onPicturesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function start(path: string): Entry | null {
  if (!source || typeof createImageBitmap === "undefined") return null;
  const done = source(path)
    .then((blob) => createImageBitmap(blob))
    .then(
      (image) => void entries.set(path, { status: "ready", image }),
      (e: unknown) => {
        console.error("Graphics picture did not load", path, e);
        entries.set(path, { status: "failed", error: e instanceof Error ? e.message : String(e) });
      },
    )
    .then(() => {
      for (const fn of listeners) fn();
    });
  const entry: Entry = { status: "loading", done };
  entries.set(path, entry);
  return entry;
}

/** The picture if it is here; otherwise starts loading it and returns null. */
export function pictureOf(path: string): ImageBitmap | null {
  const p = path.trim();
  if (!p) return null;
  const entry = entries.get(p) ?? start(p);
  return entry?.status === "ready" ? entry.image : null;
}

/**
 * Waits for every picture in `paths`; returns the ones that failed (with a source to load them
 * from: without one, as in tests, nothing is asked and nothing fails).
 */
export async function settlePictures(paths: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  if (!source || typeof createImageBitmap === "undefined") return [];
  // A failed picture is asked again: the file may have been fixed since.
  for (const p of wanted) if (entries.get(p)?.status === "failed") entries.delete(p);
  await Promise.all(wanted.map((p) => (entries.get(p) ?? start(p)) && waitFor(p)));
  return wanted.filter((p) => entries.get(p)?.status !== "ready");
}

async function waitFor(path: string): Promise<void> {
  for (;;) {
    const e = entries.get(path);
    if (!e || e.status !== "loading") return;
    await e.done;
  }
}

/**
 * Where a picture lies when it covers a box (like CSS object-fit: cover), with the box's centre
 * looking at (fx, fy) of the picture (0..1), zoomed `zoom` times: the source rectangle to draw.
 */
export function coverRect(
  pw: number,
  ph: number,
  bw: number,
  bh: number,
  fx = 0.5,
  fy = 0.5,
  zoom = 1,
): [number, number, number, number] {
  const scale = Math.max(bw / pw, bh / ph) * Math.max(1, zoom);
  const sw = bw / scale;
  const sh = bh / scale;
  const sx = Math.max(0, Math.min(pw - sw, fx * pw - sw / 2));
  const sy = Math.max(0, Math.min(ph - sh, fy * ph - sh / 2));
  return [sx, sy, sw, sh];
}
