// Tests for when "Keep OpenExtract up to date?" comes up (src/lib/updateQuestion.ts, UpdateNotice.tsx):
// right after a save that worked, in a backup, once the cards that go first have had their turn. The week
// after "Not now" is in updater.test.mjs, and the real window, where cards take turns (index.css), in the
// update-question end-to-end suite.
// Run with: node --test scripts/update-question.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const buttonNamed = (tree, name) => find(tree, el => el.type === 'button' && textOf(el) === name);

/** A window with events, as the real one has, and the main process's side of updates. */
function appWindow(t, answers = {}) {
  const bridge = fakeBridge({ openExternal: () => {} });
  t.after(bridge.restore);
  const events = new EventTarget();
  for (const m of ['addEventListener', 'removeEventListener', 'dispatchEvent']) window[m] = events[m].bind(events);
  const main = { supported: true, autoCheck: null, askLater: false, currentVersion: '1.2.3', releasesUrl: 'https://x', status: { state: 'idle' }, ...answers };
  const calls = [];
  let changed = null;
  bridge.api.updates = {
    getState: async () => ({ ...main }),
    onStatus: () => () => {},
    onChanged: cb => { changed = cb; return () => {}; },
    setAutoCheck: async on => { calls.push(['setAutoCheck', on]); main.autoCheck = on; },
    askLater: async () => { calls.push(['askLater']); main.askLater = true; },
    check: async () => { calls.push(['check']); },
    download: async () => { calls.push(['download']); },
  };
  return { bridge, main, calls, tell: async now => { Object.assign(main, now); changed(); await settle(); } };
}

/** UpdateNotice on screen. `asking()`: whether its card is the question. */
async function notice(t, answers, inBackup = true) {
  const win = appWindow(t, answers);
  const { R, mount } = hooksRuntime();
  const props = { inBackup };
  const UpdateNotice = loadTs('src/components/shared/UpdateNotice.tsx', { stubs: { react: R } }).default;
  const render = mount(UpdateNotice, props);
  render();
  await settle();
  const title = () => find(render(), el => el.props?.title)?.props.title ?? null;
  const { announceExport } = loadTs('src/lib/payItForward.ts');
  const { updateQuestionWaits } = loadTs('src/lib/updateQuestion.ts');
  return {
    ...win, props, render, title,
    asking: () => title() === 'Keep OpenExtract up to date?',
    /** A save works (useSaveAction), and the main process picks the card that follows, if any. */
    async save() { announceExport(); await settle(); },
    /** Goes to the first screen, or into a backup. */
    go(where) { props.inBackup = where === 'backup'; render(); },
    otherCard: updateQuestionWaits,
    async click(name) { buttonNamed(render(), name).props.onClick(); await settle(); },
  };
}

test('someone new isn\'t asked until a save has worked, and then it\'s the same question as ever', async t => {
  const n = await notice(t, {});
  assert.equal(n.render(), null, 'nothing before a save');
  await n.save();
  assert.ok(n.asking());
  const words = textOf(n.render()).replace(/\s+/g, ' ');
  assert.equal(words, 'OpenExtract can check GitHub for new versions when it starts. It only asks what the latest version is. '
    + 'Your backups and data are never sent. You can change this in Settings.Not nowCheck automatically');
  assert.deepEqual(n.calls, [], 'nothing is checked or answered by asking');
});

test('only right after a save: not on the first screen, nor once that backup is closed or the app started again', async t => {
  const n = await notice(t, {});
  await n.save();
  assert.ok(n.asking());
  n.props.inBackup = false;
  assert.equal(n.render(), null, 'not for a moment on the first screen');
  n.go('backup');
  assert.equal(n.render(), null, 'a backup opened afterwards');
  await n.save();
  assert.ok(n.asking(), 'the next save');

  const again = await notice(t, n.main);
  assert.equal(again.render(), null, 'the next start, never answered');
  await again.save();
  assert.ok(again.asking());
});

test('a save that ends after its backup was closed doesn\'t bring it up, there or in the next backup', async t => {
  const n = await notice(t, {}, false);
  await n.save();
  assert.equal(n.render(), null);
  n.go('backup');
  assert.equal(n.render(), null);
});

test('"Check automatically" says yes, "Not now" puts it off, and either way it goes', async t => {
  const yes = await notice(t, {});
  await yes.save();
  await yes.click('Check automatically');
  assert.deepEqual(yes.calls, [['setAutoCheck', true]]);
  assert.equal(yes.render(), null);

  const later = await notice(t, {});
  await later.save();
  await later.click('Not now');
  assert.deepEqual(later.calls, [['askLater']]);
  assert.equal(later.render(), null);
  await later.save();
  assert.equal(later.render(), null, 'a save in the same week');
  later.main.askLater = false; // the week ended with OpenExtract still open
  await later.save();
  assert.ok(later.asking(), 'a save a week later');
});

for (const [who, answers] of [['said yes', { autoCheck: true }], ['said no in Settings', { autoCheck: false }], ['said "Not now" this week', { askLater: true }]]) {
  test(`someone who ${who} isn't asked after a save`, async t => {
    const n = await notice(t, answers);
    await n.save();
    assert.equal(n.render(), null);
  });
}

test('answered in Settings while it\'s up, it goes', async t => {
  const n = await notice(t, {});
  await n.save();
  assert.ok(n.asking());
  await n.tell({ autoCheck: false });
  assert.equal(n.render(), null);
});

