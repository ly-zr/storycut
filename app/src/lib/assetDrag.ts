// Dragging a media library item onto the timeline (ADR 0015).
//
// The drag follows the mouse instead of HTML5 drag and drop: in the Tauri window on Windows
// the shell takes over HTML5 drags (to receive files from Explorer), so they never reach the
// page. Targets register themselves; the one under the mouse gets hover and drop calls.

import type { LibraryAsset } from "../engine/types";

export interface DropTarget {
  /** True when the screen point is over this target. */
  contains(clientX: number, clientY: number): boolean;
  hover(asset: LibraryAsset, clientX: number, clientY: number): void;
  leave(): void;
  drop(asset: LibraryAsset, clientX: number, clientY: number): void;
}

const targets = new Set<DropTarget>();

export function registerDropTarget(target: DropTarget): () => void {
  targets.add(target);
  return () => targets.delete(target);
}

/** The mouse must move this far before a press becomes a drag. */
const DRAG_PX = 5;

/**
 * Starts following the mouse after a press on a library item. Calls `onClickInstead` when
 * the mouse was released without moving.
 */
export function startAssetDrag(asset: LibraryAsset, label: string, x0: number, y0: number, onClickInstead?: () => void): void {
  let ghost: HTMLDivElement | null = null;
  let over: DropTarget | null = null;
  const targetAt = (x: number, y: number) => [...targets].find((t) => t.contains(x, y)) ?? null;

  const move = (e: MouseEvent) => {
    if (!ghost) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < DRAG_PX) return;
      ghost = document.createElement("div");
      ghost.className = "asset-ghost";
      ghost.textContent = label;
      document.body.appendChild(ghost);
      document.body.classList.add("dragging-asset");
    }
    ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    const target = targetAt(e.clientX, e.clientY);
    if (over && over !== target) over.leave();
    over = target;
    target?.hover(asset, e.clientX, e.clientY);
  };
  const up = (e: MouseEvent) => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    window.removeEventListener("keydown", key, true);
    if (!ghost) {
      onClickInstead?.();
      return;
    }
    finish();
    const target = targetAt(e.clientX, e.clientY);
    target?.drop(asset, e.clientX, e.clientY);
  };
  const finish = () => {
    ghost?.remove();
    document.body.classList.remove("dragging-asset");
    over?.leave();
    over = null;
  };
  // Escape cancels the drag.
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !ghost) return;
    e.stopPropagation();
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    window.removeEventListener("keydown", key, true);
    finish();
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
  window.addEventListener("keydown", key, true);
}
