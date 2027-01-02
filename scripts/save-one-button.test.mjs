// "Save all" stands beside Save only on the list a screen opens with. Once something is searched, dated or
// ticked, or another list is picked, there's one button, and it says how many it saves: people who had
// searched and saw 11 of 300 voicemails took "Save all" for those 11. Every list screen but Messages,
// WhatsApp, Photos and Calendar, which have tests of their own. Data is fictional.
// Run with: node --test scripts/save-one-button.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const WHEN = '2026-08-01T10:00:00+00:00';

/** A screen as it opens, on what the engine answers; `props` can change between looks at it. */
async function opened(t, file, answers, props) {
  const bridge = fakeBridge({ call: async method => ({ success: true, data: answers[method] ?? {} }) });
  t.after(bridge.restore);
  window.addEventListener ??= () => {};
  window.removeEventListener ??= () => {};
  const { R, mount } = hooksRuntime();
  const Screen = loadTs(`src/components/${file}.tsx`, { stubs: {
    react: R, 'benz-amr-recorder': class {}, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) },
  } }).default;
  const given = { udid: 'u1', query: '', ...props };
  const render = mount(Screen, given);
  const s = {
    async draw(next) {
      Object.assign(given, next);
      for (let i = 0; i < 3; i++) { render(); await settle(); }
      return render();
    },
    /** The Save buttons at the top, as they read from left to right. */
    async saves(next) {
      const bar = renderToStaticMarkup(await s.draw(next)).match(/data-save-buttons[^>]*>([\s\S]*?)<\/div>/)[1];
      return [...bar.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(([, inside]) => inside.replace(/<[^>]+>/g, '').trim());
    },
    async press(words) {
      const page = await s.draw();
      find([find(page, e => e.props?.actions)?.props.actions, page],
        e => e.props?.onClick && (textOf(e).startsWith(words) || textOf(e.props.title).startsWith(words))).props.onClick({});
    },
  };
  await s.draw();
  return s;
}

test('Voicemail: Save all only on the list it opens with', async t => {
  const vm = (id, contact_name, folder) => ({ id, contact_name, phone_number: '', date_received: WHEN, duration: 5, is_read: true, transcript: '', folder });
  const s = await opened(t, 'explore/VoicemailExplorer', { list_voicemails: { voicemails: [vm(1, 'Dad'), vm(2, 'Dad'), vm(3, 'Riley'), vm(4, 'Dad', 'deleted')] } });
  assert.deepEqual(await s.saves(), ['Save all', 'Save 3 voicemails']);
  assert.deepEqual(await s.saves({ query: 'dad' }), ['Save 2 voicemails']);
  assert.deepEqual(await s.saves({ query: '' }), ['Save all', 'Save 3 voicemails']);
  await s.press('Deleted');
  assert.deepEqual(await s.saves(), ['Save 1 voicemail']);
  await s.press('Voicemail');
  // One ticked
  find(await s.draw(), e => e.props?.vm?.id === 3).props.onPick('3', false);
  assert.deepEqual(await s.saves(), ['Save 1 selected']);
});

test('Voice Memos: the recordings whose sound can be saved, and Save all only on All Recordings', async t => {
  const memo = (id, title, over) => ({ id, title, folder: null, folder_id: null, date: WHEN, duration_seconds: 9, audio_available: true, is_deleted: false, is_favorite: false, ...over });
  const s = await opened(t, 'explore/VoiceMemoExplorer', { list_voice_memos: { folders: [], voice_memos: [
    memo(1, 'Song'), memo(2, 'Song two', { is_favorite: true }), memo(3, 'Permit', { audio_available: false }), memo(4, 'Old', { is_deleted: true }),
  ] } });
  assert.deepEqual(await s.saves(), ['Save all', 'Save 2 recordings'], 'as the window then says');
  assert.deepEqual(await s.saves({ query: 'two' }), ['Save 1 recording']);
  await s.press('Favorites');
  assert.deepEqual(await s.saves({ query: '' }), ['Save 1 recording']);
  await s.press('Recently Deleted');
  assert.deepEqual(await s.saves(), ['Save 1 recording']);
  await s.press('All Recordings');
  find(await s.draw(), e => e.props?.memo?.id === 1).props.onPick('1', false);
  assert.deepEqual(await s.saves(), ['Save 1 selected']);
});

test('Files: Save all only on All files', async t => {
  const file = (id, name, folder, is_deleted = false) => ({ id, name, folder, size: 10, modified: WHEN, is_deleted });
  const s = await opened(t, 'explore/FilesExplorer', { list_files: { files: [file('1', 'Lease.pdf', ''), file('2', 'Budget.csv', 'Trips'), file('3', 'Draft.txt', '', true)] } });
  assert.deepEqual(await s.saves(), ['Save all', 'Save 2 files']);
  await s.press('Trips');
  assert.deepEqual(await s.saves(), ['Save 1 file']);
  await s.press('All files');
  assert.deepEqual(await s.saves({ query: 'lease' }), ['Save 1 file']);
  assert.deepEqual(await s.saves({ query: 'zebra' }), ['Save'], 'no number when there is nothing');
});

test('Podcasts: Save all only beside what the screen opens with', async t => {
  const show = (id, title, listened_count) => ({ id, title, author: '', followed: true, feed_url: 'https://example.com/f', listened_count, episode_count: 9 });
  const episode = id => ({ id, podcast_id: 1, title: `Part ${id}`, podcast_title: 'Orchard', last_played: WHEN, published: WHEN });
  const s = await opened(t, 'explore/PodcastExplorer', { list_podcasts: { podcasts: [show(1, 'Orchard', 2), show(2, 'Tides', 0)] }, list_podcast_episodes: { episodes: [episode(1), episode(2)] } });
  assert.deepEqual(await s.saves(), ['Save all', 'Save 2 shows and 2 episodes']);
  assert.deepEqual(await s.saves({ query: 'tides' }), ['Save 1 show']);
  await s.saves({ query: '' });
  find(await s.draw(), e => e.props?.onClick && e.props.title?.props?.text === 'Tides').props.onClick();
  assert.deepEqual(await s.saves(), ['Save 2 shows and 2 episodes']);
});

