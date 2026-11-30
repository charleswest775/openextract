// Tests for the "getting ready" card on Back up my iPhone (src/components/backup/GettingReady.tsx):
// the checklist ticks what the iPhone has asked for (the engine's _SETUP_STEPS in
// python/device_backup.py, so the two lists must agree), a sliding bar instead of a percentage,
// a line that changes every few seconds, and a note once it has taken a minute. Never a
// percentage, a time left or "almost done": the iPhone doesn't report its progress here.
// Run with: node --test scripts/getting-ready.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs, root } from './test-helpers/load-ts.mjs';

// useState/useEffect stand-ins: one render, effects collected so a test can run them.
function hooks() {
  const effects = [];
  return {
    effects,
    R: {
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: (fn) => { effects.push(fn); },
    },
  };
}

function render(props) {
  const { R } = hooks();
  const GettingReady = loadTs('src/components/backup/GettingReady.tsx', { stubs: { react: R } }).default;
  return renderToStaticMarkup(GettingReady(props)).replaceAll('&#x27;', "'");
}

const ticked = (html) => [...html.matchAll(/data-step="([a-z_]+)" data-done="true"/g)].map((m) => m[1]);

test('the checklist ticks the steps the iPhone has asked for, and only those', () => {
  assert.deepEqual(ticked(render({ steps: [], passcodeEntered: true, elapsed: 0 })), []);
  assert.deepEqual(ticked(render({ steps: ['last_backup'], passcodeEntered: true, elapsed: 0 })), ['last_backup']);
  assert.deepEqual(ticked(render({ steps: ['last_backup', 'free_space', 'folder'], passcodeEntered: true, elapsed: 0 })),
    ['last_backup', 'gathering', 'free_space', 'folder']);
});

test('"Passcode entered" shows only when it was', () => {
  assert.match(render({ steps: [], passcodeEntered: true, elapsed: 0 }), /Passcode entered/);
  assert.doesNotMatch(render({ steps: ['folder'], passcodeEntered: false, elapsed: 0 }), /Passcode entered/);
});

const order = (html) => [...html.matchAll(/data-step="([a-z_]+)"/g)].map((m) => m[1]);
const spinning = (html) => html.match(/data-step="([a-z_]+)"[^>]*data-current="true"/)?.[1];

test('gathering its files sits where a real iPhone does it: after the earlier backup, before the free space', () => {
  assert.deepEqual(order(render({ steps: [], passcodeEntered: true, elapsed: 0 })),
    ['last_backup', 'gathering', 'free_space', 'folder']);
});

test('it ticks top to bottom, with the spinner on the first step not done yet', () => {
  assert.equal(spinning(render({ steps: [], passcodeEntered: true, elapsed: 0 })), 'last_backup');
  const gathering = render({ steps: ['last_backup'], passcodeEntered: true, elapsed: 0 });
  assert.equal(spinning(gathering), 'gathering');
  assert.match(gathering, /Your iPhone is gathering its files/);
  // The free space comes once the iPhone has gathered its files: everything above it ticks too
  const freeSpace = render({ steps: ['last_backup', 'free_space'], passcodeEntered: true, elapsed: 0 });
  assert.deepEqual(ticked(freeSpace), ['last_backup', 'gathering', 'free_space']);
  assert.equal(spinning(freeSpace), 'folder');
  assert.match(freeSpace, /Your iPhone gathered its files/);
  // A step the iPhone didn't ask for never leaves a gap above a ticked one
  assert.deepEqual(ticked(render({ steps: ['folder'], passcodeEntered: true, elapsed: 0 })),
    ['last_backup', 'gathering', 'free_space', 'folder']);
});

test('a bar that slides, not a percentage', () => {
  const html = render({ steps: ['last_backup'], passcodeEntered: true, elapsed: 5000 });
  assert.match(html, /animate-slide-across/);
  assert.match(html, /motion-reduce:/, 'reduced motion gets a gentler animation');
  assert.doesNotMatch(html, /\d+%|almost|left|remaining|seconds to go/i);
});

test('after a minute it says a long wait is normal', () => {
  assert.doesNotMatch(render({ steps: [], passcodeEntered: true, elapsed: 59_000 }), /data-long-wait/);
  const html = render({ steps: [], passcodeEntered: true, elapsed: 60_000 });
  assert.match(html, /data-long-wait[^>]*>Still getting ready\. On a full iPhone this can take a few minutes\. It hasn't stopped\./);
});

test('the line under the bar changes on a timer, and the timer stops when the card goes', () => {
  const { R, effects } = hooks();
  const GettingReady = loadTs('src/components/backup/GettingReady.tsx', { stubs: { react: R } }).default;
  GettingReady({ steps: [], passcodeEntered: true, elapsed: 0 });
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  const timers = [];
  globalThis.setInterval = (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; };
  globalThis.clearInterval = (id) => { timers[id].cleared = true; };
  try {
    const cleanup = effects.map((fn) => fn()).find(Boolean);
    assert.equal(timers.length, 1);
    assert.ok(timers[0].ms >= 4000 && timers[0].ms <= 10000, 'slow enough to read');
    cleanup();
    assert.equal(timers[0].cleared, true);
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  }
});

test('the checklist uses the same step names as the engine', () => {
  const engine = fs.readFileSync(path.join(root, 'python/device_backup.py'), 'utf8');
  const block = engine.slice(engine.indexOf('_SETUP_STEPS = {'), engine.indexOf('}', engine.indexOf('_SETUP_STEPS = {')));
  const names = [...block.matchAll(/:\s*"([a-z_]+)"/g)].map((m) => m[1]);
  const card = fs.readFileSync(path.join(root, 'src/components/backup/GettingReady.tsx'), 'utf8');
  const cardNames = [...card.matchAll(/step: '([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(cardNames, names);
});
