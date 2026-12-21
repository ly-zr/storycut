import { describe, expect, it } from "vitest";
import { autoFillColumns, gridWindow } from "./gridWindow";

describe("grid window", () => {
  it("counts the columns of an auto-fill grid", () => {
    expect(autoFillColumns(0, 96, 8)).toBe(1);
    expect(autoFillColumns(200, 96, 8)).toBe(2);
    expect(autoFillColumns(207, 96, 8)).toBe(2);
    expect(autoFillColumns(303, 96, 8)).toBe(2);
    expect(autoFillColumns(304, 96, 8)).toBe(3);
  });

  it("renders the rows in view and a few around them", () => {
    // 675 items in 3 columns = 225 rows of 100 px; the view shows rows 50..54.
    const w = gridWindow({ count: 675, columns: 3, rowHeight: 100, viewTop: 5000, viewHeight: 450, overscan: 2 });
    expect(w.start).toBe(48 * 3);
    expect(w.end).toBe(57 * 3);
    expect(w.before).toBe(4800);
    expect(w.after).toBe((225 - 57) * 100);
    // The spaces and the rendered rows add up to the whole grid.
    expect(w.before + ((w.end - w.start) / 3) * 100 + w.after).toBe(225 * 100);
  });

  it("stays inside the grid at its ends", () => {
    // The grid starts below the view: only the overscan rows.
    const below = gridWindow({ count: 10, columns: 4, rowHeight: 50, viewTop: -300, viewHeight: 200, overscan: 1 });
    expect(below).toEqual({ start: 0, end: 0, before: 0, after: 150 });
    const top = gridWindow({ count: 10, columns: 4, rowHeight: 50, viewTop: -20, viewHeight: 200 });
    expect(top).toEqual({ start: 0, end: 10, before: 0, after: 0 });
    const past = gridWindow({ count: 100, columns: 2, rowHeight: 50, viewTop: 99_999, viewHeight: 200, overscan: 1 });
    expect(past.end).toBe(100);
    expect(past.start).toBe(past.end);
    expect(past.before).toBe(50 * 50);
    expect(past.after).toBe(0);
  });

  it("renders everything until the rows are measured", () => {
    expect(gridWindow({ count: 7, columns: 1, rowHeight: 0, viewTop: 0, viewHeight: 500 })).toEqual({ start: 0, end: 7, before: 0, after: 0 });
    expect(gridWindow({ count: 0, columns: 3, rowHeight: 90, viewTop: 0, viewHeight: 500 })).toEqual({ start: 0, end: 0, before: 0, after: 0 });
  });
});
