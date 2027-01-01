// Save everything (src/lib/saveEverything.ts): what it saves, where and in which order, and what it
// says when part of it fails, the drive fills up or goes away, or the person stops it. And the page
// it leaves to start from (src/lib/startHere.ts). The real app saving two made-up phones whole is
// scripts/e2e/suites/everything.mjs.
// Run with: node --test scripts/save-everything.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf-8');

const NO_ROOM = "There isn't enough space to save here. Free up some space or choose another folder.";
const UNFINISHED = "The save couldn't finish. Check that the drive is still connected, or choose another folder.";
const FOLDER = "/save/Maren's iPhone";

const KINDS = [
  { kind: 'messages', count: 1410, chats: 2, bytes: 5e6 },
  { kind: 'whatsapp', count: 88, chats: 1, bytes: 1e6 },
  { kind: 'photos', count: 210, also: 5, bytes: 60e9, live: 12, not_in_backup: 5700, missing_from_folder: 0 },
  { kind: 'contacts', count: 1, bytes: null },
  { kind: 'calls', count: 9, bytes: null },
  { kind: 'voicemail', count: 7, bytes: 1e6 },
  { kind: 'voice_memos', count: 11, not_in_backup: 1, bytes: 2e6 },
  { kind: 'calendar', count: 43, also: 11, bytes: null },
  { kind: 'notes', count: 26, also: 1, bytes: null },
  { kind: 'files', count: 3, bytes: 4e6 },
  { kind: 'browser_history', count: 357, bytes: null },
  { kind: 'podcasts', count: 5, followed: 2, bytes: null },
];
const PLAN = { iphone: "Maren's iPhone", ios: '26.5', backed_up: '2026-06-28T21:10:00-07:00', encrypted: true, kinds: KINDS };

/** What the engine answers each call with; a test replaces some. */
const ENGINE = {
  check_missing: () => ({}),
  list_conversations: () => ({ conversations: [{ chat_id: 1, display_name: 'Karin', chat_identifier: '+1' }, { chat_id: 2, display_name: 'Theo', chat_identifier: '+2' }] }),
  export_conversations: p => ({ files: [`${p.output_dir}/Karin.html`, `${p.output_dir}/Theo & co #1.html`], message_count: 1410, failed_files: 0, missing_files: 0 }),
  list_whatsapp_chats: () => ({ conversations: [{ chat_id: 1, display_name: 'Riley' }] }),
  export_whatsapp_chats: p => ({ files: [`${p.output_dir}/Riley.html`], message_count: 88, failed_files: 0, missing_files: 0 }),
  export_photos: () => ({ exported: 210, errors: 0, already_there: 0, not_in_backup: 5700, missing_from_folder: 0, folders: [] }),
  list_contacts: () => ({ contacts: [{ first_name: 'Theo', last_name: '', display_name: 'Theo', organization: '', phones: [], emails: [], note: '' }] }),
  export_calls: p => ({ success: true, count: 9, file: `${p.output_dir}/call_history.${p.format}` }),
  export_voicemails: p => ({ exported: 7, path: `${p.output_dir}/Voicemail`, file: `${p.output_dir}/Voicemail/Voicemails.html`, no_recording: 0, not_converted: 0 }),
  export_voice_memos: p => ({ status: 'success', count: 11, path: `${p.output_dir}/Voice Memos`, not_in_backup: 1, failed: 0 }),
  export_calendar: p => ({ status: 'success', count: 43, files: [`${p.output_dir}/Calendar/Home.ics`] }),
  export_notes: p => ({ status: 'ok', count: 26, file: `${p.output_dir}/Notes.html`, files: [`${p.output_dir}/Notes.html`] }),
  export_files: p => ({ status: 'success', count: 3, path: `${p.output_dir}/Files`, files: [] }),
  export_browser_history: p => ({ success: true, count: 357, file: `${p.output_dir}/browser_history_export.html` }),
  export_podcasts: p => ({ status: 'success', count: 5, files: [`${p.output_dir}/Podcasts.${p.format}`] }),
};

