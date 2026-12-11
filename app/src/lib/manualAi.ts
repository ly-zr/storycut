// Manual mode for web image generators (ChatGPT, Gemini, Grok, Copilot…): StoryCut copies a
// ready prompt and opens the site; the user pastes or drops the picture back (ADR 0045).
// The sites are not automated: their terms forbid it, and it would break with every redesign.

import type { MediaAsset, Project, Scene } from "../engine/types";
import { STYLE_TAIL } from "../web/pipeline/images";
import { scenePaint, styleOrDefault, type StyleBible } from "./styleBible";

export interface ManualService {
  id: string;
  name: string;
  url: string;
}

export const MANUAL_SERVICES: ManualService[] = [
  { id: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/" },
  { id: "gemini", name: "Gemini", url: "https://gemini.google.com/app" },
  { id: "grok", name: "Grok", url: "https://grok.com/" },
  { id: "copilot", name: "Copilot", url: "https://copilot.microsoft.com/" },
];

/** Web chats for manual text: the script is written in the user's own account (ADR 0070). */
export const MANUAL_TEXT_SERVICES: ManualService[] = [
  { id: "claude", name: "Claude", url: "https://claude.ai/new" },
  { id: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/" },
  { id: "gemini", name: "Gemini", url: "https://gemini.google.com/app" },
  { id: "grok", name: "Grok", url: "https://grok.com/" },
  { id: "deepseek", name: "DeepSeek", url: "https://chat.deepseek.com/" },
];

export const manualService = (id: string, services: ManualService[] = MANUAL_SERVICES): ManualService =>
  services.find((s) => s.id === id) ?? services[0]!;

/** The prompt to paste into a web generator: the scene's picture, the look and the 16:9 frame. */
export function manualPrompt(scene: Pick<Scene, "image_prompt" | "visual_description" | "text">, bible?: StyleBible): string {
  const painted = bible ? scenePaint(scene, bible).prompt : scene.image_prompt.trim();
  const subject = painted || scene.visual_description.trim() || scene.text.trim();
  const negative = bible?.negative.trim();
  return [
    `Generate an image: ${subject}`,
    `Style: ${bible ? styleOrDefault(bible) : STYLE_TAIL}.`,
    ...(negative ? [`Avoid: ${negative}.`] : []),
    "Landscape 16:9, at least 1344×768 pixels. No text, captions, logos or watermarks.",
  ].join("\n");
}

/** The first picture among pasted or dropped files (a name with an extension the engine knows). */
export function pastedPicture(files: ArrayLike<File>, now: () => number = Date.now): { name: string; file: File } | null {
  for (const file of Array.from(files)) {
    if (!file.type.startsWith("image/")) continue;
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[file.type];
    if (!ext) continue;
    const named = /\.[a-z0-9]+$/i.test(file.name) && file.name !== "image.png" ? file.name : `pasted-${now()}.${ext}`;
    return { name: named, file };
  }
  return null;
}

/** Marks an imported picture as made by a web generator: its service and prompt (licence: the service's terms). */
export function markManual(project: Project, assetId: string, service: ManualService, prompt: string): Project {
  const asset = project.assets[assetId] as MediaAsset | undefined;
  if (!asset) return project;
  const origin: MediaAsset["origin"] = {
    ...asset.origin,
    type: "manual_ai",
    provider: service.id,
    url: service.url,
    author: null,
    license: `${service.name} terms`,
    attribution: null,
    prompt,
    seed: null,
    model: null,
  };
  return { ...project, assets: { ...project.assets, [assetId]: { ...asset, origin } } };
}
