import type { Clip } from "../engine/types";
import { IDENTITY_TRANSFORM } from "./transform";

/**
 * The clip as its source looks, without what was done to it: no filters, colour, motion,
 * placement, fades or transition (ADR 0117, "before and after" in the preview).
 */
export function bareClip(clip: Clip): Clip {
  return {
    ...clip,
    transform: IDENTITY_TRANSFORM,
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
  };
}
