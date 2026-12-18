// Windowing of a long grid or list (docs/timeline.md, "Performance for a 60-minute project"):
// only the rows in view, and a few around them, are rendered; empty space above and below
// keeps the scrollbar true. A project of an hour has hundreds of library items and scenes.

import { useLayoutEffect, useState, type RefObject } from "react";

export interface GridWindow {
  /** Index of the first rendered item. */
  start: number;
  /** Index after the last rendered item. */
  end: number;
  /** Empty space above and below the rendered rows, in px. */
  before: number;
  after: number;
}

export interface GridMetrics {
  count: number;
  columns: number;
  /** Height of a row including the gap after it, px. */
  rowHeight: number;
  /** Visible part of the grid, px from its top (may be negative or past its end). */
  viewTop: number;
  viewHeight: number;
  /** Rows rendered beyond the visible ones on each side. */
  overscan?: number;
}

/** Columns of `repeat(auto-fill, minmax(min, 1fr))` with `gap` in a box `width` px wide. */
export const autoFillColumns = (width: number, min: number, gap: number): number =>
  Math.max(1, Math.floor((width + gap) / (min + gap)));

/** Which items to render and how much space to leave for the others. */
export function gridWindow({ count, columns, rowHeight, viewTop, viewHeight, overscan = 3 }: GridMetrics): GridWindow {
  const cols = Math.max(1, columns);
  const rows = Math.ceil(count / cols);
  if (!rows || rowHeight <= 0) return { start: 0, end: count, before: 0, after: 0 };
  const first = Math.max(0, Math.min(rows, Math.floor(viewTop / rowHeight) - overscan));
  const last = Math.max(first, Math.min(rows, Math.ceil((viewTop + viewHeight) / rowHeight) + overscan));
  return {
    start: first * cols,
    end: Math.min(count, last * cols),
    before: first * rowHeight,
    after: (rows - last) * rowHeight,
  };
}

/**
 * The window of a grid inside a scrolling box. `grid` is the element that holds the items (its
 * width gives the columns, its first child the row height) and takes `before` and `after` as
 * its top and bottom padding; `minWidth` and `gap` are those of its CSS. Until the grid is
 * measured the first rows are rendered.
 */
export function useGridWindow(
  scroller: RefObject<HTMLElement | null>,
  grid: RefObject<HTMLElement | null>,
  count: number,
  minWidth: number,
  gap: number,
  estimate: number,
): GridWindow {
  const [view, setView] = useState({ width: 0, top: 0, height: 800, row: estimate });

  useLayoutEffect(() => {
    const box = scroller.current;
    const el = grid.current;
    if (!box || !el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const first = el.firstElementChild as HTMLElement | null;
      const row = first && first.offsetHeight > 0 ? first.offsetHeight + gap : estimate;
      const top = box.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const next = { width: el.clientWidth, top, height: box.clientHeight, row };
      setView((v) => (v.width === next.width && v.top === next.top && v.height === next.height && v.row === next.row ? v : next));
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    box.addEventListener("scroll", later, { passive: true });
    const observer = new ResizeObserver(later);
    observer.observe(box);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", later);
      observer.disconnect();
    };
  }, [scroller, grid, gap, estimate, count]);

  const columns = view.width ? autoFillColumns(view.width, minWidth, gap) : 1;
  return gridWindow({ count, columns, rowHeight: view.row, viewTop: view.top, viewHeight: view.height });
}