/** The library with a stand-in bridge: `engine` replaces answers (throw to fail), `page` is told each page written. */
function setUp(t, { engine = {}, page = () => {} } = {}) {
  const pages = [];
  const done = [];
  const bridge = fakeBridge({
    call: async (method, params) => {
      try {
        return { success: true, data: (engine[method] ?? ENGINE[method])(params) };
      } catch (e) {
        return { success: false, error: e.message };
      }
    },
    writeNewFile: async (folder, name, extension) => `${folder}/${name}.${extension}`,
    onNotification: () => () => {},
  });
  bridge.api.everything = {
    folder: async (parent, name) => (name.includes(', saved ') ? FOLDER : `${parent}/${name}`),
    page: async (folder, html) => { page(pages.length); pages.push(html); return `${folder}/Start here.html`; },
    done: counts => done.push(counts),
  };
  t.after(bridge.restore);
  // One copy of the modules it shares with the rest of the app: the card's saves, and which backup is open
  const saving = loadTs('src/lib/saving.ts');
  const caches = loadTs('src/lib/backupCaches.ts');
  const lib = loadTs('src/lib/saveEverything.ts', { expose: ['STOPS_ALL'], stubs: { './saving': saving, './backupCaches': caches } });
  return { lib, bridge, pages, done, saving, caches };
}

/** As the window does it: one save, its folder chosen, then all of it. */
async function saveAll(s, { chosen = KINDS.map(k => k.kind), plan = PLAN } = {}) {
  const over = s.saving.beginSave('export');
  s.saving.savePlaceChosen();
  try {
    return await s.lib.saveEverything({ udid: 'u', plan, chosen, parent: '/save' });
  } finally {
    over();
  }
}
const calls = s => s.bridge.calls.filter(c => c[0] === 'call').map(([, method, params]) => [method, params]);
const exported = s => calls(s).map(([m]) => m).filter(m => m.startsWith('export_'));
const row = (result, label) => result.checklist.find(k => k.label === label);

test('it knows every kind "Save one kind" lists, and saves each of them', async t => {
  const { lib } = setUp(t);
  const panel = [...read('src/components/explore/ExportPanel.tsx').matchAll(/id: '([a-z_]+)', label:/g)].map(m => m[1]);
  assert.ok(panel.length >= 12, 'could not read KINDS from ExportPanel.tsx');
  assert.deepEqual(Object.keys(lib.EVERYTHING).sort(), [...panel].sort(),
    'a kind on Save to computer must be in Save everything too: add it to EVERYTHING, SAVES and SAVE_ORDER in src/lib/saveEverything.ts, and to python/everything_plan.py');
  assert.deepEqual([...lib.SAVE_ORDER].sort(), [...panel].sort());
  const engine = read('python/everything_plan.py').match(/^KINDS = \(([\s\S]*?)\)/m)[1];
  assert.deepEqual([...engine.matchAll(/"([a-z_]+)"/g)].map(m => m[1]).sort(), [...panel].sort());
});

test('each kind goes in its own folder, in the format that keeps the most, and nothing is asked', async t => {
  const s = setUp(t);
  const result = await saveAll(s);
  const sent = Object.fromEntries(calls(s).map(([m, p]) => [`${m} ${p.format ?? ''}`.trim(), p]));
  assert.equal(sent['export_conversations html'].output_dir, `${FOLDER}/Messages`);
  assert.equal(sent['export_conversations html'].mode, 'separate');
  assert.deepEqual(sent['export_conversations html'].chat_ids, [1, 2]);
  assert.equal(sent['export_whatsapp_chats html'].output_dir, `${FOLDER}/WhatsApp`);
  assert.equal(sent.export_photos.output_dir, `${FOLDER}/Photos and videos`);
  assert.deepEqual([sent.export_photos.options.album_id, sent.export_photos.options.folder_structure, sent.export_photos.options.format], ['__library__', 'flat', 'original']);
  assert.equal(sent['export_calls html'].output_dir, `${FOLDER}/Calls`);
  assert.ok(sent['export_calls csv']);
  // These make a folder of their own inside the one they're given
  assert.deepEqual([sent.export_voicemails.output_dir, sent.export_voicemails.folder_name], [FOLDER, 'Voicemail']);
  assert.deepEqual([sent['export_calendar ics'].output_dir, sent['export_calendar ics'].folder_name], [FOLDER, 'Calendar']);
  assert.equal(sent['export_voice_memos recordings'].output_dir, FOLDER);
  assert.equal(sent.export_files.output_dir, FOLDER);
  assert.deepEqual([sent['export_notes html'].output_dir, sent['export_notes html'].mode], [`${FOLDER}/Notes`, 'merged']);
  assert.equal(sent['export_browser_history html'].output_dir, `${FOLDER}/Web history`);
  assert.ok(sent['export_podcasts csv'] && sent['export_podcasts opml']);
  assert.deepEqual(s.bridge.calls.filter(c => c[0] === 'writeNewFile').map(c => c.slice(1, 4)), [[`${FOLDER}/Contacts`, 'Contacts', 'vcf'], [`${FOLDER}/Contacts`, 'Contacts', 'csv']]);

  assert.equal(result.title, 'Saved everything in this backup');
  assert.equal(result.unfinished, undefined);
  assert.equal(result.path, FOLDER);
  assert.deepEqual(result.checklist.map(k => k.label), Object.values(s.lib.EVERYTHING).map(k => k.label), 'listed as the window lists them');
  assert.deepEqual(row(result, 'Messages'), { label: 'Messages', text: '1,410 in 2 conversations', state: 'saved', notes: [] });
  assert.deepEqual(s.done.map(({ ms, ...counts }) => counts), [{ ok: true, selected: 12, saved: 12, failed: 0 }]);
});

