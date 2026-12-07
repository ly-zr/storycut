import { useEffect } from "react";
import type { Job } from "../engine/types";
import { setBordersSource, type BordersSnapshot } from "../motion/map/history";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { applyJobs } from "./wizard";

/** Submits a job for the open project and puts it into the job list right away. */
export async function submitProjectJob(kind: string, params: Record<string, unknown>): Promise<Job> {
  const project = useProject.getState().project;
  const job = await requireClient().submitJob(kind, params, project?.id);
  useEngine.getState().upsertJob(job);
  return job;
}

export const useJob = (id: string | null | undefined): Job | undefined =>
  useEngine((s) => (id ? s.jobs[id] : undefined));

/** Writes results of finished jobs into the open project, whichever screen is shown. */
export function useApplyJobResults(): void {
  const jobs = useEngine((s) => s.jobs);
  const project = useProject((s) => s.project);
  useEffect(() => {
    if (!project) return;
    const next = applyJobs(project, jobs);
    if (next) useProject.getState().update(() => next);
  }, [jobs, project]);
}

/** Resolves when a job is done, failed or cancelled (from the live job list). */
export function waitForJob(id: string): Promise<Job> {
  return new Promise((resolve) => {
    const settled = (job: Job | undefined) => job && ["done", "failed", "cancelled"].includes(job.status);
    const now = useEngine.getState().jobs[id];
    if (settled(now)) return resolve(now!);
    const stop = useEngine.subscribe((state) => {
      const job = state.jobs[id];
      if (settled(job)) {
        stop();
        resolve(job!);
      }
    });
  });
}

/**
 * Historical borders of maps come from the open project (ADR 0025): the snapshot file if the
 * project has it, otherwise a maps.borders job fetches it first.
 */
export function useBordersSource(): void {
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory);
  useEffect(() => {
    if (!client?.readMedia || !directory) {
      setBordersSource(null);
      return;
    }
    const readMedia = client.readMedia.bind(client);
    const read = async (path: string): Promise<BordersSnapshot> => JSON.parse(await (await readMedia(directory, path)).text()) as BordersSnapshot;
    setBordersSource(async (req) => {
      try {
        return await read(req.path);
      } catch {
        // Not in the project yet: fetched below.
      }
      const job = await submitProjectJob("maps.borders", { directory, path: req.path, area: req.area, dates: req.dates });
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      return read(req.path);
    });
  }, [client, directory]);
}
