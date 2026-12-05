import { useEffect } from "react";
import type { Job } from "../engine/types";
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
