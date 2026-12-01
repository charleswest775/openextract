// How Back up my iPhone says how much it has copied (src/lib/backupProgress.ts). A backup that
// starts from the last one often copies under a megabyte, which said "0 MB copied".
// Run with: node --test scripts/backup-progress.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { formatCopied } = loadTs('src/lib/backupProgress.ts');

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
