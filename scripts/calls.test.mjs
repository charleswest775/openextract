// Tests for what a call is called (src/lib/calls.ts) and for the Calls screen (src/components/explore/CallExplorer.tsx)
// on a fake engine: only a call that came in can be missed, and a search for "outgoing" finds the ones nobody answered;
// its headings sort it, and its Save window takes dates.
// Run with: node --test scripts/calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const { callKind, callOutcome, isMissed, isUnanswered } = loadTs('src/lib/calls.ts');

test('only a call that came in is "missed"', () => {
  const ways = [['incoming', 'answered'], ['incoming', 'missed'], ['outgoing', 'answered'], ['outgoing', 'missed'], ['unknown', 'unknown']].map(([direction, status]) => ({ direction, status }));
  assert.deepEqual(ways.map(callKind), ['Incoming', 'Missed', 'Outgoing', 'Outgoing, not answered', 'Unknown']);
  assert.deepEqual(ways.map(callOutcome), ['Answered', 'Missed', 'Answered', 'Not answered', '']);
  assert.deepEqual(ways.map(isMissed), [false, true, false, false, false]);
  assert.deepEqual(ways.map(isUnanswered), [false, false, false, true, false]);
});

const call = (call_id, direction, status, over = {}) => ({ call_id, address: '+15035550142', contact_name: 'Riley Okafor', date: '2026-04-07T17:30:00+00:00', duration: status === 'answered' ? 60 : 0, direction, status, app: 'Phone', ...over });
const CALLS = [call(1, 'outgoing', 'answered'), call(2, 'outgoing', 'missed'), call(3, 'outgoing', 'missed', { app: 'FaceTime Audio' }), call(4, 'incoming', 'answered'), call(5, 'incoming', 'missed')];

test('Calls says which way each one went, and a search for either way finds all of them', async t => {
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { calls: CALLS, total: CALLS.length } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const Calls = loadTs('src/components/explore/CallExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
    '../shared/Feedback': { ReportProblemButton: () => null },
  } }).default;
  const props = { udid: 'u1', query: '' }, render = mount(Calls, props);
  render();
  for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0));
  /** What the Call column says, row by row, and which rows are in red. */
  const shows = query => {
    props.query = query;
    const rows = renderToStaticMarkup(render()).split('<tr').slice(2).map(r => r.split('<td')[4]);
    return rows.map(r => `${/text-apple-error/.test(r) ? 'red ' : ''}${r.replace(/^[^>]*>/, '').replace(/<[^>]+>/g, '')}`);
  };
  const unanswered = 'Outgoing, not answered';
  assert.deepEqual(shows(''), ['Outgoing', unanswered, unanswered, 'Incoming', 'red Missed']);
  assert.deepEqual(shows('outgoing'), ['Outgoing', unanswered, unanswered]);
  assert.deepEqual(shows('incoming'), ['Incoming', 'red Missed']);
  assert.deepEqual(shows('missed'), ['red Missed']);
  assert.deepEqual(shows('not answered'), [unanswered, unanswered]);
  assert.deepEqual(shows('answered'), ['Outgoing', 'Incoming']);
  assert.deepEqual(shows('facetime outgoing'), [unanswered]);
});

// ── Thousands of calls ───────────────────────────────────────────────────────

/** Calls on a phone with 2,000 of them, Ana's every tenth. `rows()`: the ids drawn; `pane`: what scrolls. */
async function longList(t, props = {}) {
  const many = Array.from({ length: 2000 }, (_, i) => call(i + 1, 'incoming', 'answered', { contact_name: i % 10 ? 'Riley Okafor' : 'Ana Prado' }));
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { calls: many, total: many.length } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const Calls = loadTs('src/components/explore/CallExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
    '../shared/Feedback': { ReportProblemButton: () => null },
  } }).default;
  const given = { udid: 'u1', query: '', ...props }, render = mount(Calls, given);
  render();
  await settle();
  const rows = () => { const list = []; find(render(), el => { if (el.props.call) list.push(el.props.call.call_id); return false; }); return list; };
  const pane = { scrollTop: 0 };
  // The line after the last call drawn: `near()` is the browser saying it has come near the screen
  let seen;
  globalThis.IntersectionObserver = class { constructor(say) { seen = say; } observe() {} disconnect() {} };
  t.after(() => { delete globalThis.IntersectionObserver; });
  find(render(), el => el.ref && el.props.children === 'Loading more…').ref.current = {};
  find(render(), el => el.ref && find(el.props.children, x => x.type === 'table')).ref.current = pane;
  return { render, rows, pane, near: () => seen([{ isIntersecting: true }]), search(query) { given.query = query; return rows(); } };
}

