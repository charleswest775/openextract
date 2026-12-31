// Tests for re-running jobs that never got a machine (scripts/retry-dropped-jobs.mjs and its workflow):
// only those, never a job that failed, and never over a newer push's run.
// Run with: node --test scripts/retry-dropped-jobs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOST_TRIES, follow, neverStarted, nextStep } from './retry-dropped-jobs.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

// As GitHub's API gave them on 2026-12-27 (run 52176181128), cut to what's used
const DROPPED = { name: 'e2e (macos-latest)', status: 'completed', conclusion: 'cancelled', runner_id: 0, steps: [] };
const PASSED = { name: 'js (ubuntu-latest)', status: 'completed', conclusion: 'success', runner_id: 1000012996, steps: [{}, {}] };
const SKIPPED = { name: 'install (macos-latest)', status: 'completed', conclusion: 'skipped', runner_id: null, steps: [] };
const FAILED = { name: 'python (ubuntu-latest)', status: 'completed', conclusion: 'failure', runner_id: 1000013003, steps: [{}, {}] };
const STOPPED = { ...FAILED, name: 'e2e (windows-latest)', conclusion: 'cancelled' }; // ran out of time partway
const RUN = {
  id: 7, name: 'CI', status: 'completed', conclusion: 'failure', run_attempt: 1, workflow_id: 3, event: 'pull_request',
  head_branch: 'a-branch', head_repository: { id: 1 },
};
const step = (run = {}, jobs = [PASSED, DROPPED, SKIPPED], newest = 7) => nextStep({ run: { ...RUN, ...run }, jobs, newest });

test('a run whose only failures never got a machine is run again', () => {
  assert.deepEqual(step(), { do: 'rerun', why: 'never got a machine: e2e (macos-latest)' });
  assert.equal(neverStarted(DROPPED), true);
  for (const job of [PASSED, SKIPPED, FAILED, STOPPED]) assert.equal(neverStarted(job), false, job.name);
});

test('a job that really failed is never run again, even beside one that never started', () => {
  for (const job of [FAILED, STOPPED]) {
    const s = step({}, [PASSED, DROPPED, job]);
    assert.equal(s.do, 'stop');
    assert.equal(s.why, `really failed: ${job.name}`);
  }
});

test('it stops at a newer push, a cancelled or green run, and after the last try; it waits for one still going', () => {
  assert.match(step({}, undefined, 8).why, /^a newer push has its own run/);
  assert.equal(step({}, undefined, 8).do, 'stop');
  assert.equal(step({ conclusion: 'cancelled' }).do, 'stop');
  assert.equal(step({ conclusion: 'success' }, [PASSED]).do, 'stop');
  assert.equal(step({}, [PASSED]).do, 'stop');
  assert.equal(step({ run_attempt: MOST_TRIES - 1 }).do, 'rerun');
  assert.match(step({ run_attempt: MOST_TRIES }).why, /still no machine after 5 tries/);
  assert.equal(step({ status: 'queued', conclusion: null }).do, 'wait');
});

/** GitHub, answering for one run whose tries end as `tries` says; each is seen still going once first. */
function github(tries, { newest = [{ id: 7, head_repository: { id: 1 } }] } = {}) {
  let at = 0, looked = false;
  const asked = [];
  const api = async (where, method = 'GET') => {
    asked.push(`${method} ${where}`);
    if (method === 'POST') { at++; looked = false; return {}; }
    if (where === 'actions/runs/7') {
      if (at > 0 && !looked) { looked = true; return { ...RUN, status: 'in_progress', conclusion: null, run_attempt: at + 1 }; }
      return { ...RUN, conclusion: tries[at].every(j => ['success', 'skipped'].includes(j.conclusion)) ? 'success' : 'failure', run_attempt: at + 1 };
    }
    if (where.startsWith('actions/runs/7/jobs?')) return { jobs: tries[at] };
    if (where.startsWith('actions/workflows/3/runs?')) return { workflow_runs: newest };
    throw new Error(`unexpected ${where}`);
  };
  const waits = [];
  return { api, asked, waits, sleep: async ms => { waits.push(ms); }, reruns: () => asked.filter(a => a.startsWith('POST')) };
}
const quiet = () => {};

test('dropped twice, then green: two re-runs, waiting between looks', async () => {
  const g = github([[PASSED, DROPPED], [PASSED, DROPPED], [PASSED, { ...PASSED, name: DROPPED.name }]]);
  const end = await follow('7', { api: g.api, sleep: g.sleep, log: quiet });
  assert.equal(end.why, 'the run ended as success');
  assert.deepEqual(g.reruns(), Array(2).fill('POST actions/runs/7/rerun-failed-jobs'));
  assert.ok(g.waits.length >= 4 && g.waits.every(ms => ms >= 30_000), 'never asks GitHub over and over');
});

test('dropped, then a real failure: it stops there', async () => {
  const g = github([[DROPPED], [{ ...FAILED, name: DROPPED.name }]]);
  assert.equal((await follow('7', { api: g.api, sleep: g.sleep, log: quiet })).why, 'really failed: e2e (macos-latest)');
  assert.equal(g.reruns().length, 1);
});

test('never a machine: it gives up after the last try', async () => {
  const g = github(Array(9).fill([DROPPED]));
  assert.match((await follow('7', { api: g.api, sleep: g.sleep, log: quiet })).why, /still no machine/);
  assert.equal(g.reruns().length, MOST_TRIES - 1);
});

test('newer runs count only from the same copy of the repository, since forks reuse branch names', async () => {
  const fork = { id: 9, head_repository: { id: 2 } }, own = { id: 7, head_repository: { id: 1 } }, newer = { id: 8, head_repository: { id: 1 } };
  const other = github([[DROPPED], [PASSED]], { newest: [fork, own] });
  await follow('7', { api: other.api, sleep: other.sleep, log: quiet });
  assert.equal(other.reruns().length, 1);
  const pushed = github([[DROPPED]], { newest: [newer, own] });
  await follow('7', { api: pushed.api, sleep: pushed.sleep, log: quiet });
  assert.deepEqual(pushed.reruns(), []);
  assert.ok(pushed.asked.some(a => /branch=a-branch&event=pull_request/.test(a)));
});

test('the workflow follows workflows that exist, never Release, and runs nothing from a pull request', () => {
  const yml = read('.github/workflows/retry-dropped-jobs.yml');
  const names = /workflows: \[(.*)\]/.exec(yml)[1].split(',').map(n => n.trim());
  const files = fs.readdirSync(path.join(root, '.github/workflows'));
  const all = files.map(f => /^name: *(.+)$/m.exec(read(`.github/workflows/${f}`))?.[1].trim());
  for (const n of names) assert.ok(all.includes(n), `no workflow is called "${n}"`);
  assert.ok(names.includes('CI') && !names.includes('Release'));
  // Its token can re-run workflows, and a fork's pull request sets it off: main's code only, and
  // nothing a pull request can word (a branch name, a title) in it.
  assert.doesNotMatch(yml, /\bref:|head_branch|head_sha|display_title|pull_request/);
  assert.deepEqual([...yml.matchAll(/github\.event\.[\w.]+/g)].map(([m]) => m).sort(),
    ['github.event.workflow_run.conclusion', 'github.event.workflow_run.id', 'github.event.workflow_run.id']);
  assert.match(yml, /\npermissions:\n  actions: write\n  contents: read\n\n/);
});
