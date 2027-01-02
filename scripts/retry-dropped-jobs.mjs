// Re-runs a workflow run whose only failures are jobs that never got a machine
// (.github/workflows/retry-dropped-jobs.yml).
//
// GitHub is short of macOS runners. A job that waits about 15 minutes for one is dropped: it ends as
// "cancelled" without a machine or a single step, and the run as "failure", though nothing was tested.
// 18 of the 48 macOS jobs in CI's 40 runs up to 2026-12-27 went that way, each re-run by hand.
//
// It stops as soon as a job really failed, so a failing test is never tried again until it passes, and
// when a newer push has its own run, which a re-run would cancel (they share a concurrency group).
//
// It waits for each re-run itself, because GitHub may not start a workflow again for something its own
// token did.
//
//   node scripts/retry-dropped-jobs.mjs <run id>     (uses gh and $GITHUB_REPOSITORY)
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The first try and four more: about an hour and a quarter at worst. */
export const MOST_TRIES = 5;
const LOOK_EVERY_MS = 60_000;

/** Never given a machine. A job stopped by a newer push looks the same, but its run is "cancelled", not "failure". */
export function neverStarted(job) {
  return job.conclusion === 'cancelled' && !job.runner_id && !(job.steps ?? []).length;
}

/** What to do about a run: 'wait', 'rerun' or 'stop', and why. `newest` is its branch's newest run of the workflow. */
export function nextStep({ run, jobs, newest }) {
  if (run.status !== 'completed') return { do: 'wait', why: `try ${run.run_attempt} is ${run.status}` };
  if (run.conclusion !== 'failure') return { do: 'stop', why: `the run ended as ${run.conclusion}` };
  const unfinished = jobs.filter(j => !['success', 'skipped', 'neutral'].includes(j.conclusion));
  const failed = unfinished.filter(j => !neverStarted(j));
  if (failed.length) return { do: 'stop', why: `really failed: ${failed.map(j => j.name).join(', ')}` };
  if (!unfinished.length) return { do: 'stop', why: 'no job to run again' };
  const names = unfinished.map(j => j.name).join(', ');
  if (newest !== run.id) return { do: 'stop', why: `a newer push has its own run (never got a machine: ${names})` };
  if (run.run_attempt >= MOST_TRIES) return { do: 'stop', why: `still no machine after ${run.run_attempt} tries: ${names}` };
  return { do: 'rerun', why: `never got a machine: ${names}` };
}

/** Follows run `id` until there's nothing more to do. `api(path, method)` answers GitHub's JSON. */
export async function follow(id, { api, sleep, log = console.log }) {
  for (;;) {
    const run = await api(`actions/runs/${id}`);
    let jobs = [], newest = null;
    if (run.status === 'completed' && run.conclusion === 'failure') {
      jobs = (await api(`actions/runs/${id}/jobs?filter=latest&per_page=100`)).jobs;
      const query = new URLSearchParams({ branch: run.head_branch, event: run.event, per_page: '30' });
      // Forks can use the same branch name, so only runs from the same copy of the repository count.
      newest = (await api(`actions/workflows/${run.workflow_id}/runs?${query}`)).workflow_runs
        .find(r => r.head_repository?.id === run.head_repository?.id)?.id ?? null;
    }
    const step = nextStep({ run, jobs, newest });
    log(`${run.name}, try ${run.run_attempt}: ${step.do} (${step.why})`);
    if (step.do === 'stop') return step;
    if (step.do === 'rerun') await api(`actions/runs/${id}/rerun-failed-jobs`, 'POST');
    // Also after a re-run: for a moment GitHub still answers with the try before.
    await sleep(LOOK_EVERY_MS);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const id = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (!/^\d+$/.test(id ?? '') || !repo) {
    console.error('usage: GITHUB_REPOSITORY=<owner/name> node scripts/retry-dropped-jobs.mjs <run id>');
    process.exit(2);
  }
  const api = (where, method = 'GET') => {
    const out = execFileSync('gh', ['api', '--method', method, `repos/${repo}/${where}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.trim() ? JSON.parse(out) : {};
  };
  await follow(id, { api, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
}