test('of thousands of calls only the first are drawn, and a new search starts from the top', async t => {
  // Every letter typed drew all 2,598 calls of a big phone again, half a second to a second each
  const { render, rows, pane, near, search } = await longList(t);
  assert.equal(rows().length, 150);
  const says = renderToStaticMarkup(render());
  assert.match(says, /2,000 calls/, 'it still says how many there are');
  // Nothing is loading until the list is scrolled, and a screen reader said it as the screen opened
  assert.match(says, /<div [^>]*aria-hidden="true"[^>]*>Loading more…/);
  assert.doesNotMatch(says, /aria-live/);
  pane.scrollTop = 600;
  render();
  assert.equal(pane.scrollTop, 600, 'drawn again for some other reason: left where it is');
  const anas = search('Ana');
  assert.equal(pane.scrollTop, 0, 'it stayed scrolled down, with the first matches out of sight above');
  assert.deepEqual([anas.length, anas[0], anas[1]], [150, 1, 11]);
  pane.scrollTop = 600;
  search('');
  assert.equal(pane.scrollTop, 0);
  near();
  assert.equal(rows().length, 750);
  pane.scrollTop = 40_000;
  assert.equal(search('Riley').length, 150, 'not drawn at the length the last list had first');
  assert.equal(pane.scrollTop, 0);
});

test('a call found by a search is drawn and shown, however far down it is, once', async t => {
  const { render, rows, search } = await longList(t, { selectId: 'call:1700' });
  assert.ok(rows().includes(1700), `only ${rows().length} drawn`);
  const ref = () => find(render(), el => el.props.call?.call_id === 1700).props.foundRow;
  const scrolls = [];
  const show = ref();
  show({ scrollIntoView: how => scrolls.push(how) });
  assert.deepEqual(scrolls, [{ block: 'center' }]);
  assert.equal(ref(), show, 'a new ref at each render would scroll back to it each time');
  show(null);
  render();
  show({ scrollIntoView: how => scrolls.push(how) });
  assert.equal(scrolls.length, 1, 'not again when it is drawn once more');
  // Typing something else doesn't draw everything above it for each letter
  assert.equal(search('Riley').length, 150);
  assert.equal(scrolls.length, 1);
  // The search emptied: there it is among all the calls
  assert.ok(search('').includes(1700));
  assert.equal(scrolls.length, 2);
});

// ── Sorting, and saving some dates ───────────────────────────────────────────

/** The screen over these calls: what each row's Who says, a heading to click, and the Save window. */
async function screen(t, calls) {
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { calls, total: calls.length } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const saves = [];
  const Calls = loadTs('src/components/explore/CallExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run: save => save() }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
    '../shared/Feedback': { ReportProblemButton: () => null },
    '../../lib/saveData': { ...loadTs('src/lib/saveData.ts'), saveCalls: (_udid, format, ids) => saves.push([format, ids]) },
  } }).default;
  const props = { udid: 'u1', query: '' }, render = mount(Calls, props);
  render();
  await settle();
  const headings = () => { const all = []; find(render(), el => { if (el.type === 'th') all.push(el); return false; }); return all; };
  return {
    saves,
    search(query) { props.query = query; },
    rows: () => { const ids = []; find(render(), el => { if (el.props.call) ids.push(el.props.call.call_id); return false; }); return ids; },
    click(label) { find(headings().find(h => renderToStaticMarkup(h).includes(`>${label}<`)), el => el.type === 'button').props.onClick(); },
    /** The headings as they look, and the order a screen reader says they're in. */
    look: () => headings().map(h => `${textOf(h)}${/<svg/.test(renderToStaticMarkup(h)) ? ' arrow' : ''}${h.props['aria-sort'] ? ` ${h.props['aria-sort']}` : ''}`),
    label: () => find(render(), el => el.props.role === 'region').props['aria-label'],
    /** The Save window as it opens, mounted: its own state is its dates. */
    open(scope = 'shown') {
      find(render(), el => el.props?.actions).props.actions.props.onSave(scope);
      const el = find(render(), e => e.props?.rows && e.props.noun);
      return { ...el.props, draw: mount(el.type, el.props) };
    },
  };
}

