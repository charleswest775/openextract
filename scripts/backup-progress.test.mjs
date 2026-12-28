// How Back up my iPhone says how much it has copied (src/lib/backupProgress.ts). A backup that
// starts from the last one often copies under a megabyte, which said "0 MB copied".
// Run with: node --test scripts/backup-progress.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { formatCopied, formatQuiet, quietFor, QUIET_AFTER_MS } = loadTs('src/lib/backupProgress.ts');

test('under a megabyte shows in KB, never as 0', () => {
  assert.equal(formatCopied(1), '1 KB copied');
  assert.equal(formatCopied(25_600), '26 KB copied');
  assert.equal(formatCopied(999_499), '999 KB copied');
  assert.equal(formatCopied(999_500), '1 MB copied');
});

test('megabytes and gigabytes read as before', () => {
  assert.equal(formatCopied(1e6), '1 MB copied');
  assert.equal(formatCopied(734_200_000), '734 MB copied');
  assert.equal(formatCopied(1e9), '1.00 GB copied');
  assert.equal(formatCopied(12_345_678_901), '12.35 GB copied');
});

// ── A backup that has gone quiet while copying (OE-386) ──────────────────────

const MIN = 60_000;
const quiet = (over) => quietFor({ phase: 'backing_up', bytesDone: 10.88e9, lastHeard: 1000, now: 1000, ...over });

test('quiet is worth saying from 5 minutes, and not before', () => {
  assert.equal(QUIET_AFTER_MS, 5 * MIN);
  assert.equal(quiet({}), null);
  assert.equal(quiet({ now: 1000 + 5 * MIN - 1 }), null);
  assert.equal(quiet({ now: 1000 + 5 * MIN }), 5 * MIN);
  assert.equal(quiet({ now: 1000 + 20 * MIN }), 20 * MIN);
});

test('something arriving ends it, even before the clock ticks again', () => {
  assert.equal(quiet({ lastHeard: 1000 + 20 * MIN, now: 1000 + 20 * MIN - 4000 }), null);
});

test('only while files copy: not before the first one, nor while finishing', () => {
  const now = 1000 + 60 * MIN;
  for (const phase of [undefined, 'negotiating', 'waiting', 'reusing', 'passcode', 'preparing', 'finalizing']) {
    assert.equal(quiet({ phase, now }), null, String(phase));
  }
  assert.equal(quiet({ bytesDone: 0, now }), null);
  assert.equal(quiet({ bytesDone: undefined, now }), null);
});

test('how long, in whole minutes that never overstate it', () => {
  assert.equal(formatQuiet(MIN), '1 minute');
  assert.equal(formatQuiet(5 * MIN), '5 minutes');
  assert.equal(formatQuiet(7 * MIN - 1), '6 minutes');
  assert.equal(formatQuiet(60 * MIN), '1 hour');
  assert.equal(formatQuiet(61 * MIN), '1 hour 1 minute');
  assert.equal(formatQuiet(125 * MIN), '2 hours 5 minutes');
});
