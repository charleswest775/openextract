// Tests for the Voicemail screen's list (src/components/explore/VoicemailExplorer.tsx). How it scrolls: a new
// search starts from the top, a voicemail opened from a search is brought into view once, and one opened low in
// the window is scrolled far enough to show its player and its words. And the circles that pick some to save.
// Data is fictional.
// Run with: node --test scripts/voicemail-list.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';

const voicemails = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1, phone_number: '+15035550142', contact_name: i % 10 ? 'Riley Okafor' : 'Ana Prado', date_received: '2026-04-07T17:30:00+00:00',
  duration: 20, is_read: true, transcript: 'Call me back.', folder: 'voicemail', has_recording: true,
}));

/** Stands in for what plays a voicemail. */
class Recorder {
  async initWithBlob() {}
  getDuration() { return 20; }
  onPlay(fn) { this.play = fn; }
  onPause() {}
  onStop() {}
  onEnded() {}
  stop() {}
  getCurrentPosition() { return 1; }
}

async function list(t, props = {}, audio = async () => ({ error: 'no audio here' }), all = voicemails) {
  const bridge = fakeBridge({ saveFolder: async () => '/out', call: async method => ({ success: true, data: method === 'list_voicemails' ? { voicemails: all } : await audio() }) });
  t.after(bridge.restore);
  // No page here to put the keyboard's stop on (picking.test.mjs), or to hear Escape from
  Object.assign(window, { addEventListener() {}, removeEventListener() {} });
  globalThis.document ??= {};
  const { R, mount } = hooksRuntime(), saves = [];
  const Voicemail = loadTs('src/components/explore/VoicemailExplorer.tsx', { stubs: {
    react: R, 'benz-amr-recorder': { __esModule: true, default: Recorder }, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run: save => { saves.push(save()); } }) },
    '../shared/OrganicLoader': { __esModule: true, default: () => null }, '../shared/Feedback': { ReportProblemButton: () => null },
  } }).default;
  const given = { udid: 'u1', query: '', ...props }, render = mount(Voicemail, given);
  render();
  await settle();
  const card = id => find(render(), el => el.key === String(id) && el.props.vm);
  /** What's drawn of a row, and the button on it that opens it. */
  const row = id => { const at = card(id); return at && at.type(at.props); };
  const pane = { scrollTop: 0, contains: () => false, querySelectorAll: () => [] };
  const scroller = find(render(), el => el.ref && typeof el.ref === 'object' && /overflow-y-auto/.test(el.props.className));
  assert.ok(scroller, 'the list has a ref to scroll it by');
  scroller.ref.current = pane;
  return {
    render, card, row, pane, given, saves, bridge, search(query) { given.query = query; return render(); },
    circle: id => find(row(id), el => el.type?.name === 'PickCircle').props,
    save: () => find(render(), el => el.props?.actions).props.actions.props,
  };
}
const theButton = tree => find(tree, el => el.type === 'button');

test('a new search starts from the top, and nothing else moves the list', async t => {
  // 3,000 px down, a search for a name left it 1,125 px down the matches, with the first ones out of sight
  const { render, pane, search } = await list(t);
  pane.scrollTop = 3000;
  render();
  assert.equal(pane.scrollTop, 3000);
  search('Ana');
  assert.equal(pane.scrollTop, 0);
  pane.scrollTop = 500;
  search('');
  assert.equal(pane.scrollTop, 0);
});

test('a voicemail opened from a search is brought into view once, and can be scrolled away from', async t => {
  const { card, pane, search } = await list(t, { selectId: 'voicemail:250' });
  const scrolls = [], show = card(250).props.found;
  show({ scrollIntoView: how => scrolls.push(how) });
  assert.deepEqual(scrolls, [{ block: 'center' }]);
  // While it plays the screen is drawn ten times a second: a new ref each time would scroll back to it each time
  assert.equal(card(250).props.found, show);
  pane.scrollTop = 900;
  search('Ana');
  assert.equal(pane.scrollTop, 0);
  assert.equal(scrolls.length, 1);
  search('');
  assert.equal(scrolls.length, 2, 'the search emptied: there it is among all of them');
});