test('when another card had this save\'s turn it waits for the next save', async t => {
  const n = await notice(t, {});
  await n.save();
  n.otherCard();
  assert.equal(n.render(), null);
  await n.save();
  assert.ok(n.asking());
});

test('a build that can\'t update itself never asks', async t => {
  const n = await notice(t, { supported: false });
  await n.save();
  assert.equal(n.render(), null);
});

test('an update found with Check now in Settings is shown before the question', async t => {
  const n = await notice(t, { status: { state: 'available', version: '2.0.0' } });
  await n.save();
  assert.equal(n.title(), 'OpenExtract 2.0.0 is available');
  await n.click('Later');
  assert.ok(n.asking());
});

// ── Which cards have the turn ────────────────────────────────────────────────

/** How often something has told the question to wait. */
function waiting() {
  let n = 0;
  window.addEventListener('openextract:update-question-waits', () => n++);
  return () => n;
}

test('a card that asks for something after a save makes the question wait, also for a later save it takes in', t => {
  appWindow(t);
  const waits = waiting();
  let saved = null;
  const { R, mount } = hooksRuntime();
  const react = { ...R, useContext: () => ({ saved, host: () => () => {} }) };
  const NoticeCard = loadTs('src/components/shared/NoticeCard.tsx', { stubs: { react, './Feedback': { ReportProblemButton: () => null } } }).default;
  const card = { title: 'Pay it forward', icon: null, children: null };
  const pay = mount(NoticeCard, { ...card, afterSave: true });
  pay();
  pay();
  assert.equal(waits(), 1);
  // Left open while they save again: that save's notice comes into it, so it has that turn too
  saved = { id: 2, kind: 'success', title: 'Saved photos' };
  pay();
  assert.equal(waits(), 2);

  mount(NoticeCard, { ...card, afterSave: true, asks: false })();
  mount(NoticeCard, card)(); // not after a save: a fixed report, an update
  assert.equal(waits(), 2);
});

test('"Did that come out right?" doesn\'t make it wait when it\'s closed; sharing does, and so does "Something\'s wrong"', async t => {
  const { bridge } = appWindow(t);
  const waits = waiting();
  let show = null, save = null;
  bridge.api.feedback = { onExportCheck: cb => { show = cb; return () => {}; }, optOutOfExportCheck: async () => {} };
  bridge.api.support = { offerShare: async () => true, onOfferShare: cb => { save = cb; return () => {}; } };
  const { R, mount } = hooksRuntime();
  const Prompt = loadTs('src/components/shared/ExportCheckPrompt.tsx', { stubs: {
    react: R,
    './Feedback': { useFeedback: () => ({ openFeedback: () => {} }) },
  } }).default;
  const render = mount(Prompt, {});
  render();
  show('messages', false);
  assert.equal(render().props.title, 'Did that come out right?');
  assert.equal(render().props.asks, false);
  buttonNamed(render(), 'Looks right').props.onClick();
  assert.equal(render(), null);
  assert.equal(waits(), 0, 'answering that it looks right isn\'t itself a reason to wait');
  save();
  await settle();
  assert.equal(render().props.title, 'Know someone who needs this?');
  assert.ok(render().props.afterSave && render().props.asks !== false);

  show('messages', false);
  buttonNamed(render(), "Something's wrong").props.onClick();
  assert.equal(render(), null);
  assert.equal(waits(), 1);
});

test('"Did that come out right?" goes by itself once the person does something else, and nothing follows it', async t => {
  const { bridge } = appWindow(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits = waiting();
  let show = null, kept = 0;
  bridge.api.feedback = { onExportCheck: cb => { show = cb; return () => {}; }, optOutOfExportCheck: async () => {} };
  const { R, mount } = hooksRuntime();
  const Prompt = loadTs('src/components/shared/ExportCheckPrompt.tsx', { stubs: {
    react: R, './Feedback': { useFeedback: () => ({ openFeedback: () => {} }) },
    './Notices': { useNotesStay: () => () => { kept++; }, useHostSavedNotice() {}, useSavedNotice: () => null, NoticeBody: () => null },
  } }).default;
  const render = mount(Prompt, {});
  render();
  /** A click or a key on the card (`on`) or elsewhere. Returns whether the card is still there. */
  const does = (type, { key, on = false } = {}) => {
    const e = new Event(type);
    Object.defineProperty(e, 'target', { value: { closest: what => (on && what === '.notice-stack' ? {} : null) } });
    if (key) e.key = key;
    window.dispatchEvent(e);
    return render() !== null;
  };
  const comesUp = () => { show('messages', false); render(); t.mock.timers.tick(1000); };

  show('messages', false);
  render();
  assert.ok(does('click'), 'a click already on its way as a long save ends leaves it, and its news, there');
  t.mock.timers.tick(1000);
  assert.ok(does('click', { on: true }), 'a click on it');
  for (const key of ['Tab', 'Shift', 'Control', 'Alt', 'Meta']) assert.ok(does('keydown', { key }), `${key}, on the way to its buttons`);
  assert.ok(does('keydown', { key: 'Enter', on: true }), 'a key on it');
  assert.equal(waits(), 0);

  assert.ok(!does('click'), 'a click elsewhere');
  comesUp();
  assert.ok(!does('keydown', { key: 'PageDown' }), 'a key elsewhere');
  assert.deepEqual([waits(), kept], [2, 2], 'the question about updates waits, and a note with something to read stays');
  // Nothing of it is left behind: closed by hand, clicks are nobody's
  comesUp();
  buttonNamed(render(), 'Looks right').props.onClick();
  render();
  does('click');
  assert.equal(waits(), 2);
});