test('a number bigger than the main page has says why: in the window, the checklist and the page', async t => {
  const s = setUp(t);
  const words = kind => s.lib.countWords(KINDS.find(k => k.kind === kind));
  assert.equal(words('photos'), '210 photos and videos, with 5 hidden');
  assert.equal(words('calendar'), '43 events, with 11 from subscribed calendars');
  assert.equal(words('contacts'), '1 contact');
  const result = await saveAll(s);
  assert.equal(row(result, 'Photos and videos').text, '210, with 5 hidden');
  assert.equal(row(result, 'Calendar').text, '43, with 11 from subscribed calendars');
  assert.match(s.pages.at(-1), /<strong>210 photos and videos, with 5 hidden<\/strong>[\s\S]*<strong>43 events, with 11 from subscribed calendars<\/strong>/);

  // With some that couldn't be copied there's no telling how many of them were hidden
  const fewer = setUp(t, { engine: { export_photos: () => ({ ...ENGINE.export_photos(), exported: 200, errors: 10 }) } });
  assert.equal(row(await saveAll(fewer), 'Photos and videos').text, '200');
});

test('the photos go last and the contacts first, so a drive that fills up loses the least', async t => {
  const s = setUp(t);
  await saveAll(s);
  assert.equal(exported(s).at(-1), 'export_photos');
  assert.equal(s.lib.SAVE_ORDER[0], 'contacts');
});

