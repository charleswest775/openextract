// Tests for what a screen reader says by itself on Notes (src/components/explore/NoteExplorer.tsx, with
// src/hooks/useSaid.ts): which note opened and how many a search leaves. Pressing a note said only the same button
// again, and the note stood after all the others. People's is in people-page.test.mjs. Data is fictional.
// Run with: node --test scripts/said.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const NOTES = [['Packing list', 'Tent and stove'], ['Garage', 'The quote for the garage door'], ['Birthday', 'Cake'], ['Garage codes', 'The side door']]
  .map(([title, body], i) => ({ note_id: i + 1, title, body, created: '', modified: '2026-01-01T00:00:00+00:00', is_deleted: title === 'Garage codes' }));

/** The Notes screen; `says()` gives what it says once the pause has gone by, or nothing when that's what it said last. */
function notes(t, more) {
  t.after(fakeBridge({ call: async () => ({ success: true, data: { notes: NOTES } }) }).restore);
  const { R, mount } = hooksRuntime();
  const Notes = loadTs('src/components/explore/NoteExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
  } }).default;
  const props = { udid: 'u1', query: '', ...more }, render = mount(Notes, props);
  const place = () => find(render(), el => el.props?.role === 'status' && el.props.className === 'sr-only').props.children;
  let last = '';
  return {
    place,
    open: id => find(render(), el => 'data-list-row' in (el.props ?? {}) && el.key === String(id)).props.onClick(),
    search(query) { props.query = query; render(); },
    async says() {
      render();
      await settle();
      render(); render();
      await new Promise(r => setTimeout(r, 450));
      const now = place();
      if (now === last) return null;
      return (last = now);
    },
  };
}

test('the note that opens is said, and how many a search leaves, each once', async t => {
  const s = notes(t);
  assert.equal(s.place(), '', 'the place for it is there from the start, or it would not be heard');
  assert.equal(await s.says(), '3 notes. Packing list is open');
  s.open(3);
  assert.equal(await s.says(), 'Birthday is open');
  s.open(3);
  assert.equal(await s.says(), null, 'it was open');
  // The number as the screen has it, without the deleted one. The open note isn't among them, so another opens
  s.search('garage');
  assert.equal(await s.says(), '1 of 3 notes that match “garage”. Garage is open');
  s.search('codes');
  assert.equal(await s.says(), '1 note in Recently Deleted. Garage codes is open');
  s.search('zebra');
  assert.equal(await s.says(), 'No notes match "zebra"');
  s.search('');
  assert.equal(await s.says(), '3 notes');
});

test('opened from a search on one note, that is the one said', async t => {
  assert.equal(await notes(t, { openNoteId: 3 }).says(), '3 notes. Birthday is open');
});
