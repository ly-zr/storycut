// Proxies for the preview (ADR 0010): the editor asks the engine for light copies of the
// pictures and videos on the timeline, and writes their paths into the assets when done.

import { useEffect, useState } from "react";
import type { MediaAsset, Project } from "../engine/types";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { submitProjectJob, useJob } from "./jobs";

export interface ProxyRequest {
  id: string;
  kind: "image" | "video";
  path: string;
  width: number | null;
  height: number | null;
}

/** Pictures and videos of the project without a proxy that were not checked yet. */
export function assetsWithoutProxy(project: Project, checked: ReadonlySet<string>): ProxyRequest[] {
  const out: ProxyRequest[] = [];
  for (const asset of Object.values(project.assets) as { kind: string }[]) {
    if (asset.kind !== "image" && asset.kind !== "video") continue;
    const media = asset as MediaAsset;
    if (media.proxy_path || checked.has(media.id)) continue;
    out.push({ id: media.id, kind: media.kind, path: media.path, width: media.width ?? null, height: media.height ?? null });
  }
  return out;
}

/** Writes proxy paths from a media.proxy result into the assets (null: no proxy needed). */
export function applyProxies(project: Project, proxies: Record<string, string | null>): Project | null {
  let assets: Project["assets"] | null = null;
  for (const [id, path] of Object.entries(proxies)) {
    const asset = project.assets[id] as MediaAsset | undefined;
    if (!path || !asset || asset.proxy_path === path) continue;
    assets ??= { ...project.assets };
    assets[id] = { ...asset, proxy_path: path };
  }
  return assets ? { ...project, assets } : null;
}

/** Asset ids already sent for proxies in this session, per project folder. */
const checkedByProject = new Map<string, Set<string>>();

/** Keeps proxies of the open project's media up to date while the editor is shown. */
export function useProxies(): void {
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project);
  const directory = useProject((s) => s.directory);
  // "pending" while the job is being submitted.
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const enabled = !!client?.capabilities.proxies;

  useEffect(() => {
    if (!enabled || !project || !directory || jobId) return;
    let checked = checkedByProject.get(directory);
    if (!checked) checkedByProject.set(directory, (checked = new Set()));
    const wanted = assetsWithoutProxy(project, checked).slice(0, 2000);
    if (!wanted.length) return;
    for (const asset of wanted) checked.add(asset.id);
    setJobId("pending");
    submitProjectJob("media.proxy", { directory, assets: wanted })
      .then((submitted) => setJobId(submitted.id))
      .catch(() => {
        setJobId(null);
        for (const asset of wanted) checked.delete(asset.id);
      });
  }, [enabled, project, directory, jobId]);

  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status !== "done" && job.status !== "failed" && job.status !== "cancelled") return;
    setJobId(null);
    const proxies = (job.result?.proxies ?? {}) as Record<string, string | null>;
    const next = applyProxies(useProject.getState().project!, proxies);
    if (next) useProject.getState().update(() => next);
  }, [job, jobId]);
}
