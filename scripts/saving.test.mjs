// The one progress card for every save (src/lib/saving.ts, savingWords.ts; drawn by Notices.tsx).
// Run with: node --test scripts/saving.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const bridge = fakeBridge({}); // saveData.ts looks for the preload bridge when loaded
const { newSave, saveAfter, isBehind, beginSave, savePlaceChosen, askedDuringSave, currentSaves } = loadTs('src/lib/saving.ts');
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
    ['messages', 'chat_pictures', 'Saving 13 of 40 photos and videos…'], ['whatsapp', 'chat_pictures', 'Saving 13 of 40 photos and videos…'],
    ['timeline', 'person', 'Saving 13 of 40 messages, calls and files…'],
  ];
  for (const [area, kind, text] of cases) {
    assert.deepEqual(after(area, engine({ kind, done: 12, total: 40 })), { text, percent: 30, failures: undefined });
  }
  assert.match(after('files', engine({ kind: 'files', done: 12, total: 40 })).text, /40 files…$/);
  assert.match(after('export', engine({ kind: 'bundle', done: 12, total: 40 })).text, /40 records…$/);
  assert.equal(after('photos', engine({ kind: 'photos', done: 12, total: 40, failed: 3 })).failures, "3 couldn't be copied");
});

test('what has to wait for a save is said on its card, and only while it waits', t => {
  const window = fakeBridge({});
  t.after(() => window.restore());
  const none = askedDuringSave('open_backup');
  assert.deepEqual(currentSaves(), [], 'with no save there is nothing to wait for');
  none();
  const over = beginSave('photos');
  askedDuringSave('open_backup');
  assert.equal(currentSaves()[0].waiting, undefined, 'nor while the person is still choosing a folder');
  mock.timers.enable({ apis: ['setTimeout'] });
  savePlaceChosen();
  const card = () => saveStatus(currentSaves()[0]).waiting;
  for (const [method, says] of [['open_backup', /^The backup you chose opens/], ['backup.list_devices', /looks for your iPhone/], ['backup.start', /^The backup of your iPhone starts/]]) {
    const answered = askedDuringSave(method);
    assert.match(card(), says);
    assert.match(card(), /when this is done\.$/);
    answered();
    assert.equal(card(), undefined);
  }
  // The screens are answered meanwhile, and a search the app does by itself isn't the person's
  for (const [method, params] of [['list_photos'], ['get_messages'], ['export_photos'], ['backup.list_devices', { quiet: true }]]) {
    askedDuringSave(method, params);
    assert.equal(card(), undefined, method);
  }
  mock.timers.reset();
  over();
});

test('a second save says that it comes after the first, until it is its turn', () => {
  const [one, two] = [1, 2].map(id => ({ ...newSave(id, 'photos'), started: true }));
  assert.deepEqual([isBehind(one, [one, two]), isBehind(two, [one, two]), isBehind(two, [two])], [false, true, false]);
  assert.deepEqual(saveStatus(two, true), { text: 'This save starts when the one before it is done…', percent: null });
  assert.equal(isBehind(saveAfter(two, engine({ kind: 'photos', done: 1, total: 4 })), [one, two]), false);
});

test('a save with nothing to count still says what it is doing, without a made-up number', () => {
  for (const area of ['contacts', 'calls', 'podcasts', 'calendar', 'browser_history', 'record_recovery', 'timeline', 'export', 'messages']) {
    const { text, percent } = after(area);
    assert.match(text, /^Saving.*…$/);
    assert.equal(percent, null, area);
  }
});

test('photos and videos only: which chat it is looking in first, with no share of a total nobody knows yet', () => {
  const lookup = (done, total) => engine({ kind: 'chat_lookup', done, total });
  assert.deepEqual(after('messages', lookup(2, 97)), { text: 'Looking for photos and videos in conversation 3 of 97…', percent: null });
  assert.equal(after('whatsapp', lookup(97, 97)).text, 'Looking for photos and videos in chat 97 of 97…');
  assert.equal(after('messages', lookup(0, 1)).text, 'Looking for photos and videos in the conversation…');
  // One person's, saved from People
  assert.equal(after('timeline', lookup(1, 2)).text, 'Looking for photos and videos in conversation 2 of 2…');
  assert.equal(after('timeline', lookup(2, 2), engine({ kind: 'chat_pictures', done: 4, total: 9 })).text, 'Saving 5 of 9 photos and videos…');
  assert.equal(after('messages', lookup(97, 97), engine({ kind: 'chat_pictures', done: 0, total: 1 })).text, 'Saving 1 of 1 photo or video…');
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

test('until a folder is chosen it says to choose one, and nothing says it is saving', t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  globalThis.window = { openextract: { onNotification: () => () => {} } };
  t.after(() => { delete globalThis.window; });
  // One copy of saving.ts for the store and what draws it
  const saving = loadTs('src/lib/saving.ts');
  const stubs = { '../../lib/saving': saving };
  const { SavingCards } = loadTs('src/components/shared/Notices.tsx', { stubs });
  const { SaveButton } = loadTs('src/components/shared/SaveDialog.tsx', { stubs });
  const card = () => renderToStaticMarkup(createElement(SavingCards, { saves: saving.currentSaves() }));
  const button = () => renderToStaticMarkup(createElement(SaveButton, { busy: true, label: 'Save 12 messages', onClick: () => {} }));

  const over = saving.beginSave('timeline');
  assert.equal(card(), '', 'the payment step may still be up');
  assert.match(button(), /disabled.*Save 12 messages/s);
  saving.savePlaceAsked();
  assert.match(card(), /Choose where to save/);
  assert.match(button(), /Save 12 messages/);
  assert.doesNotMatch(card() + button(), /Saving/);
  saving.savePlaceChosen();
  assert.equal(card(), '', 'a quick save only says that it is saved');
  assert.match(button(), /disabled.*Saving…/s);
  mock.timers.tick(2000);
  assert.match(card(), /Saving….*progressbar/s);
  over();
  assert.equal(card(), '');
  // The folder window closed without a choice
  const cancelled = saving.beginSave('notes');
  saving.savePlaceAsked();
  cancelled();
  assert.equal(card(), '');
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

test('Save everything: the card says which kind it is on over that kind\'s own line, and offers to stop after it', t => {
  const b = fakeBridge({});
  t.after(b.restore);
  const { SavingCards } = loadTs('src/components/shared/Notices.tsx');
  const draw = save => renderToStaticMarkup(createElement(SavingCards, { saves: [save] }));
  const on = (n, area, extra = {}) => ({ ...newSave(1, 'export'), started: true, due: true,
    part: { label: 'Photos and videos', n, of: 9, before: 0.2, share: 0.5, save: { ...newSave(1, area), started: true }, stopping: false, ...extra } });
  const save = saveAfter(on(3, 'photos'), engine({ kind: 'photos', done: 20, total: 40 }));
  assert.deepEqual([saveStatus(save).heading, saveStatus(save).text, saveStatus(save).percent],
    ['Saving everything: Photos and videos, 3 of 9', 'Saving 21 of 40 photos and videos…', 45]);
  assert.match(draw(save), /Saving everything: Photos and videos, 3 of 9.*Stop after this part/s);
  assert.match(draw(on(3, 'photos', { stopping: true })), /Stopping once this part is saved/);
  assert.doesNotMatch(draw(on(9, 'photos')), /Stop/);
  // Another kind's updates, such as a second save's, aren't this part's
  assert.equal(saveAfter(save, engine({ kind: 'voicemail', done: 1, total: 2 })), save);
});
