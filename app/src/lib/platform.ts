import type { ImportSource } from "../engine/api";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Folder picker. Returns null when cancelled or when not running inside the app. */
export async function pickFolder(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({ directory: true, multiple: false, title });
  return typeof result === "string" ? result : null;
}

/**
 * Pictures, videos and sounds to import (ADR 0015): paths on disk in the app (the engine copies
 * them), File objects in the browser. Empty when cancelled.
 */
export async function pickMediaFiles(title: string, label: string, extensions: string[]): Promise<ImportSource[]> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({ multiple: true, directory: false, title, filters: [{ name: label, extensions }] });
    const paths = Array.isArray(result) ? result : typeof result === "string" ? [result] : [];
    return paths.map((path) => ({ path, name: path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1) }));
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = extensions.map((e) => `.${e}`).join(",");
    input.onchange = () => resolve([...(input.files ?? [])].map((file) => ({ file, name: file.name })));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** Shows a file in Explorer / Finder. */
export async function revealPath(path: string): Promise<void> {
  if (!isTauri()) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

/** Folder with the shell's own logs (included in the developer report). */
export async function appLogDir(): Promise<string | undefined> {
  if (!isTauri()) return undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("app_log_dir");
}

/** Joins a parent folder and a child name using the parent's separator style. */
export function joinPath(parent: string, child: string): string {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.replace(/[\\/]+$/, "") + sep + child;
}

/** A folder name that is safe on Windows, macOS and Linux. */
export function safeFolderName(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return cleaned.slice(0, 80) || "StoryCut project";
}

/** Opens a web page in the system browser (desktop) or a new tab (web). */
export async function openUrl(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const opener = await import("@tauri-apps/plugin-opener");
  await opener.openUrl(url);
}
