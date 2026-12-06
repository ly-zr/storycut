// The media library of the web engine: media.import (ADR 0015). Mirrors
// engine/storycut_engine/pipeline/library.py: same file types, limits, names and results.
// A job's params must be JSON, so the picked File objects wait in a staging map under a token
// until the job reads them; after a reload of the page they are gone, and the job says so.

import type { PictureOps } from "../render/previewMedia";
import { CancelledError, type JobHandler } from "../jobQueue";
import type { KeyValueStore } from "../storage";
import { IMPORT_TYPES } from "../../lib/library";
import { MEDIA_DIR, mediaKey } from "./media";

export type ImportKind = "image" | "video" | "audio";

const KINDS = Object.entries(IMPORT_TYPES) as [ImportKind, string[]][];
export const MAX_BYTES: Record<ImportKind, number> = {
  image: 200 * 1024 * 1024,
  video: 8 * 1024 * 1024 * 1024,
  audio: 2 * 1024 * 1024 * 1024,
};
export const MAX_FILES = 200;
export const PREFIX = "own_";
const HASH_SPAN = 1024 * 1024;

const extOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};

export const kindOf = (name: string): ImportKind | null => KINDS.find(([, exts]) => exts.includes(extOf(name).slice(1)))?.[0] ?? null;

/** A file stem that is safe everywhere: Latin letters, digits, - and _. */
export function safeStem(name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "file";
}

/** Hash of the size, the first and the last megabyte: enough to recognise a re-import. */
async function quickHash(blob: Blob): Promise<string> {
  const head = blob.slice(0, HASH_SPAN);
  const tail = blob.size > HASH_SPAN ? blob.slice(Math.max(HASH_SPAN, blob.size - HASH_SPAN)) : new Blob();
  const data = await new Blob([String(blob.size), head, tail]).arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Files picked in the page, waiting for their media.import job. */
export class ImportStaging {
  private readonly files = new Map<string, File>();

  add(file: File): string {
    const token = `staged:${crypto.randomUUID()}`;
    this.files.set(token, file);
    return token;
  }

  take(token: string): File | undefined {
    const file = this.files.get(token);
    this.files.delete(token);
    return file;
  }
}

class ImportFailed extends Error {}

async function importOne(
  store: KeyValueStore,
  ops: PictureOps,
  projectId: string,
  file: Blob,
  name: string,
): Promise<Record<string, unknown>> {
  const kind = kindOf(name);
  if (!kind) throw new ImportFailed(`unsupported file type: ${extOf(name) || "none"}`);
  if (file.size === 0) throw new ImportFailed("the file is empty");
  if (file.size > MAX_BYTES[kind]) throw new ImportFailed(`the file is over ${MAX_BYTES[kind] / 1024 / 1024} MB`);
  let info;
  try {
    info = await ops.probe(file, kind);
  } catch (error) {
    throw new ImportFailed(kind === "image" ? `not a readable picture: ${String(error)}` : `cannot read the file: ${String(error)}`);
  }
  if (kind !== "image" && !(info.duration_us && info.duration_us > 0)) throw new ImportFailed("cannot tell the length of the file");
  const stem = PREFIX + safeStem(name);
  const ext = extOf(name);
  let hash: string | null = null;
  for (let index = 1; ; index++) {
    const fileName = index === 1 ? `${stem}${ext}` : `${stem}-${index}${ext}`;
    const path = `${MEDIA_DIR}/${fileName}`;
    const existing = await store.get<Blob>("media", mediaKey(projectId, path));
    if (existing) {
      if (existing.size !== file.size) continue;
      hash ??= await quickHash(file);
      if ((await quickHash(existing)) !== hash) continue;
    } else {
      await store.put("media", mediaKey(projectId, path), file);
    }
    return { name, path, kind, width: info.width, height: info.height, duration_us: kind === "image" ? null : info.duration_us };
  }
}

export function libraryHandlers(
  store: KeyValueStore,
  ops: PictureOps,
  staging: ImportStaging,
  projectIdOf: (directory: string) => string,
): Record<string, JobHandler> {
  const importMedia: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const files = ctx.params.files;
    if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) throw new Error(`files: 1–${MAX_FILES} expected`);
    const names = Array.isArray(ctx.params.names) ? ctx.params.names.map(String) : [];
    const done = [...((ctx.checkpoint?.done as Record<string, unknown>[] | undefined) ?? [])];
    for (const [index, token] of files.map(String).entries()) {
      if (index < done.length) continue;
      const name = names[index] ?? token;
      ctx.progress(index / files.length, name);
      const file = staging.take(token);
      let item: Record<string, unknown>;
      try {
        if (!file) throw new ImportFailed("the file is no longer available: import it again");
        item = await importOne(store, ops, projectId, file, name);
      } catch (error) {
        if (!(error instanceof ImportFailed)) throw error;
        item = { name, error: error.message };
      }
      if (ctx.signal.aborted) throw new CancelledError();
      done.push(item);
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${files.length} file(s)`);
    return { items: done };
  };
  return { "media.import": importMedia };
}
