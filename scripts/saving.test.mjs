// The one progress card for every save (src/lib/saving.ts, savingWords.ts; drawn by Notices.tsx).
// Run with: node --test scripts/saving.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const bridge = fakeBridge({}); // saveData.ts looks for the preload bridge when loaded
const { newSave, saveAfter } = loadTs('src/lib/saving.ts');
const { saveStatus } = loadTs('src/lib/savingWords.ts');
bridge.restore();

const engine = params => ({ method: 'export.progress', params: { failed: 0, ...params } });
const pdf = params => ({ method: 'pdf.progress', params: { part: 1, parts: 1, ...params } });
const after = (area, ...notes) => saveStatus(notes.reduce(saveAfter, { ...newSave(1, area), started: true }));

test('each counted save says what it is on, and how many there are', () => {
  const cases = [
    ['voicemail', 'voicemail', 'Saving 13 of 40 voicemails…'], ['photos', 'photos', 'Saving 13 of 40 photos and videos…'],
    ['voice_memos', 'voice_memos', 'Saving 13 of 40 recordings…'], ['notes', 'notes', 'Saving 13 of 40 notes…'],
    ['messages', 'chat_media', 'Saving 13 of 40 files…'], ['whatsapp', 'chat_media', 'Saving 13 of 40 files…'],
    ['timeline', 'person', 'Saving 13 of 40 messages, calls and files…'],
  ];
  for (const [area, kind, text] of cases) {
    assert.deepEqual(after(area, engine({ kind, done: 12, total: 40 })), { text, percent: 30, failures: undefined });
  }
  assert.match(after('files', engine({ kind: 'files', done: 12, total: 40 })).text, /40 files…$/);
  assert.match(after('export', engine({ kind: 'bundle', done: 12, total: 40 })).text, /40 records…$/);
  assert.equal(after('photos', engine({ kind: 'photos', done: 12, total: 40, failed: 3 })).failures, "3 couldn't be copied");
});

test('a save with nothing to count still says what it is doing, without a made-up number', () => {
  for (const area of ['contacts', 'calls', 'podcasts', 'calendar', 'browser_history', 'record_recovery', 'timeline', 'export', 'messages']) {
    const { text, percent } = after(area);
    assert.match(text, /^Saving.*…$/);
    assert.equal(percent, null, area);
  }
});

test('a PDF of any kind says when it is being made', () => {
  assert.deepEqual(after('calls', pdf({ kind: 'calls' })), { text: 'Saving calls…', percent: null });
  assert.deepEqual(after('calls', pdf({ kind: 'calls', printing: { file: 1, files: 1 } })), { text: 'Making the PDF…', percent: null });
  assert.equal(after('notes', pdf({ kind: 'notes', printing: { file: 2, files: 5 } })).text, 'Making PDF 2 of 5…');
  assert.equal(after('timeline', pdf({ kind: 'timeline', printing: { file: 1, files: 1 } })).text, 'Making the PDF…');
  assert.deepEqual(after('timeline', engine({ kind: 'person', done: 40, total: 40 }), pdf({ kind: 'person', printing: { file: 1, files: 1 } })),
    { text: 'Making the PDF…', percent: 80 });
  // The bar never goes back when the PDF starts being made
  assert.equal(after('timeline', pdf({ kind: 'person' }), engine({ kind: 'person', done: 40, total: 40 })).percent, 80);
  assert.equal(after('messages', pdf({ kind: 'messages', part: 2, parts: 5 })).text, 'Saving PDF 2 of 5…');
});

test("another save's updates don't show on this one", () => {
  const save = { ...newSave(1, 'voicemail'), started: true };
  for (const other of [engine({ kind: 'photos', done: 1, total: 2 }), pdf({ kind: 'calls' }), { method: 'backup.progress', params: {} }, null]) {
    assert.equal(saveAfter(save, other), save);
  }
  assert.equal(saveAfter({ ...save, started: false }, engine({ kind: 'voicemail', done: 1, total: 2 })).counts, null);
});

test('it shows two seconds after the folder is chosen, not while the person is choosing, and goes when the save is over', t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const listeners = new Set();
  globalThis.window = { openextract: { onNotification: cb => { listeners.add(cb); return () => listeners.delete(cb); } } };
  t.after(() => { delete globalThis.window; });
  const { beginSave, currentSaves, savePlaceChosen } = loadTs('src/lib/saving.ts');
  const due = () => currentSaves().filter(s => s.due).length;
  const over = beginSave('voicemail');
  mock.timers.tick(60_000);
  assert.equal(due(), 0, 'still in the dialogs');
  savePlaceChosen();
  mock.timers.tick(1999);
  assert.equal(due(), 0);
  mock.timers.tick(1);
  assert.equal(due(), 1);
  listeners.forEach(cb => cb(engine({ kind: 'voicemail', done: 5, total: 10 })));
  assert.equal(currentSaves()[0].counts.done, 5);
  over();
  assert.deepEqual(currentSaves(), []);
  assert.equal(listeners.size, 0);
  // A quick one never shows
  const quick = beginSave('calls');
  savePlaceChosen();
  mock.timers.tick(500);
  quick();
  mock.timers.tick(5000);
  assert.equal(due(), 0);
});

test('the card has a bar that fills, or one that only moves', t => {
  const b = fakeBridge({});
  t.after(b.restore);
  const { SavingCards } = loadTs('src/components/shared/Notices.tsx');
  const draw = save => renderToStaticMarkup(createElement(SavingCards, { saves: [save] }));
  const base = { ...newSave(1, 'voicemail'), started: true, due: true };
  assert.match(draw(saveAfter(base, engine({ kind: 'voicemail', done: 12, total: 40 }))), /Saving 13 of 40 voicemails….*aria-valuenow="30".*width:30%/s);
  const moving = draw(base);
  assert.match(moving, /Saving voicemails….*save-progress-moving/s);
  assert.doesNotMatch(moving, /aria-valuenow/);
});
