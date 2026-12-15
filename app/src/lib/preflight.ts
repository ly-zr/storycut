import i18n from "../i18n";
import { requireClient } from "../state/engineStore";

/**
 * Checks the providers of a long job before it starts (ADR 0092), so a missing key or a
 * used-up limit shows now, not halfway through. Returns false when no provider can do the job and the user chose to wait.
 * A failed check never blocks the job: the engine may be older or offline for a moment.
 */
export async function confirmProviders(kind: "llm" | "image" | "tts", provider?: string): Promise<boolean> {
  let result;
  try {
    result = await requireClient().preflight(kind, provider);
  } catch {
    return true;
  }
  // A provider further down the chain answered: the job falls through on its own.
  if (result.ok) {
    // The voice model runs on the processor: the user decides whether to wait 10-30x longer.
    if (result.warnings?.includes("cpu")) return window.confirm(i18n.t("jobs.preflightCpu"));
    return true;
  }
  const problems = result.problems.map((p) => `• ${p}`).join("\n");
  return window.confirm(i18n.t("jobs.preflightNone", { problems }));
}