test('what the backup has no copy of is said, and is not a failure', async t => {
  const s = setUp(t, { engine: {
    export_conversations: p => ({ ...ENGINE.export_conversations(p), missing_files: 214 }),
    export_whatsapp_chats: p => ({ ...ENGINE.export_whatsapp_chats(p), missing_files: 1 }),
    export_voicemails: p => ({ ...ENGINE.export_voicemails(p), no_recording: 2, not_converted: 1 }),
    check_missing: () => ({ voicemail: { no_recording: 0, calls: [{}, {}] } }),
  } });
  const result = await saveAll(s);
  assert.equal(result.title, 'Saved everything in this backup');
  assert.equal(row(result, 'Messages').state, 'saved');
  assert.match(row(result, 'Messages').notes.join(), /214 photos and files sent in them aren't in this backup/);
  assert.match(row(result, 'WhatsApp').notes.join(), /^1 photo or file sent in them isn't in this backup: most likely it was never downloaded to the iPhone\. Each is marked/);
  assert.match(row(result, 'Photos and videos').notes.join(' '), /5,700 more photos and videos are only in iCloud.*12 Live Photos were saved as still pictures/);
  assert.match(row(result, 'Voicemail').notes.join(' '), /2 voicemails have no recording.*1 recording couldn't be made into an MP3/);
  assert.match(result.note, /2 calls left a voicemail that isn't in this backup/);
  assert.match(s.pages.at(-1), /2 calls left a voicemail/);
});

test('edited photos: why there are more files than photos, and which were saved as they were taken', async t => {
  const notes = async more => row(await saveAll(setUp(t, { engine: { export_photos: () => ({ ...ENGINE.export_photos(), ...more }) } })), 'Photos and videos').notes.join(' ');
  assert.match(await notes({ originals: 1 }), /1 was edited on the iPhone\. It's as it looks there, and its original is beside it as an extra file, with “\(original\)” in the name\./);
  assert.match(await notes({ originals: 3, edits_not_in_backup: 1 }),
    /1 edited photo was saved as it was taken, as the edit isn't in this backup\. .*3 were edited on the iPhone\. They're as they look there, and their originals are beside them as 3 extra files/);
  assert.doesNotMatch(await notes({ originals: 0, edits_not_in_backup: 0 }), /edited|original/);
});

test("files that couldn't be copied are said, and it isn't called everything", async t => {
  const s = setUp(t, { engine: {
    export_conversations: p => ({ ...ENGINE.export_conversations(p), files: [`${p.output_dir}/Karin.html`], failed_files: 3 }),
    export_photos: () => ({ ...ENGINE.export_photos(), exported: 200, errors: 4, missing_from_folder: 6, originals_not_copied: 2 }),
  } });
  const result = await saveAll(s);
  assert.equal(result.title, "Saved, but some files couldn't be copied");
  assert.equal(row(result, 'Messages').state, 'partly');
  assert.match(row(result, 'Messages').notes.join(' '), /1 conversation couldn't be read\. 3 files sent in them couldn't be copied/);
  assert.match(row(result, 'Photos and videos').notes.join(' '), /4 photos and videos couldn't be copied\. 2 originals of edited photos couldn't be copied\. 6 photos and videos were missing from the backup's folder/);
});

test("one kind failing doesn't stop the rest", async t => {
  const s = setUp(t, { engine: { export_calendar: () => ({ error: 'The calendar database is damaged.' }) } });
  const result = await saveAll(s);
  assert.equal(result.unfinished, 'trouble');
  assert.equal(result.title, 'Saved 11 of 12 kinds of data');
  assert.match(result.detail, /^Calendar couldn't be saved\./);
  assert.deepEqual(row(result, 'Calendar'), { label: 'Calendar', text: 'The calendar database is damaged.', state: 'not_saved', notes: [] });
  assert.equal(exported(s).at(-1), 'export_photos');
  assert.match(s.pages.at(-1), /What isn't here[\s\S]*The calendar database is damaged/);
  assert.doesNotMatch(s.pages.at(-1), /class="warn"/);
  assert.deepEqual([s.done[0].ok, s.done[0].failed], [true, 1]);
});

test('a full drive stops it, and says what was saved', async t => {
  const s = setUp(t, { engine: { export_whatsapp_chats: () => { throw new Error(NO_ROOM); } } });
  const result = await saveAll(s);
  assert.equal(result.unfinished, 'trouble');
  assert.match(result.title, /^Stopped early: saved 8 of 12 kinds of data$/);
  assert.match(result.detail, /^There isn't enough space to save here\. What was saved is in/);
  assert.ok(!exported(s).includes('export_photos'), 'nothing is tried after it');
  assert.match(row(result, 'Photos and videos').text, /stopped before this/);
  assert.match(s.pages.at(-1), /class="warn"[\s\S]*stopped before it was finished/);
  assert.equal(s.done[0].ok, false);
});

test("photos cut short by a full drive: the page still leads to the ones that were saved", async t => {
  const why = `${NO_ROOM} The 3,214 photos saved before that are complete.`;
  const s = setUp(t, { engine: { export_photos: () => ({ error: why }) } });
  const result = await saveAll(s);
  assert.equal(row(result, 'Photos and videos').text, why);
  assert.match(s.pages.at(-1), /3,214 photos saved before that[\s\S]*href="Photos%20and%20videos"/);
});

test('a drive that has gone stops it: the page can no longer be written', async t => {
  // The page before anything, then one after each kind: the fourth kind's can't be
  const s = setUp(t, { page: n => { if (n >= 4) throw new Error(UNFINISHED); } });
  const result = await saveAll(s);
  assert.match(result.title, /^Stopped early: saved 3 of 12/);
  assert.match(result.detail, /Check that the drive is still connected/);
  assert.equal(result.checklist.filter(k => k.state === 'saved').length, 3, "the kind it was on isn't called saved");
});

test('the words that stop all of it are the ones the engine and the app use', t => {
  const { lib } = setUp(t);
  const save = read('python/save_files.py');
  for (const name of ['NO_ROOM', 'NO_ROOM_TO_DECRYPT']) {
    const words = [...save.match(new RegExp(`^${name} = ([\\s\\S]*?)\\n(?=[A-Z])`, 'm'))[1].matchAll(/"([^"]*)"/g)].map(m => m[1]).join('');
    assert.match(words, lib.STOPS_ALL, name);
  }
  assert.ok(read('python/backup.py').includes("OpenExtract can't reach this backup now"));
  const sidecar = read('electron/sidecar.ts');
  for (const words of ['Sidecar exited', 'Python sidecar is not running', 'Part of OpenExtract is missing', 'Sidecar call timed out', 'OpenExtract is still busy with']) {
    assert.ok(sidecar.includes(words), words);
    assert.match(words, lib.STOPS_ALL);
  }
  assert.ok(save.includes('saved before that'));
  assert.doesNotMatch('The calendar database is damaged.', lib.STOPS_ALL);
});

test("the engine's trouble is said in words for people, and stops the rest", async t => {
  for (const [said, words] of [['Sidecar call timed out: export_notes', /took too long without getting any further/], ['Sidecar exited with code 1', /reads backups stopped/]]) {
    const s = setUp(t, { engine: { export_notes: () => { throw new Error(said); } } });
    const result = await saveAll(s);
    assert.match(row(result, 'Notes').text, words);
    assert.match(result.detail, words);
    assert.doesNotMatch(JSON.stringify(result), /sidecar/i);
    assert.ok(!exported(s).includes('export_photos'));
  }
});

test('another backup of the same iPhone opened meanwhile: the rest would come from that one, so it stops', async t => {
  const s = setUp(t, { engine: {
    export_calls: p => { s.caches.backupOpened('/b/another-iphone', '2026', 'v'); return ENGINE.export_calls(p); },
    export_notes: p => { s.caches.backupOpened('/b/newer', '2026', 'u'); return ENGINE.export_notes(p); },
  } });
  s.caches.backupOpened('/b/older', '2025', 'u');
  const result = await saveAll(s);
  assert.match(result.detail, /Another backup of this iPhone was opened/);
  assert.equal(row(result, 'Notes').state, 'saved');
  assert.equal(row(result, 'Web history').state, 'not_saved');
});

test('stopping after a part: the ones saved are kept, and it is not an error', async t => {
  const s = setUp(t, { engine: { export_notes: p => { s.saving.stopAfterPart(s.saving.currentSaves()[0].id); return ENGINE.export_notes(p); } } });
  const result = await saveAll(s);
  assert.equal(result.unfinished, 'stopped');
  assert.equal(result.title, 'Saved 4 of 12 kinds of data');
  assert.equal(row(result, 'Notes').state, 'saved', 'the part it was on is finished');
  assert.ok(!exported(s).includes('export_browser_history'));
});

test('while it runs, the card and every Save everything button know, and which part it is on', async t => {
  const { saveStatus } = loadTs('src/lib/savingWords.ts');
  const seen = [];
  const look = answer => p => {
    assert.equal(s.saving.savingEverything(), true);
    seen.push(saveStatus(s.saving.currentSaves()[0]));
    return answer(p);
  };
  const s = setUp(t, { engine: { list_contacts: look(ENGINE.list_contacts), export_notes: look(ENGINE.export_notes), export_photos: look(ENGINE.export_photos) } });
  await saveAll(s);
  assert.deepEqual(seen.map(x => [x.heading, x.text]), [
    ['Saving everything: Contacts, 1 of 12', 'Saving contacts…'],
    ['Saving everything: Notes, 4 of 12', 'Saving notes…'],
    ['Saving everything: Photos and videos, 12 of 12', 'Saving photos and videos…'],
  ]);
  assert.ok(seen.every(x => x.percent !== null && x.percent < 5), 'the bar is of all of it, and nearly all of it is 60 GB of photos');
  assert.ok(seen[0].onStop && !seen[2].onStop, "the last part has nothing after it to stop");
  assert.equal(s.saving.savingEverything(), false);
});

test('unticked kinds are left out, and the page says so', async t => {
  const s = setUp(t);
  const result = await saveAll(s, { chosen: ['contacts', 'notes'] });
  assert.equal(result.title, 'Saved 2 kinds of data');
  assert.deepEqual(result.checklist.map(k => k.label), ['Contacts', 'Notes']);
  assert.deepEqual(exported(s), ['export_notes']);
  assert.match(s.pages.at(-1), /What isn't here[\s\S]*Messages[\s\S]*Left out: it was unticked/);
});

test('kinds the backup has with nothing it could save are said: all in iCloud, or unreadable', async t => {
  const s = setUp(t);
  const plan = { ...PLAN, encrypted: false, left_out: ['calls', 'browser_history'], kinds: [
    { kind: 'whatsapp', problem: "This version of WhatsApp can't be read yet." },
    { kind: 'photos', count: 0, bytes: 0, not_in_backup: 5700 },
    { kind: 'calls', count: 9, bytes: null },
  ] };
  assert.deepEqual(plan.kinds.map(s.lib.canSave), [false, false, true]);
  const result = await saveAll(s, { plan, chosen: ['calls'] });
  assert.equal(result.title, "Saved, but not everything could be read", "WhatsApp couldn't be read, so it isn't everything");
  assert.deepEqual(result.checklist.map(k => [k.label, k.state]), [['Calls', 'saved'], ['WhatsApp', 'not_saved'], ['Photos and videos', 'not_saved']]);
  assert.match(row(result, 'Photos and videos').text, /^5,700 photos and videos are only in iCloud/);
  assert.equal(result.note, "This backup isn't encrypted, so the iPhone left its call history and web history out of it. Only an encrypted backup has them. The 9 calls here are the ones that left a voicemail.");
  assert.match(s.pages.at(-1), /What the backup doesn't have[\s\S]*5,700 photos and videos[\s\S]*isn't encrypted/);
});

test("what couldn't be read is named in the list at the end, whole kinds and parts of one", async t => {
  const s = setUp(t);
  const plan = { ...PLAN, kinds: [
    { kind: 'messages', problem: 'Messages are in this backup but could not be read.' }, { kind: 'calls', count: 9, incomplete: 'Some calls could not be read.' }, { kind: 'notes', count: 26 },
  ] };
  const result = await saveAll(s, { plan, chosen: ['calls', 'notes'] });
  assert.equal(result.title, 'Saved, but not everything could be read');
  assert.deepEqual(result.checklist.map(k => [k.label, k.state, k.text, k.notes]), [
    ['Calls', 'partly', '9', ['Some calls could not be read.']], ['Notes', 'saved', '26', []],
    ['Messages', 'not_saved', 'Messages are in this backup but could not be read.', []],
  ]);
  assert.match(s.pages.at(-1), /Some calls could not be read\.[\s\S]*Messages are in this backup but could not be read\./);
  // Unticked, the calls don't matter; the messages do
  const all = { ...PLAN, kinds: plan.kinds.slice(1) };
  assert.equal((await saveAll(setUp(t), { plan: all, chosen: ['notes'] })).title, 'Saved 1 kind of data');
});

// ── Before the save: what isn't there ────────────────────────────────────────

test("what only an encrypted backup has is in the window's list before the save, with why", t => {
  const { lib } = setUp(t);
  const rows = (plan, missing = null) => lib.missingRows({ ...PLAN, encrypted: false, ...plan }, missing).map(r => [r.label, r.why, !!r.encrypted]);
  const only = 'Only an encrypted backup has it.';
  assert.deepEqual(rows({ kinds: [], left_out: ['calls', 'browser_history'] }), [['Call history', only, true], ['Web history', only, true]]);
  assert.equal(lib.leftOutNames({ ...PLAN, kinds: [], left_out: ['calls', 'browser_history'] }), 'call history and web history');
  // Some calls are known without it, from their voicemails: what's there, and what isn't
  const calls = count => rows({ kinds: [{ kind: 'calls', count }], left_out: ['calls'] })[0][1];
  assert.equal(calls(9), 'The 9 calls above are the ones that left a voicemail. Only an encrypted backup has the rest.');
  assert.equal(calls(1), 'The one call above is one that left a voicemail. Only an encrypted backup has the rest.');
  // Firefox keeps its own, which any backup has
  const firefox = { ...PLAN, kinds: [{ kind: 'browser_history', count: 12 }], left_out: ['browser_history'] };
  assert.equal(rows(firefox)[0][1], "The 12 page visits above are from Firefox. Only an encrypted backup has Safari's.");
  assert.match(lib.unencryptedWords(firefox), /left Safari's history out of it\. Only an encrypted backup has it\.$/);
  // An encrypted one, and a kind the iPhone never had: nothing to say
  assert.deepEqual(rows({ encrypted: true, kinds: [{ kind: 'notes', count: 3 }], left_out: [] }), []);
  assert.equal(lib.unencryptedWords({ ...PLAN, left_out: [] }), null);
});

test('what the main page says is not in the backup yet is in the list too, with the same steps', t => {
  const { lib } = setUp(t);
  const { missingItems } = loadTs('src/lib/missingData.ts');
  const missing = { voicemail: { no_recording: 1, calls: [{}, {}] }, whatsapp: { missing: 1, total: 4 }, photos: { missing: 600 } };
  const plan = { ...PLAN, kinds: [{ kind: 'photos', count: 210, not_in_backup: 605 }, { kind: 'voice_memos', count: 11, not_in_backup: 1 }] };
  const rows = lib.missingRows(plan, missing);
  const [voicemail, whatsapp] = missingItems(missing);
  assert.deepEqual(rows.map(r => [r.label, r.why, !!r.howTo, !!r.many]), [
    ['3 voicemails', voicemail.line, true, true], ['1 photo or file in WhatsApp', whatsapp.line, true, false],
    // The save's own number, hidden ones too
    ['605 photos and videos in Photos', 'Only in iCloud when the backup was made.', true, true],
    ['Voice Memos', "1 recording isn't in this backup, and may be only in iCloud.", false, false],
  ]);
  assert.deepEqual(rows[0].howTo, voicemail.howTo);
  // Nothing of theirs is missing: no rows
  assert.deepEqual(lib.missingRows({ ...PLAN, kinds: [{ kind: 'photos', count: 210, not_in_backup: 0 }] }, { voicemail: { no_recording: 0, calls: [] } }), []);
});

test("kinds that are there but can't be saved are in that list, and say why", t => {
  const { lib } = setUp(t);
  const rows = lib.missingRows({ ...PLAN, kinds: [
    { kind: 'whatsapp', problem: "WhatsApp is on this iPhone, but its chats aren't in the backup.", left_out: true },
    { kind: 'photos', count: 0, not_in_backup: 5700 }, { kind: 'notes', problem: 'damaged' },
  ] }, null);
  // Damaged notes are in the backup: the window has them apart from what isn't
  assert.deepEqual(rows.map(r => [r.label, r.why, !!r.unread]), [
    ['WhatsApp', "Can't be saved. WhatsApp is on this iPhone, but its chats aren't in the backup.", false], ['Notes', 'damaged', true],
    ['5,700 photos and videos in Photos', 'Only in iCloud when the backup was made.', false],
  ]);
  const gone = lib.missingRows({ ...PLAN, kinds: [{ kind: 'photos', count: 0, not_in_backup: 0, missing_from_folder: 6 }] }, null);
  assert.deepEqual(gone.map(r => r.why), ["Can't be saved. Its files are missing from the backup's folder."]);
});

test('the way to an encrypted backup is called what Back up my iPhone calls it', t => {
  const { lib } = setUp(t);
  const choice = read('src/components/backup/SetupCards.tsx').match(/onEncrypt\(true\)\} title="([^"]+)"/)[1];
  assert.equal(lib.ENCRYPT_HOW, `choose ${choice}`);
});

test('voice memos all in iCloud: their list is saved', async t => {
  const s = setUp(t, { engine: { export_voice_memos: p => ({ status: 'success', count: 12, path: `${p.output_dir}/Voice Memos.csv` }) } });
  const result = await saveAll(s, { plan: { ...PLAN, kinds: [{ kind: 'voice_memos', count: 0, not_in_backup: 12, bytes: 0 }] }, chosen: ['voice_memos'] });
  const [, params] = calls(s).find(([m]) => m === 'export_voice_memos');
  assert.deepEqual([params.format, params.output_dir], ['csv', `${FOLDER}/Voice Memos`]);
  assert.equal(row(result, 'Voice Memos').text, '12 listed');
});

test('podcasts with none followed have no subscription list to save', async t => {
  const s = setUp(t);
  await saveAll(s, { plan: { ...PLAN, kinds: [{ kind: 'podcasts', count: 5, followed: 0 }] }, chosen: ['podcasts'] });
  assert.deepEqual(calls(s).filter(([m]) => m === 'export_podcasts').map(([, p]) => p.format), ['csv']);
});

test("the folder's name: the iPhone's, and the day", t => {
  const { lib } = setUp(t);
  const day = new Date(2026, 11, 31);
  const date = day.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  assert.equal(lib.everythingFolderName("Maren's iPhone", day), `Maren's iPhone, saved ${date}`);
  assert.equal(lib.everythingFolderName('  ', day), `iPhone, saved ${date}`);
  // A long one is cut before the date, and never through the middle of an emoji
  assert.equal(lib.everythingFolderName('📱'.repeat(80), day), `${'📱'.repeat(60)}, saved ${date}`);
});

test('the room it needs, against the room there is', t => {
  const { lib } = setUp(t);
  assert.equal(lib.sizeWords(lib.roomNeeded(KINDS)), '60 GB');
  assert.equal(lib.hasRoom(KINDS, 50e9), false);
  assert.equal(lib.hasRoom(KINDS, 80e9), true);
  assert.equal(lib.hasRoom(KINDS.filter(k => k.kind !== 'photos'), 50e9), true);
  assert.equal(lib.hasRoom(KINDS, 0), false);
  assert.equal(lib.hasRoom(KINDS, null), true, "not knowing isn't a reason to stop");
  assert.deepEqual([null, 0, 400_000, 1.6e6, 134e6, 1.25e9].map(lib.sizeWords), ['', '', '', '2 MB', '134 MB', '1.3 GB']);
});

// ── The page ─────────────────────────────────────────────────────────────────

const PAGE = {
  iphone: 'Bob <b>& Co</b>', root: 'E:\\Saves\\Bob, saved', state: 'finished', savedOn: new Date(2026, 11, 31), backedUp: null, ios: null, absent: [], notRead: 'Not read.',
  kinds: [{ label: 'Messages', text: '2 messages', about: 'Pages.', open: [], more: { label: 'All 1 conversation', links: [{ label: 'A & B', path: 'E:\\Saves\\Bob, saved\\Messages\\A & B #1.html' }] } }],
};

test('Start here.html: names are only ever text, links work from its folder, and it needs nothing else', t => {
  setUp(t);
  const { startHere, hrefFrom } = loadTs('src/lib/startHere.ts');
  const html = startHere(PAGE);
  assert.match(html, /<h1>Bob &lt;b&gt;&amp; Co&lt;\/b&gt;<\/h1>/);
  assert.match(html, /<a href="Messages\/A%20%26%20B%20%231\.html">A &amp; B<\/a>/);
  assert.equal(hrefFrom('/save/x', '/save/x/Photos and videos/2024'), 'Photos%20and%20videos/2024');
  assert.doesNotMatch(html, /<script|<link|<img|https?:\/\/|undefined|null/);
  assert.doesNotMatch(html, /—/);
});

test("Start here.html: a save that was cut short says so, without waiting for the end", t => {
  setUp(t);
  const { startHere } = loadTs('src/lib/startHere.ts');
  assert.match(startHere({ ...PAGE, state: 'saving' }), /class="warn">This save wasn't finished when this page was written/);
  assert.match(startHere({ ...PAGE, state: 'stopped' }), /class="warn">This save stopped before it was finished/);
  assert.doesNotMatch(startHere(PAGE), /class="warn"/);
});

// ── Counting, before the window has anything to tick ─────────────────────────

/** An engine with two messages and a photo, that answers each kind's count when answer() is called. */
function counting(t) {
  const asked = [], waiting = [];
  const bridge = fakeBridge({
    call: (method, params) => {
      asked.push(method === 'plan_everything' ? params.kind : method);
      const kinds = { messages: [{ kind: 'messages', count: 2, chats: 1, bytes: 1400 }], photos: [{ kind: 'photos', count: 1, bytes: 9 }] }[params.kind] ?? [];
      const leftOut = ['calls', 'browser_history'].filter(k => k === params.kind);
      return new Promise(done => waiting.push(() => done({ success: true, data: { iphone: "Maren's iPhone", encrypted: false, kinds, left_out: leftOut } })));
    },
  });
  t.after(bridge.restore);
  return { asked, async answer(times) { for (let n = 0; n < times; n++) { waiting.shift()?.(); await settle(); } } };
}

test('what there is to save is counted a kind at a time, photos last, and comes out as one count', async t => {
  const engine = counting(t);
  const s = loadTs('src/lib/saveEverything.ts');
  const plan = s.planEverything('U1');
  await engine.answer(12);
  assert.deepEqual([...engine.asked].sort(), Object.keys(s.EVERYTHING).sort());
  assert.equal(engine.asked.at(-1), 'photos');
  const { kinds, left_out, iphone } = await plan;
  assert.deepEqual([kinds.map(k => k.kind), left_out, iphone], [['messages', 'photos'], ['calls', 'browser_history'], "Maren's iPhone"]);
});

test('closing the window ends the count, so the next save has nothing to wait behind', async t => {
  const engine = counting(t);
  const { R, mount } = hooksRuntime();
  const { SaveEverythingButton } = loadTs('src/components/explore/SaveEverything.tsx', { stubs: { react: R } });
  const button = mount(SaveEverythingButton, { udid: 'U1', notInBackup: null });
  find(button(), e => e.type === 'button').props.onClick();
  const { type: Window, props } = find(button(), e => typeof e.type === 'function' && e.props.onClose);
  Object.assign(window, { addEventListener() {}, removeEventListener() {} });
  const opened = mount(Window, props);
  assert.match(textOf(opened()), /Counting what's in this backup…/);
  await engine.answer(3);
  assert.equal(engine.asked.length, 4, 'the fourth kind is being counted');
  opened.unmount();
  await engine.answer(12);
  assert.equal(engine.asked.length, 4, 'and no other after it');
  assert.ok(!engine.asked.includes('photos'));
});