// These show everything when they open, so Save all was never there then, and a search doesn't bring it
test('Notes and Calls: Save, then how many a search left', async t => {
  const note = (note_id, title) => ({ note_id, title, body: title, created: WHEN, modified: WHEN });
  const notes = await opened(t, 'explore/NoteExplorer', { list_notes: { notes: [note(1, 'Groceries'), note(2, 'Trip'), note(3, 'Trip two')] } });
  assert.deepEqual(await notes.saves(), ['Save']);
  assert.deepEqual(await notes.saves({ query: 'trip' }), ['Save 2 notes']);
  const call = (call_id, contact_name) => ({ call_id, contact_name, address: '', date: WHEN, duration: 5, direction: 'incoming', status: 'answered', app: 'Phone' });
  const calls = await opened(t, 'explore/CallExplorer', { list_calls: { calls: [call(1, 'Dad'), call(2, 'Riley')], total: 2 } });
  assert.deepEqual(await calls.saves(), ['Save']);
  assert.deepEqual(await calls.saves({ query: 'dad' }), ['Save 1 call']);
});

test('Web history: Save over the charts, and how many page visits over the list', async t => {
  const visit = (visit_id, domain) => ({ visit_id, domain, title: domain, url: `https://${domain}/`, visit_date: WHEN, browser: 'safari', visit_count: 1 });
  const s = await opened(t, 'explore/BrowserHistoryExplorer', { list_browser_history: { visits: [visit('a', 'example.com'), visit('b', 'example.org')] } });
  assert.deepEqual(await s.saves(), ['Save']);
  const list = find(await s.draw({ query: 'example.org' }), e => e.type?.name === 'BrowserHistoryTable');
  const bar = renderToStaticMarkup(list).match(/data-save-buttons[^>]*>([\s\S]*?)<\/div>/)[1].replace(/<[^>]+>/g, '');
  assert.equal(bar, 'Save 1 page visit');
  const window_ = async () => { find(await s.draw(), e => e.type?.name === 'BrowserHistoryTable').props.onSave(list.props.visits.slice(0, 1)); return find(await s.draw(), e => e.props?.rows).props; };
  const { title, rows, whole } = await window_(); // its dates and the count under them: ListSaveDialog
  assert.deepEqual([title, rows.length, whole], ['Save page visits that match “example.org”', 1, false]);
});

test('Address book: Save contacts, then how many a search left', async t => {
  const card = (id, display_name) => ({ id, display_name, first_name: display_name, last_name: '', organization: '', phones: [], emails: [], note: '' });
  const ctx = { index: { addressBook: [card(1, 'Ana'), card(2, 'Riley'), card(3, 'Riley Two')], entries: [], loadingTypes: new Set() }, openTab() {} };
  const s = await opened(t, 'explore/ContactExplorer', {}, { ctx });
  assert.deepEqual(await s.saves(), ['Save contacts']);
  assert.deepEqual(await s.saves({ query: 'riley' }), ['Save 2 contacts']);
  for (const id of ['2', '3']) find(await s.draw(), e => e.props?.card && e.key === id).props.onPick(id, false);
  assert.deepEqual(await s.saves({ query: '' }), ['Save 2 selected']);
});

test('Deleted messages: Save, then how many conversations a search left', async t => {
  const found = id => ({ recovery_id: id, source: 'orphaned', chat_id: 1, chat_identifier: id, display_name: id, service: 'iMessage', is_group: false, message_count: 1, last_message_date: WHEN, last_message_preview: '' });
  const s = await opened(t, 'explore/RecordRecoveryView', { recover_messages: {
    conversations: [found('Ana'), found('Riley')], messages_by_conversation: {}, scanned: { recently_deleted: 0, orphaned: 2 }, schema_support: { recently_deleted: true },
  } });
  find(await s.draw(), e => e.props?.action).props.action.props.children[0].props.onClick();
  assert.deepEqual(await s.saves(), ['Save']);
  assert.deepEqual(await s.saves({ query: 'riley' }), ['Save 1 conversation']);
});

test('Timeline: Save, then what the dates and kinds leave', async t => {
  const at = (id, type, timestamp) => ({ id, type, timestamp, contactIdentifier: null, contactName: 'Riley', [type]: {} });
  const index = {
    entries: [at('c1', 'call', '2026-08-02T12:00:00'), at('v1', 'voicemail', '2026-08-01T12:00:00'), at('c2', 'call', '2026-08-01T11:00:00')],
    contacts: [], addressBook: [], identifierGroupMap: new Map(), counts: { message: 0, whatsapp: 0, call: 2, photo: 0, voicemail: 1, note: 0, browser: 0 },
    loading: false, loadingTypes: new Set(), errors: {}, messageCap: null, whatsappCap: null, slowChats: { message: 0, whatsapp: 0 }, loadDay() {},
  };
  const s = await opened(t, 'timeline/TimelineView', {}, { index });
  assert.deepEqual(await s.saves(), ['Save']);
  const filter = async patch => { find(await s.draw(), e => e.props?.onFiltersChange).props.onFiltersChange(patch); return s.saves(); };
  assert.deepEqual(await filter({ dateFrom: '2026-08-01', dateTo: '2026-08-01' }), ['Save 2 events']);
  assert.deepEqual(await filter({ types: new Set(['call']) }), ['Save 1 call'], 'one kind by its name');
});
