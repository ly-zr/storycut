/** A short, translatable hint for a failed provider check (the raw answer stays below it). */
export type HealthHint =
  | "quota"
  | "billing"
  | "billingMistral"
  | "auth"
  | "noKey"
  | "notRunning"
  | "unavailable"
  | "badAnswer";

export function healthHint(message: string, providerId: string, mode: string): HealthHint | null {
  const kind = message.split(":", 1)[0]?.trim() ?? "";
  switch (kind) {
    case "quota":
      return "quota";
    case "billing":
      return providerId === "mistral" ? "billingMistral" : "billing";
    case "auth":
      return "auth";
    case "no_key":
      return "noKey";
    case "unavailable":
      return mode === "local" ? "notRunning" : "unavailable";
    case "bad_response":
      return "badAnswer";
    default:
      return null;
  }
}
