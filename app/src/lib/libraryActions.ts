// Actions of the media library and the "Replace" dialog on the open project (ADR 0015).

import type { ImportSource } from "../engine/api";
import type { Job, LibraryAsset, MediaAsset, MediaCandidate } from "../engine/types";
import { requireClient, useEngine } from "../state/engineStore";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { newId } from "./editorActions";
import { submitProjectJob, waitForJob } from "./jobs";
import { addImported, chooseForScenes, insertAsset, replaceClipAsset, targetTrack, type ImportedItem, type ImportOutcome } from "./library";
import { assetFor } from "./storyboard";

const jobFailure = (job: Job): Error => new Error(job.error || job.status);

/** Imports the user's files into the project; returns the new assets and the files that failed. */
export async function importFiles(files: ImportSource[]): Promise<Omit<ImportOutcome, "project">> {
  const client = requireClient();
  const { directory, project } = useProject.getState();
  if (!client.importMedia || !directory) throw new Error("this engine cannot import files");
  const job = await client.importMedia(directory, files, project?.id);
  useEngine.getState().upsertJob(job);
  const done = await waitForJob(job.id);
  if (done.status !== "done") throw jobFailure(done);
  const items = (done.result?.items ?? []) as unknown as ImportedItem[];
  let outcome: ImportOutcome | null = null;
  useProject.getState().update((p) => {
    outcome = addImported(p, items);
    return outcome.project;
  });
  const { assetIds, failed } = outcome ?? addImported(useProject.getState().project!, items);
  return { assetIds, failed };
}

/** Downloads a candidate (once) and adds it to the project's assets; returns the asset id. */
export async function downloadCandidate(candidate: MediaCandidate): Promise<string> {
  const { directory } = useProject.getState();
  if (!directory) throw new Error("no project");
  const job = await submitProjectJob("media.download", { directory, candidate });
  const done = await waitForJob(job.id);
  if (done.status !== "done" || !done.result) throw jobFailure(done);
  let id = "";
  useProject.getState().update((p) => {
    const assets: Record<string, unknown> = { ...p.assets };
    id = assetFor(assets, candidate, done.result as never);
    return { ...p, assets };
  });
  return id;
}

/**
 * Puts the asset into the clip instead of its picture, as one undo step. The clip's scenes
 * now show it too, so assembling again keeps the choice. False when it does not fit.
 */
export function replaceWith(clipId: string, assetId: string, candidateId: string | null = null): boolean {
  const { project, update, edit } = useProject.getState();
  if (!project) return false;
  const asset = project.assets[assetId] as MediaAsset | undefined;
  const clip = project.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!asset || !clip || asset.kind === ("audio" as string)) return false;
  const resolution = project.settings.resolution;
  if (!replaceClipAsset(project.timeline, clipId, asset, resolution)) return false;
  // The scenes change outside the timeline, so the history is kept.
  update((p) => chooseForScenes(p, clip, assetId, candidateId));
  return edit("history.replace", (tl) => replaceClipAsset(tl, clipId, asset, resolution));
}

/** Puts an asset onto a track (the usual one when null) at a time; selects the new clip. */
export function insertAt(asset: LibraryAsset, trackId: string | null, atUs: number): boolean {
  const { project, edit } = useProject.getState();
  if (!project) return false;
  const track = targetTrack(project.timeline, asset.kind, trackId);
  if (!track) return false;
  let created = "";
  const ok = edit("history.insert", (tl) => {
    const result = insertAsset(tl, track.id, asset, atUs, newId, project.settings.resolution);
    created = result?.clipId ?? "";
    return result?.timeline ?? null;
  });
  if (ok) useEditor.getState().select([created]);
  return ok;
}

export const insertAtPlayhead = (asset: LibraryAsset): boolean => insertAt(asset, null, usePlayhead.getState().time_us);