test("a click on a column's heading sorts by it, a second the other way, and nothing looks different before", async t => {
  // Three people wanted the unknown number that calls most, clicked "Who", and nothing happened
  const s = await screen(t, [
    call(1, 'incoming', 'missed', { contact_name: '', address: '+12025550143', date: '2026-04-09T10:00:00+00:00' }),
    call(2, 'outgoing', 'answered', { contact_name: 'Ana Prado', duration: 600, date: '2026-04-08T10:00:00+00:00', app: 'FaceTime Audio' }),
    call(3, 'incoming', 'answered', { duration: 90, date: '2026-04-07T10:00:00+00:00' }),
    call(4, 'incoming', 'answered', { contact_name: '', address: '+12025550143', duration: 5, date: '2026-04-06T10:00:00+00:00', app: '' }),
    call(5, 'outgoing', 'missed', { contact_name: 'Ana Prado', date: '2026-04-05T10:00:00+00:00' }),
  ]);
  assert.deepEqual(s.look(), ['Who', 'When descending', 'How long', 'Call', 'App']);
  assert.equal(s.label(), 'Calls, newest first');
  assert.deepEqual(s.rows(), [1, 2, 3, 4, 5]);
  // From A, each one's calls newest first, and the numbers without a name together after the names
  s.click('Who');
  assert.deepEqual([s.rows(), s.look()[0], s.look()[1], s.label()], [[2, 5, 3, 1, 4], 'Who arrow ascending', 'When', 'Calls']);
  s.click('Who');
  assert.deepEqual([s.rows(), s.look()[0]], [[1, 4, 3, 2, 5], 'Who arrow descending']);
  s.click('How long');
  assert.deepEqual(s.rows(), [2, 3, 4, 1, 5], 'the longest first');
  s.click('Call');
  assert.deepEqual(s.rows(), [3, 4, 1, 2, 5], 'Incoming, Missed, Outgoing, and not answered');
  s.click('App');
  assert.deepEqual(s.rows(), [2, 1, 3, 4, 5], 'one without an app was made with Phone');
  s.click('When');
  assert.deepEqual([s.rows(), s.label()], [[1, 2, 3, 4, 5], 'Calls, newest first']);
  s.click('When');
  assert.deepEqual([s.rows(), s.look()[1]], [[5, 4, 3, 2, 1], 'When arrow ascending']);
  s.search('ana');
  assert.deepEqual(s.rows(), [5, 2], 'a search keeps the order');
});

test('clicked first, When begins with the oldest: newest first is how it was', async t => {
  const s = await screen(t, CALLS.map((c, i) => ({ ...c, date: `2026-04-0${9 - i}T10:00:00+00:00` })));
  s.click('When');
  assert.deepEqual(s.rows(), [5, 4, 3, 2, 1]);
});

test('the Save window has From and To, says how many calls that is, and saves those', async t => {
  // People wanted the calls of one year, and it offered only "Save all 166 calls"
  const on = (id, day, over) => call(id, 'incoming', 'answered', { date: new Date(`${day}T12:00:00`).toISOString(), ...over });
  const s = await screen(t, [on(1, '2026-02-01'), on(2, '2025-12-31'), on(3, '2025-06-02', { contact_name: 'Ana Prado' }), on(4, '2025-01-01'), on(5, '2024-12-31')]);
  const dialog = open => find(open.draw(), el => el.props.choose).props;
  const says = open => textOf(find(dialog(open).choose, el => el.props['data-save-count'] !== undefined).props.children.props.show);
  const pick = (open, from, to) => find(dialog(open).choose, el => el.props.onChange).props.onChange({ from, to });

  const all = s.open();
  assert.deepEqual([all.title, says(all)], ['Save calls', 'All 5 calls']);
  dialog(all).onSave('csv');
  assert.deepEqual(s.saves.pop(), ['csv', undefined], 'all of them, so the engine picks none out');

  const year = s.open();
  pick(year, '2025-01-01', '2025-12-31');
  assert.match(says(year), /^3 calls, /);
  dialog(year).onSave('csv');
  assert.deepEqual(s.saves.pop(), ['csv', ['2', '3', '4']]);
  pick(year, '2023-01-01', '2023-12-31');
  assert.deepEqual([says(year), dialog(year).canSave], ['No calls from these dates, so nothing to save', false]);

  // With a search on, the dates are of what it shows
  s.search('ana');
  const anas = s.open();
  assert.deepEqual([anas.title, says(anas)], ['Save calls that match “ana”', '1 call']);
  pick(anas, '2026-01-01', '');
  assert.equal(dialog(anas).canSave, false);
});
