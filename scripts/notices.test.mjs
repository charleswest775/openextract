// One thing on screen after a save (src/components/shared/Notices.tsx, NoticeCard.tsx): the save's
// notice on its own, or inside the card that follows it, never both. The real window is checked by
// the exports end-to-end suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const html = out => renderToStaticMarkup(out).replaceAll('&#x27;', "'");
const SAVED = { kind: 'success', title: 'Saved photos', detail: '22 exported', path: '/tmp/x' };
const FAILED = { kind: 'error', title: "Couldn't save", detail: 'The drive is full' };

/** NoticeProvider, with what it hands to the cards. */
function provider(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { R, mount } = hooksRuntime();
  const { NoticeProvider } = loadTs('src/components/shared/Notices.tsx', { stubs: { react: R, './Feedback': { ReportProblemButton: () => null } } });
  const render = mount(NoticeProvider, { children: null });
  render();
  const cards = () => find(render(), el => typeof el.props?.value?.host === 'function').props.value;
  return {
    notify: n => find(render(), el => typeof el.props?.value === 'function').props.value(n),
    cards,
    /** The titles of the notices on their own. */
    alone: () => find(render(), el => el.props?.['aria-live']).props.children[1], // after the saves under way
    tick: ms => t.mock.timers.tick(ms),
  };
}
const titles = p => (p.alone() || []).map(el => html(el).match(/text-text-primary">([^<]*)</)[1].replaceAll('&#x27;', "'"));

test('a save with no card after it: the notice on its own, gone after 8 seconds', t => {
  const p = provider(t);
  p.notify(SAVED);
  assert.deepEqual(titles(p), ['Saved photos']);
  assert.equal(p.cards().saved, null);
  p.tick(8000);
  assert.deepEqual(titles(p), []);
});

test('Save everything\'s checklist stays until it\'s dismissed: it can finish hours later, with nobody there', t => {
  const p = provider(t);
  p.notify({ ...SAVED, title: 'Saved everything', checklist: [
    { label: 'Messages', text: '12,192 in 97 conversations', state: 'saved', notes: [] },
    { label: 'Photos and videos', text: '200', state: 'partly', notes: ["10 couldn't be copied."] },
    { label: 'Calendar', text: "It couldn't be read.", state: 'not_saved', notes: [] },
  ] });
  p.tick(3_600_000);
  assert.deepEqual(titles(p), ['Saved everything']);
  const shown = html(p.alone()[0]);
  assert.match(shown, /aria-label="Saved".*Messages.*12,192 in 97 conversations.*aria-label="Saved, but not all of it".*10 couldn't be copied\..*aria-label="Not saved".*It couldn't be read\./s);
});

test('with a card up, the notice is in the card only, stays as long as the card, and goes with it', async t => {
  const p = provider(t);
  p.notify(SAVED);
  p.cards().host()();
  const gone = p.cards().host();
  await null;
  assert.deepEqual(titles(p), [], 'a card React remounts at once (development) keeps it');
  assert.equal(p.cards().saved.title, 'Saved photos');
  p.tick(60_000);
  assert.equal(p.cards().saved.title, 'Saved photos', "the card doesn't change size while it's being read");
  gone();
  await null;
  assert.equal(p.cards().saved, null);
  assert.deepEqual(titles(p), []);
});

test('a card that goes by itself leaves only what there is to read, until that is dismissed', async t => {
  const p = provider(t);
  const goes = async notice => {
    const gone = p.cards().host();
    p.notify(notice);
    p.tick(60_000);
    p.cards().notesStay();
    gone();
    await null;
    return titles(p);
  };
  assert.deepEqual(await goes(SAVED), []);
  assert.deepEqual(await goes({ ...SAVED, title: 'Saved 125 contacts', note: 'Import it at contacts.google.com.', tip: true }), []);
  assert.deepEqual(await goes({ ...SAVED, title: 'Saved 4 conversations', note: "1 wasn't saved: Mom." }), ['Saved 4 conversations']);
  p.tick(60_000);
  assert.deepEqual(titles(p), ['Saved 4 conversations']);
  // Closed by hand, a card takes it along
  const gone = p.cards().host();
  gone();
  await null;
  assert.deepEqual(titles(p), []);
});

test('the newest save takes the place of the one before', t => {
  const p = provider(t);
  p.notify(SAVED);
  p.notify({ ...SAVED, title: 'Saved contacts' });
  assert.deepEqual(titles(p), ['Saved contacts']);
});

test('an error is never hidden: it shows on its own even with a card up, until dismissed', t => {
  const p = provider(t);
  p.cards().host();
  p.notify(FAILED);
  assert.deepEqual(titles(p), ["Couldn't save"]);
  p.notify(SAVED);
  assert.deepEqual(titles(p), ["Couldn't save", 'Saved photos'], "a later save doesn't take an error away");
  assert.equal(p.cards().saved, null);
  p.tick(60_000);
  p.alone()[0].props.children.props.onClose();
  assert.equal(p.cards().saved.title, 'Saved photos');
});

test('a card after a save has the notice at the top and one ×; other cards never have it', () => {
  const { R } = hooksRuntime();
  const hosting = [];
  const real = loadTs('src/components/shared/Notices.tsx', { stubs: { react: R, './Feedback': { ReportProblemButton: () => null } } });
  const NoticeCard = loadTs('src/components/shared/NoticeCard.tsx', { stubs: { './Notices': {
    NoticeBody: real.NoticeBody, useSavedNotice: () => ({ ...SAVED, id: 1 }), useHostSavedNotice: on => hosting.push(on),
  } } }).default;
  const card = afterSave => html(NoticeCard({ title: 'Know someone who needs this?', icon: null, onClose: () => {}, afterSave, children: 'Share' }));
  const after = card(true);
  assert.ok(after.indexOf('Saved photos') > 0 && after.indexOf('Saved photos') < after.indexOf('Know someone'));
  assert.match(after, /Show in folder/);
  assert.equal(after.match(/aria-label="Dismiss"/g).length, 1);
  const other = card(undefined);
  assert.doesNotMatch(other, /Saved photos/);
  assert.equal(other.match(/aria-label="Dismiss"/g).length, 1);
  assert.deepEqual(hosting, [true, false]);
});
