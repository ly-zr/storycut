// Image and video generators the user can pick for one job, with their prices (ADR 0071).
// Free generators (Pollinations, Cloudflare, ComfyUI) cost nothing; paid ones (kie.ai) show an
// approximate price before the job and get a spending limit the engine keeps to.

import { useEffect, useState } from "react";
import { useEngine } from "../state/engineStore";
import type { ChainEntry, MediaAsset, Project, ProviderStatus, ProvidersState } from "../engine/types";
import { scenesOf } from "./storyboard";

export interface Generator {
  info: ProviderStatus;
  entry: ChainEntry | undefined;
  /** It has the key it needs. */
  ready: boolean;
}

export interface GeneratorChoice {
  provider: string;
  model: string;
}

/** The generators of a category in the order of the settings. */
export function generatorsOf(state: ProvidersState | null, category: "image" | "video"): Generator[] {
  if (!state) return [];
  const chain = state.settings[category] ?? [];
  return chain
    .map((entry) => state.providers.find((p) => p.id === entry.id))
    .filter((info): info is ProviderStatus => !!info)
    .map((info) => ({ info, entry: chain.find((e) => e.id === info.id), ready: !info.needs_key || info.has_key }));
}

export const isPaid = (info: Pick<ProviderStatus, "prices">): boolean => !!info.prices && Object.keys(info.prices).length > 0;

/** The model a choice uses: the chosen one, the settings' one or the provider's default. */
export const modelOf = (generator: Generator, model = ""): string => model || generator.entry?.model || generator.info.default_model || "";

/** Approximate USD per picture or per second, or null for a free generator. */
export function priceOf(info: Pick<ProviderStatus, "prices" | "default_model">, model: string): number | null {
  if (!info.prices) return null;
  const values = Object.values(info.prices);
  if (!values.length) return null;
  return info.prices[model || info.default_model || ""] ?? Math.max(...values);
}

/** The first enabled generator that has its key, else the first that has one. */
export function defaultChoice(generators: Generator[]): GeneratorChoice | null {
  const pick = generators.find((g) => g.entry?.enabled && g.ready) ?? generators.find((g) => g.ready);
  return pick ? { provider: pick.info.id, model: modelOf(pick) } : null;
}

export const formatUsd = (usd: number): string => `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;

/** The seconds a paid video generator bills for a clip: 5, or 10 for a longer one. */
export const billedSeconds = (durationUs: number): number => (durationUs > 5_050_000 ? 10 : 5);

/** The limit a job gets: the estimate with a margin for a price that changed. */
export const budgetFor = (estimate: number): number => Math.round((estimate * 1.25 + 0.01) * 1000) / 1000;

/** What the project's pictures and clips from paid services cost, in USD. */
export function projectSpend(project: Project): number {
  let sum = 0;
  const counted = new Set<string>();
  for (const scene of scenesOf(project)) {
    for (const c of scene.candidates) {
      if (c.cost_usd && !counted.has(c.id)) {
        counted.add(c.id);
        sum += c.cost_usd;
      }
    }
  }
  // Pictures are counted by their candidates; clips made from pictures by their assets.
  for (const asset of Object.values(project.assets) as MediaAsset[]) {
    if (asset.kind === "video" && asset.origin?.cost_usd) sum += asset.origin.cost_usd;
  }
  return Math.round(sum * 1000) / 1000;
}

/** The generators of a category and the default choice, loaded from the engine. */
export function useGenerators(category: "image" | "video"): [Generator[], GeneratorChoice | null, (c: GeneratorChoice) => void] {
  const client = useEngine((s) => s.client);
  const [list, setList] = useState<Generator[]>([]);
  const [choice, setChoice] = useState<GeneratorChoice | null>(null);
  useEffect(() => {
    if (!client) return;
    client.providers().then(
      (state) => {
        const found = generatorsOf(state, category);
        setList(found);
        setChoice((c) => c ?? defaultChoice(found));
      },
      () => setList([]),
    );
  }, [client, category]);
  return [list, choice, setChoice];
}

/** Job params for a chosen generator: its id, model and, for a paid one, a spending limit. */
export function choiceParams(generators: Generator[], choice: GeneratorChoice | null, units: number): Record<string, unknown> {
  if (!choice) return {};
  const found = generators.find((g) => g.info.id === choice.provider);
  const price = found ? priceOf(found.info, choice.model) : null;
  return { provider: choice.provider, model: choice.model, ...(price !== null ? { budget_usd: budgetFor(price * units) } : {}) };
}

/**
 * The generator for "a picture like this one" (IP-Adapter, ADR 0043): ComfyUI with an SDXL
 * preset, whatever generator is picked for ordinary pictures. FLUX presets skip the reference,
 * so they give way to SDXL-Lightning. Null when ComfyUI is not set up.
 */
export function likeChoice(generators: Generator[], choice: GeneratorChoice | null): GeneratorChoice | null {
  const comfy = generators.find((g) => g.info.id === "comfyui" && g.ready);
  if (!comfy) return null;
  const model = choice?.provider === "comfyui" ? choice.model || modelOf(comfy) : modelOf(comfy);
  return { provider: "comfyui", model: model && !model.startsWith("flux") ? model : "sdxl-lightning" };
}
