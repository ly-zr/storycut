// The shape of a project's frame: 16:9, or 9:16 for a Short (ADR 0087). No other imports, so
// any module can ask.

import type { Project } from "../engine/types";

/** True for a frame taller than wide. */
export const isVertical = (resolution: readonly [number, number]): boolean => resolution[1] > resolution[0];

/** True when the project is a Short. */
export const isShortProject = (project: Project): boolean => !!project.settings?.resolution && isVertical(project.settings.resolution);

/** A landscape size (a render preset's) turned to the project's frame. */
export function oriented(size: readonly [number, number], resolution: readonly [number, number]): [number, number] {
  const [a, b] = size;
  const long = Math.max(a, b);
  const short = Math.min(a, b);
  return isVertical(resolution) ? [short, long] : [long, short];
}
