// Tests for which CI jobs a pull request needs (scripts/ci-scope.mjs), and that ci.yml uses it safely.
// Run with: node --test scripts/ci-scope.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { websiteOnly } from './ci-scope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('only a pull request whose every file is the website\'s is website-only', () => {
  assert.equal(websiteOnly(['website/static/privacy.html'], 1), true);
  assert.equal(websiteOnly(['website/static/api/_lib/ask.js', 'website/static/index.html'], 2), true);
  for (const other of ['src/App.tsx', 'python/main.py', 'scripts/ask.test.mjs', 'CHANGELOG.md', 'package.json',
    '.github/workflows/ci.yml', 'website.md', 'websites/x.html', 'src/website/x.ts', 'website/../src/App.tsx']) {
    assert.equal(websiteOnly(['website/static/index.html', other], 2), false, other);
  }
});

test('a file moved out of the app counts as the app\'s: its old name is on the list', () => {
  assert.equal(websiteOnly(['website/static/x.js', 'src/lib/x.ts'], 1), false);
});

test('nothing listed, or fewer files than the pull request has: everything runs', () => {
  assert.equal(websiteOnly([], 0), false);
  assert.equal(websiteOnly(['website/static/index.html'], 2), false);
  assert.equal(websiteOnly(['website/static/index.html'], NaN), false);
});

test('as CI runs it: a list on stdin, a line for GITHUB_OUTPUT', () => {
  const run = (input, ...args) => spawnSync(process.execPath, [path.join(root, 'scripts/ci-scope.mjs'), ...args], { input, encoding: 'utf8' }).stdout;
  assert.equal(run('website/static/a.html\nwebsite/static/b.css\n', '--files', '2'), 'website_only=true\n');
  assert.equal(run('website/static/a.html\nsrc/a.ts\n', '--files', '2'), 'website_only=false\n');
  assert.equal(run('website/static/a.html\n'), 'website_only=false\n');
  assert.equal(run('', '--files', '0'), 'website_only=false\n');
});

test('ci.yml: python and e2e are skipped only on a clear yes, never because the scope job failed; js and check always run', () => {
  const yml = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = name => new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z0-9-]*:\\n|$)`).exec(yml)[1];
  for (const name of ['python', 'e2e']) {
    assert.match(job(name), /\n? {4}needs: scope\n/, name);
    assert.match(job(name), / {4}if: \$\{\{ !cancelled\(\) && needs\.scope\.outputs\.website_only != 'true' \}\}\n/, name);
  }
  for (const name of ['js', 'check']) assert.doesNotMatch(job(name), /needs:/, name);
});
