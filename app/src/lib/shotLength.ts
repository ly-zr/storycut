// Length of the storyboard's scenes (the narration's shot length): how long one picture stays.
// Longer scenes mean fewer pictures to find, generate and check, and fewer clips to animate.

import type { ShotLength } from "../engine/types";

export interface ShotLengthSpec {
  min_us: number;
  max_us: number;
  /** The length the split aims at between phrase ends. */
  target_us: number;
  /** A last scene shorter than this joins the previous one when possible. */
  tiny_us: number;
}

export const SHOT_LENGTHS: Record<ShotLength, ShotLengthSpec> = {
  short: { min_us: 5_000_000, max_us: 8_000_000, target_us: 6_500_000, tiny_us: 3_000_000 },
  medium: { min_us: 8_000_000, max_us: 12_000_000, target_us: 10_000_000, tiny_us: 4_000_000 },
  long: { min_us: 10_000_000, max_us: 15_000_000, target_us: 12_500_000, tiny_us: 5_000_000 },
  // Shorts (ADR 0087): a new picture every 1.5–3 s; a scene may cut inside a phrase.
  flash: { min_us: 1_500_000, max_us: 3_000_000, target_us: 2_200_000, tiny_us: 1_000_000 },
};

/** A known shot length; older projects and unknown values keep 5–8 s. */
export const shotLengthOf = (value: unknown): ShotLength =>
  value === "medium" || value === "long" || value === "flash" ? value : "short";