test('a voicemail opened low in the window is scrolled just far enough to show its player and its words', async t => {
  // Nineteen people in tests clicked the last one in sight: the arrow turned, and all else opened below the edge
  let ready;
  const { render, row } = await list(t, {}, () => new Promise(done => { ready = () => done({ data: 'AAAA', mime_type: 'audio/amr' }); }));
  const scrolls = [];
  let part;
  /** Presses a row; as the browser would, puts what it opens on the page before the screen's effects run. */
  const press = id => {
    theButton(row(id)).props.onClick({});
    if (part) part.current = { parentElement: { scrollIntoView: how => scrolls.push([id, how]) } };
    render();
    part ??= find(row(id), el => el.type === 'div' && el.ref).ref;
    part.current ??= { parentElement: { scrollIntoView: how => scrolls.push([id, how]) } };
  };
  press(7);
  await settle();
  render();
  assert.deepEqual(scrolls, [], 'not while it loads: the player is taller than that line');
  ready();
  await settle();
  render();
  assert.deepEqual(scrolls, [[7, { block: 'nearest' }]], 'the whole row: what moves least, and its name first when it is taller than the list');
  render();
  assert.equal(scrolls.length, 1, 'and not again: the list is theirs to scroll');
  // Another, closing the one above it, and one whose sound is read already
  press(8);
  await settle();
  ready();
  await settle();
  render();
  press(7);
  assert.deepEqual(scrolls.map(([id]) => id), [7, 8, 7]);
  // Closed: nothing to show
  press(7);
  assert.equal(scrolls.length, 3);
});

test('one with no recording in the backup is brought into view too, with what it says about that', async t => {
  const { render, row } = await list(t);
  const scrolls = [];
  theButton(row(7)).props.onClick({});
  render();
  find(row(7), el => el.type === 'div' && el.ref).ref.current = { parentElement: { scrollIntoView: how => scrolls.push(how) } };
  await settle();
  render();
  assert.deepEqual(scrolls, [{ block: 'nearest' }]);
});

test('a circle on each voicemail picks it, and then Save takes those, whatever a search shows', async t => {
  const { render, row, circle, save, search, saves, bridge, given } = await list(t, {}, async () => ({ exported: 2, path: '/out/Voicemails' }));
  assert.deepEqual([save().opening, circle(3).on], [true, false]);
  const day = new Date('2026-04-07T17:30:00+00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  assert.match(circle(3).name, new RegExp(`^Riley Okafor, ${day} .+ · 0:20$`), 'he left many: which one it is');
  circle(3).onPick(false);
  assert.deepEqual([save().opening, save().what], [false, '1 selected']);
  // Once one is picked, a click on another picks it too; before, and after the last is let go of, it opens it
  theButton(row(11)).props.onClick({ shiftKey: false });
  assert.deepEqual([circle(11).on, theButton(row(11)).props['aria-pressed'], theButton(row(11)).props['aria-expanded']], [true, true, undefined]);
  search('Riley');
  assert.equal(row(11), undefined, 'Ana left that one');
  assert.deepEqual([save().what, save().disabled], ['2 selected', false]);
  search('nobody');
  assert.equal(save().disabled, false);
  save().onSave('shown');
  await Promise.all(saves);
  assert.deepEqual(bridge.calls.filter(c => c[1] === 'export_voicemails').map(c => c[2].voicemail_ids), [['3', '11']]);
  search('');
  for (const id of [3, 11]) circle(id).onPick(false);
  assert.equal(save().opening, true);
  theButton(row(3)).props.onClick({});
  assert.equal(theButton(row(3)).props['aria-expanded'], true);
  // Another backup's voicemails
  circle(3).onPick(false);
  given.udid = 'u2';
  render();
  assert.equal(save().opening, true);
});

test('Shift picks every voicemail in between, and Ctrl or Command one, with none picked before', async t => {
  const { row, circle, save } = await list(t);
  theButton(row(5)).props.onClick({ ctrlKey: true });
  circle(8).onPick(true);
  assert.deepEqual([4, 5, 6, 7, 8, 9].map(id => circle(id).on), [false, true, true, true, true, false]);
  theButton(row(20)).props.onClick({ shiftKey: true });
  assert.equal(save().what, '16 selected', 'from the last one clicked without it');
});

test('the picks go with the list they were made on: spam and deleted have their own', async t => {
  const all = voicemails.slice(0, 6).map((vm, i) => (i < 4 ? vm : { ...vm, folder: 'deleted' }));
  const { render, circle, save } = await list(t, {}, undefined, all);
  const tab = words => find(render(), el => el.type === 'button' && el.props['aria-pressed'] !== undefined && el.props.children?.[0] === words).props.onClick();
  circle(1).onPick(false);
  tab('Deleted');
  render();
  assert.deepEqual([save().what, circle(5).on], ['2 voicemails', false]);
  tab('Voicemail');
  render();
  assert.equal(circle(1).on, false);
});

test('a phone with ten thousand voicemails draws a part of them, and the one a search opened', async t => {
  const all = Array.from({ length: 10_000 }, (_, i) => ({ ...voicemails[0], id: i + 1 }));
  const many = await list(t, {}, undefined, all), rows = tree => { let n = 0; find(tree, el => { if (el.props?.vm) n++; return false; }); return n; };
  assert.equal(rows(many.render()), 150);
  many.circle(1).onPick(false);
  assert.equal(many.save().what, '1 selected');
  const far = await list(t, { selectId: 'voicemail:9000' }, undefined, all);
  assert.ok(far.card(9000));
});
