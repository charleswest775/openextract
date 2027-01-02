// Tests for the activity log (electron/activityLog.ts): that nothing but actions and counts
// can get into it, however an entry is made, and how it reads in a report and a thank-you.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-activity-test-'));

function load(rel) {
  const write = r => {
    const file = path.join(tmp, r.replace(/\.tsx?$/, '.js'));
    if (fs.existsSync(file)) return file;
    const src = fs.readFileSync(path.join(root, r), 'utf-8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out);
    for (const m of out.matchAll(/require\("(\.{1,2}\/[^"]+)"\)/g)) {
      const dep = path.join(path.dirname(r), m[1]);
      for (const ext of ['.ts', '.tsx']) if (fs.existsSync(path.join(root, dep + ext))) write(dep + ext);
    }
    return file;
  };
  return require(write(rel));
}

const log = load('electron/activityLog.ts');

// Things from a backup that must never reach the log, and the fields they're tried in.
const PRIVATE = [
  'Jane Appleseed', '+1 (415) 555-0132', 'jane@example.com', 'Meet me at 5', '/Users/jane/Backups',
  "Jane's iPhone", '00008030-001A2B3C4D5E6F70', 'C:\\Users\\jane', 'divorce lawyer',
];

function textOf(value) {
  return JSON.stringify(value);
}

function assertNoPrivate(value) {
  const text = textOf(value);
  for (const p of PRIVATE) assert.ok(!text.includes(p), `${p} got into ${text}`);
}

test('safeEvent keeps only listed words, numbers and true/false', () => {
  for (const p of PRIVATE) {
    const raw = {
      t: Date.now(), e: 'saved', screen: p, kind: p, format: p, method: p, where: p, model: p, version: p,
      ios: p, gb: p, ms: p, ok: p, encrypted: p, n: { saved: p, [p]: 3 }, name: p, text: p, query: p,
    };
    const ev = log.safeEvent(raw);
    assert.ok(ev, 'a valid event and time keep the entry');
    assertNoPrivate(ev);
    assert.deepEqual(Object.keys(ev).sort(), ['e', 't']);
  }
});

test('safeEvent drops entries that aren\'t ones the log knows', () => {
  assert.equal(log.safeEvent({ t: Date.now(), e: 'typed a message' }), null);
  assert.equal(log.safeEvent({ e: 'saved' }), null);
  assert.equal(log.safeEvent(null), null);
  assert.equal(log.safeEvent('saved'), null);
});

test('safeEvent keeps what an entry may hold', () => {
  const ev = log.safeEvent({
    t: 1, e: 'backup.opened', model: 'iPhone14,2', ios: 18, encrypted: true, gb: 64, ms: 1200, version: '0.23.0',
    n: { saved: 3, not_in_backup: 1 },
  });
  assert.deepEqual(ev, {
    t: 1, e: 'backup.opened', model: 'iPhone14,2', ios: 18, encrypted: true, gb: 64, ms: 1200, version: '0.23.0',
    n: { saved: 3, not_in_backup: 1 },
  });
});

test('a method name must look like code', () => {
  assert.equal(log.safeEvent({ t: 1, e: 'error', method: 'list_photos' }).method, 'list_photos');
  assert.equal(log.safeEvent({ t: 1, e: 'error', method: 'backup.start' }).method, 'backup.start');
  assert.equal(log.safeEvent({ t: 1, e: 'error', method: 'pdf:export_notes' }).method, 'pdf:export_notes');
  assert.equal(log.safeEvent({ t: 1, e: 'error', method: 'Jane Appleseed' }).method, undefined);
  assert.equal(log.safeEvent({ t: 1, e: 'error', method: 'jane appleseed' }).method, undefined);
});

test('describeCall reads a save for counts only', () => {
  const params = {
    udid: '00008030-001A2B3C4D5E6F70', chat_ids: [1, 2, 3], conversation_names: { 1: 'Jane Appleseed' },
    format: 'pdf', output_dir: '/Users/jane/Backups', query: 'divorce lawyer', display_name: 'Jane Appleseed',
  };
  const ev = log.describeCall('export_conversations', params,
    { ok: true, result: { exported: 2, not_in_backup: 1, output_dir: '/Users/jane/Backups', files: ['/Users/jane/Backups/Jane Appleseed.pdf'] } },
    4200);
  assertNoPrivate(ev);
  assert.equal(ev.e, 'saved');
  assert.equal(ev.kind, 'conversations');
  assert.equal(ev.format, 'pdf');
  assert.equal(ev.ms, 4200);
  assert.deepEqual(ev.n, { selected: 3, saved: 2, not_in_backup: 1 });
  assert.equal(log.describeEvent(ev), "Saved 2 of 3 conversations as a PDF; 1 wasn't in the backup (took 4 seconds)");
});

test('Voicemail: a save says which list it held and how many had no recording (OE-342/343)', () => {
  const deleted = log.describeCall('export_voicemails',
    { udid: '00008030-001A2B3C4D5E6F70', output_dir: '/Users/jane/Backups', voicemail_ids: ['3', '4', 'A-0B1C2D3E.9'] },
    { ok: true, result: { status: 'success', exported: 3, path: '/Users/jane/Backups', lists: { voicemail: 0, spam: 0, deleted: 3 }, no_recording: 1 } });
  assertNoPrivate(deleted);
  assert.deepEqual(deleted.n, { selected: 3, saved: 3, no_recording: 1, voicemail: 0, spam: 0, deleted: 3 });
  assert.equal(log.describeEvent(deleted), 'Saved 3 voicemails from Deleted; 1 had no recording in the backup');

  const damaged = log.describeCall('export_voicemails', { udid: 'u', output_dir: '/Users/jane' },
    { ok: true, result: { status: 'success', exported: 5, lists: { voicemail: 5, spam: 0, deleted: 0 }, no_recording: 0, not_converted: 2 } });
  assert.equal(log.describeEvent(damaged), "Saved 5 voicemails from Voicemail; 2 couldn't be made into an MP3");

  const all = log.describeCall('export_voicemails', { udid: 'u', output_dir: '/Users/jane' },
    { ok: true, result: { status: 'success', exported: 1293, lists: { voicemail: 40, spam: 3, deleted: 1250 }, no_recording: 0 } });
  assert.equal(log.describeEvent(all), 'Saved 1,293 voicemails (40 Voicemail, 3 Spam, 1,250 Deleted)');

  // A save from before the counts (or another kind) reads as it did
  const plain = log.describeCall('export_voicemails', { udid: 'u' }, { ok: true, result: { exported: 1293 } });
  assert.equal(log.describeEvent(plain), 'Saved 1,293 voicemails');
});

test("One person's history: what was saved, not how many ids were sent (OE-396)", () => {
  const ids = { chat_ids: [4], call_ids: Array.from({ length: 39 }, (_, i) => String(i)), voicemail_ids: [], note_ids: [] };
  const result = { message_count: 2310, media: { copied: 210, not_in_backup: 3, failed: 1 }, media_folder: '/Users/jane/Jane Appleseed_attachments' };
  const whole = log.describeCall('pdf:export_person', { udid: 'u', display_name: 'Jane Appleseed', ...ids }, { ok: true, result }, 8000);
  assertNoPrivate(whole);
  assert.deepEqual(whole.n, { saved: 2310, files_not_in_backup: 3, files_failed: 1 });
  assert.equal(log.describeEvent(whole),
    "Saved a person's history as a PDF, with 2,310 items; 3 files weren't in the backup, 1 file couldn't be read (took 8 seconds)");
  // With the engine's counts by kind it says what they were: "items" named nothing
  const kinds = log.describeCall('pdf:export_person', { udid: 'u', display_name: 'Jane Appleseed', ...ids },
    { ok: true, result: { ...result, message_count: 2316, counts: { message: 2310, whatsapp: 0, call: 5, voicemail: 0, note: 1, 'Jane Appleseed': 4 } } });
  assertNoPrivate(kinds);
  assert.equal(log.describeEvent(kinds),
    "Saved a person's history as a PDF, with 2,310 messages, 5 calls and 1 shared note; 3 files weren't in the backup, 1 file couldn't be read");
  // Dates, a search or the Photos chip picked some of it out
  const part = log.describeCall('export_person', { udid: 'u', format: 'csv', ...ids, message_ids: [1, 2], whatsapp_message_ids: [] },
    { ok: true, result: { message_count: 2 } });
  assert.equal(log.describeEvent(part), "Saved part of a person's history as a spreadsheet (CSV), with 2 items");
  // Entries kept from an older version have only the ids' count: say nothing of it
  assert.equal(log.describeEvent({ t: 1, e: 'saved', kind: 'person', format: 'pdf', ok: true, n: { selected: 40 } }),
    "Saved a person's history as a PDF");
  assert.equal(log.describeEvent(log.describeCall('export_person', { udid: 'u', ...ids }, { ok: false, error: 'x' })),
    "Tried to save people's histories, but it didn't work");
});

test('A conversation as a PDF: how many messages, and the files it could only label (OE-393)', () => {
  const ev = log.describeCall('pdf:export_conversation', { udid: 'u', chat_id: 3, display_name: 'Jane Appleseed' },
    { ok: true, result: { files: ['/Users/jane/Jane Appleseed.pdf'], message_count: 8412, failed_files: 2, files_not_in_backup: 140 } }, 1_630_800);
  assertNoPrivate(ev);
  assert.equal(log.describeEvent(ev),
    "Saved a conversation as a PDF, with 8,412 messages; 140 files weren't in the backup, 2 files couldn't be read (took 27 minutes)");
  const clean = log.describeCall('export_whatsapp_chat', { udid: 'u', format: 'html' }, { ok: true, result: { file: 'x', message_count: 1, failed_files: 0 } });
  assert.equal(log.describeEvent(clean), 'Saved a WhatsApp chat as a webpage, with 1 message');
});

test('Voicemail: counting its lists, and the list tab opened (OE-342/343)', () => {
  const checked = log.describeCall('check_voicemail', { udid: '00008030-001A2B3C4D5E6F70' }, {
    ok: true,
    result: {
      lists: { voicemail: 318, spam: 14, deleted: 205 }, no_recording: { voicemail: 0, spam: 1, deleted: 11 },
      recordings: 525, stores: 2, unlisted_stores: 0, deleted_table: 0, other_files: { '.plist': 2 },
    },
  }, 300);
  assertNoPrivate(checked);
  assert.equal(checked.e, 'voicemail.checked');
  assert.deepEqual(checked.n, { voicemail: 318, spam: 14, deleted: 205, no_recording: 12 });
  assert.equal(log.describeEvent(checked),
    'Counted voicemails: 318 in Voicemail, 14 in Spam and 205 in Deleted; 12 have no recording in the backup');
  const all = log.describeCall('check_voicemail', { udid: 'u' }, {
    ok: true, result: { lists: { voicemail: 5, spam: 0, deleted: 1 }, no_recording: { voicemail: 0, spam: 0, deleted: 0 } },
  });
  assert.equal(log.describeEvent(all), 'Counted voicemails: 5 in Voicemail, 0 in Spam and 1 in Deleted');
  const none = log.describeCall('check_voicemail', { udid: 'u' }, {
    ok: true, result: { empty_reason: 'not_in_backup', lists: { voicemail: 0, spam: 0, deleted: 0 }, no_recording: {} },
  });
  assert.equal(log.describeEvent(none), 'Counted voicemails: none in this backup');
  // An answer that couldn't count is an error entry, as any failed call
  assert.equal(log.describeCall('check_voicemail', { udid: 'u' }, { ok: true, result: { error: 'Could not read voicemail.db' } }).e, 'error');

  // The list tab: one of Voicemail's three, and only on Voicemail
  const tab = log.safeEvent({ t: 1, e: 'screen', screen: 'voicemail', list: 'deleted' });
  assert.equal(tab.list, 'deleted');
  assert.equal(log.describeEvent(tab), 'Looked at Deleted voicemails');
  assert.equal(log.describeEvent(log.safeEvent({ t: 1, e: 'screen', screen: 'voicemail', list: 'spam' })), 'Looked at Spam voicemails');
  assert.equal(log.safeEvent({ t: 1, e: 'screen', screen: 'notes', list: 'deleted' }).list, undefined);
  for (const text of PRIVATE) assert.equal(log.safeEvent({ t: 1, e: 'screen', screen: 'voicemail', list: text }).list, undefined);
  assert.equal(log.describeEvent(log.safeEvent({ t: 1, e: 'screen', screen: 'voicemail' })), 'Looked at Voicemail');
});

test('Save everything: how many kinds, and nothing else of what the window sends', () => {
  const { everythingSaved } = log;
  const said = counts => log.describeEvent(everythingSaved(counts));
  assert.equal(said({ ok: true, ms: 190_000, selected: 9, saved: 9, failed: 0 }), 'Saved everything: 9 kinds of data (took 3 minutes)');
  assert.equal(said({ ok: true, ms: 10, selected: 9, saved: 8, failed: 1 }), "Saved everything: 8 of 9 kinds of data; 1 couldn't be saved");
  assert.equal(said({ ok: false, ms: 10, selected: 9, saved: 4, failed: 1 }), 'Started to save everything, and it stopped after 4 of 9 kinds of data');
  const entry = everythingSaved({ ok: true, ms: 10, selected: 9, saved: 9, failed: 0, folder: '/Users/maren', saved_from: "Maren's iPhone" });
  assert.doesNotMatch(JSON.stringify(entry), /maren/i);
  // Beside the entries of each kind's own save, it adds nothing to what was saved in all
  assert.deepEqual(log.summarizeActivity([entry]).lines, ['Saved everything']);
});

test('describeCall: photos, PDF handler, a failed save', () => {
  const photos = log.describeCall('export_photos', { output_dir: '/Users/jane' },
    { ok: true, result: { exported: 120, already_there: 4, errors: 0, not_in_backup: 30, missing_from_folder: 2 } });
  assert.equal(photos.format, 'files');
  assert.deepEqual(photos.n, { saved: 120, already_there: 4, failed: 0, not_in_backup: 30, missing_from_folder: 2 });
  assert.equal(log.describeEvent(photos), "Saved 120 photos; 4 were already in the folder, 30 weren't in the backup, 2 were missing from the backup's folder");

  // HEIC photos saved as JPEGs: a report says so, and how many had to stay HEIC.
  const jpegs = log.describeCall('export_photos', { output_dir: '/Users/jane', options: { format: 'jpeg' } },
    { ok: true, result: { exported: 120, already_there: 0, errors: 0, not_in_backup: 0, kept_heic: 2 } });
  assert.equal(jpegs.format, 'jpeg');
  assert.equal(log.describeEvent(jpegs), "Saved 120 photos as JPEGs; 2 couldn't be made into a JPEG");
  assert.equal(log.describeCall('export_photos', { options: { format: 'original' } }, { ok: true, result: { exported: 1 } }).format, 'files');

  // OE-270: a Voice Memos spreadsheet read like a second save of the recordings themselves.
  const sheet = log.describeCall('export_voice_memos', { format: 'csv', output_dir: '/Users/jane' },
    { ok: true, result: { status: 'success', count: 12, not_in_backup: 0, failed: 0 } }, 4000);
  assert.equal(sheet.format, 'csv');
  assert.equal(log.describeEvent(sheet), 'Saved 12 voice memos as a spreadsheet (CSV) (took 4 seconds)');
  const recordings = log.describeCall('export_voice_memos', { format: 'recordings', output_dir: '/Users/jane' },
    { ok: true, result: { status: 'success', count: 9, not_in_backup: 1, missing_from_folder: 0, unreadable: 2, failed: 0 } });
  assert.equal(recordings.format, 'files');
  assert.equal(log.describeEvent(recordings), "Saved 9 voice memos; 1 wasn't in the backup, 2 couldn't be read from the backup");
  assert.equal(log.describeCall('export_podcasts', { format: 'csv' }, { ok: true, result: { count: 3 } }).format, 'csv');
  assert.equal(log.describeCall('export_podcasts', { format: 'opml' }, { ok: true, result: { count: 3 } }).format, 'files');

  // A chat's Media view: how many files were picked and saved, never the chat's name or the folder
  const media = log.describeCall('save_chat_media', {
    udid: 'u', source: 'whatsapp', chat_id: 7, chat_name: 'Karin Lindqvist', output_dir: '/Users/jane', attachment_ids: [1, 2, 3, 4],
  }, { ok: true, result: { exported: 3, already_there: 1, not_in_backup: 1, errors: 0, folder: '/Users/jane/Karin Lindqvist media' } });
  assertNoPrivate(media);
  assert.ok(!JSON.stringify(media).includes('Karin'));
  assert.equal(media.kind, 'chat_media');
  assert.equal(media.format, 'files');
  assert.deepEqual(media.n, { selected: 4, saved: 3, already_there: 1, not_in_backup: 1, failed: 0 });
  const stopped = log.describeCall('save_chat_media', { attachment_ids: [1] },
    { ok: true, result: { error: "There isn't enough space to save here.", folder: '/Users/jane/Karin media' } });
  assert.equal(stopped.ok, false);
  assert.ok(!JSON.stringify(stopped).includes('Karin'));

  // Only the photos and videos of several chats: how many, never whose, and not "3 of 97", which are chats
  const pictures = log.describeCall('save_chat_pictures', {
    udid: 'u', source: 'messages', chat_ids: [1, 2], conversation_names: { 1: 'Karin Lindqvist', 2: 'Theo' }, output_dir: '/Users/jane',
  }, { ok: true, result: { exported: 460, already_there: 0, not_in_backup: 12, errors: 0, chats: 2, folder: '/Users/jane/Messages photos and videos' } });
  assertNoPrivate(pictures);
  assert.ok(!JSON.stringify(pictures).includes('Karin'));
  assert.deepEqual([pictures.kind, pictures.format, pictures.n], ['chat_pictures', 'files', { saved: 460, already_there: 0, not_in_backup: 12, failed: 0 }]);
  assert.equal(log.describeEvent(pictures), "Saved 460 photos and videos from chats, without the messages; 12 weren't in the backup");

  const pdf = log.describeCall('pdf:export_notes', { note_ids: [1, 2] }, { ok: true, result: { files: ['/x/y.pdf'] } });
  assert.equal(pdf.kind, 'notes');
  assert.equal(pdf.format, 'pdf');
  assert.deepEqual(pdf.n, { selected: 2 });

  const failed = log.describeCall('export_calls', { format: 'csv' }, { ok: false, error: "No room on /Users/jane's drive" });
  assertNoPrivate(failed);
  assert.equal(failed.ok, false);
  assert.equal(failed.method, 'export_calls');
  assert.equal(log.describeEvent(failed), "Tried to save calls as a spreadsheet (CSV), but it didn't work");

  // An error inside a successful answer is a failure too.
  const inner = log.describeCall('export_notes', {}, { ok: true, result: { error: 'Notes for Jane Appleseed failed' } });
  assert.equal(inner.ok, false);
  assertNoPrivate(inner);
});

test('describeCall: opening a backup keeps the model and iOS, never its name or folder', () => {
  const ev = log.describeCall('open_backup', { udid: 'x', backup_dir: '/Users/jane/Backups' }, {
    ok: true,
    result: { status: 'ok', info: { device_name: "Jane's iPhone", product_type: 'iPhone14,2', product_version: '18.1.1', encrypted: true, size_gb: 63.6, backup_dir: '/Users/jane/Backups', udid: '00008030-001A2B3C4D5E6F70' } },
  }, 900);
  assertNoPrivate(ev);
  assert.deepEqual({ model: ev.model, ios: ev.ios, encrypted: ev.encrypted, gb: ev.gb }, { model: 'iPhone14,2', ios: 18, encrypted: true, gb: 64 });
  assert.equal(log.describeEvent(ev), 'Opened a backup of an iPhone (iOS 18, encrypted, 64 GB)');
  assert.equal(log.describeCall('open_backup', {}, { ok: true, result: { status: 'password_required' } }), null);
});

test('describeCall: a search keeps how many it found, never what it looked for', () => {
  const ev = log.describeCall('search_messages', { query: 'divorce lawyer' }, { ok: true, result: [{ text: 'Meet me at 5' }, {}] }, 300);
  assertNoPrivate(ev);
  assert.deepEqual(ev.n, { results: 2 });
  assert.equal(log.describeEvent(ev), 'Searched Messages and found 2');
});

test('describeCall skips lookups that aren\'t worth a line, and notes other failures by name', () => {
  assert.equal(log.describeCall('get_photo_thumbnail', {}, { ok: true, result: {} }), null);
  assert.equal(log.describeCall('get_photo_thumbnail', {}, { ok: false, error: 'x' }), null);
  assert.equal(log.describeCall('get_messages', { chat_id: 4 }, { ok: true, result: [] }), null);
  const err = log.describeCall('list_photos', {}, { ok: false, error: 'database disk image is malformed at /Users/jane' });
  assertNoPrivate(err);
  assert.equal(log.describeEvent(err), 'Something went wrong in Photos');
});

test('describeCall: recovering deleted messages counts what it found', () => {
  const ev = log.describeCall('recover_messages', {}, {
    ok: true, result: { conversations: [{ name: 'Jane Appleseed' }], messages_by_conversation: { a: [{}, {}], b: [{}] } },
  });
  assertNoPrivate(ev);
  assert.deepEqual(ev.n, { results: 3 });
});

test('activityItems: a sentence each, oldest first, repeats shown once, trouble marked', () => {
  const t = new Date(2026, 10, 29, 10, 2).getTime();
  const items = log.activityItems([
    { t, e: 'app.started', version: '0.23.0' },
    { t: t + 60_000, e: 'screen', screen: 'messages' },
    { t: t + 61_000, e: 'screen', screen: 'messages' },
    { t: t + 120_000, e: 'saved', kind: 'contacts', format: 'vcf', ok: true, n: { saved: 45 } },
    { t: t + 180_000, e: 'error', method: 'list_voicemails' },
    { t: t + 240_000, e: 'app.error', where: 'window-gone' },
  ]);
  assert.deepEqual(items, [
    { t, text: 'Opened OpenExtract 0.23.0' },
    { t: t + 60_000, text: 'Looked at Messages' },
    { t: t + 120_000, text: 'Saved 45 contacts as contact cards' },
    { t: t + 180_000, text: 'Something went wrong in Voicemail', trouble: true },
    { t: t + 240_000, text: "OpenExtract's window stopped working", trouble: true },
  ]);
});

test('sentences read naturally: one and many, nothing found, long waits', () => {
  const d = ev => log.describeEvent(ev);
  assert.equal(d({ e: 'saved', kind: 'notes', ok: true, n: { saved: 1 } }), 'Saved 1 note');
  assert.equal(d({ e: 'saved', kind: 'photos', ok: true, n: { saved: 3, failed: 1 } }), "Saved 3 photos; 1 couldn't be saved");
  assert.equal(d({ e: 'saved', kind: 'timeline', format: 'pdf', ok: true }), 'Saved the Timeline as a PDF');
  assert.equal(d({ e: 'backups.listed', n: { backups: 0 } }), "Looked for backups and didn't find any");
  assert.equal(d({ e: 'iphones.searched', n: { iphones: 0 }, ms: 40_100 }), "Looked for an iPhone to back up, but didn't find one (took 40 seconds)");
  assert.equal(d({ e: 'iphones.searched', n: { iphones: 1 } }), 'Looked for an iPhone to back up and found 1 iPhone');
  assert.equal(d({ e: 'backup.made', ok: true, ms: 25 * 60_000 }), 'Backed up an iPhone (took 25 minutes)');
  assert.equal(d({ e: 'backup.opened', model: 'iPad13,1', ios: 17 }), 'Opened a backup of an iPad (iOS 17)');
  assert.equal(d({ e: 'backup.password', ok: false }), "Typed a backup password that didn't work");
  assert.equal(d({ e: 'error', method: 'mystery_thing' }), 'Something went wrong behind the scenes');
  assert.equal(d({ e: 'app.error', where: 'promise' }), 'OpenExtract hit a snag');
});

test('summarizeActivity adds up, with no times', () => {
  const t = new Date(2026, 10, 29, 10, 2).getTime();
  const summary = log.summarizeActivity([
    { t, e: 'backup.opened', ios: 18 },
    { t, e: 'screen', screen: 'messages' },
    { t, e: 'screen', screen: 'home' },
    { t, e: 'saved', kind: 'conversations', format: 'pdf', ok: true, n: { saved: 3 } },
    { t: t + 86_400_000, e: 'saved', kind: 'conversations', format: 'pdf', ok: true, n: { saved: 2 } },
    { t: t + 86_400_000, e: 'saved', kind: 'photos', format: 'pdf', ok: false },
    { t: t + 86_400_000, e: 'backup.opened', ios: 17 },
  ]);
  assert.deepEqual(summary, {
    days: 2,
    lines: [
      'Opened a backup twice (iOS 17 and 18)',
      'Looked at Messages',
      'Saved conversations as a PDF twice',
      'Saved 5 things in all',
    ],
  });
  assert.deepEqual(log.summarizeActivity([]), { days: 0, lines: [] });
});

test('every part of the app an engine call belongs to has a plain name', () => {
  const areas = load('electron/engineAreas.ts');
  const cases = {
    list_photos: 'Photos', get_photo_thumbnail: 'Photos', list_calls: 'Calls', export_calls: 'Saving',
    'pdf:export_notes': 'Saving', list_whatsapp_chats: 'WhatsApp', get_whatsapp_attachment: 'WhatsApp',
    list_voicemails: 'Voicemail', list_voice_memos: 'Voice Memos', list_contacts: 'Address book',
    list_notes: 'Notes', get_messages: 'Messages', list_conversations: 'Messages', open_backup: 'Opening the backup',
    get_backup_stats: 'Backup details', 'backup.start': 'Back up my iPhone', recover_messages: 'Recover deleted',
    list_browser_history: 'Web history', get_year_counts: 'Year and Timeline', 'app:window': 'OpenExtract itself',
    list_chat_media: 'Chat media', save_chat_media: 'Saving', save_chat_pictures: 'Saving',
  };
  for (const [method, area] of Object.entries(cases)) assert.equal(areas.engineArea(method), area, method);
  // Every method the engine answers has one.
  const engine = fs.readFileSync(path.join(root, 'python/main.py'), 'utf-8');
  const methods = [...engine.matchAll(/"([a-z_.]+)": self\./g)].map(m => m[1]);
  assert.ok(methods.length > 40);
  for (const m of methods) assert.ok(areas.engineArea(m), `${m} has no plain name`);
  assert.deepEqual(areas.engineAreas(['list_photos', 'get_photo', 'list_calls']), ['Photos', 'Calls']);
});

const lib = load('src/lib/activity.ts');

test('the window lays the log out by day, and sends the same as text', () => {
  const now = new Date(2026, 10, 29, 18, 0).getTime();
  const today = new Date(2026, 10, 29, 8, 5).getTime();
  const yesterday = new Date(2026, 10, 28, 21, 30).getTime();
  const before = new Date(2026, 10, 20, 9, 0).getTime();
  assert.equal(lib.dayLabel(today, now), 'Today');
  assert.equal(lib.dayLabel(yesterday, now), 'Yesterday');
  assert.equal(lib.dayLabel(before, now), 'Friday, November 20');
  const items = [
    { t: before, text: 'Opened OpenExtract 0.23.0' },
    { t: yesterday, text: 'Looked at Photos' },
    { t: today, text: 'Saved 3 photos', trouble: false },
  ];
  assert.deepEqual(lib.byDay(items, now).map(d => [d.label, d.items.map(i => i.index)]),
    [['Friday, November 20', [0]], ['Yesterday', [1]], ['Today', [2]]]);
  assert.equal(lib.activityText(items, now), [
    'Friday, November 20', '  9:00 AM  Opened OpenExtract 0.23.0', '',
    'Yesterday', '  9:30 PM  Looked at Photos', '',
    'Today', '  8:05 AM  Saved 3 photos',
  ].join('\n'));
});

test('a thank-you summary as text keeps only the lines left in', () => {
  const summary = { days: 3, lines: ['Opened a backup twice', 'Looked at Messages', 'Saved 5 things in all'] };
  assert.equal(lib.summaryText(summary), 'Over 3 days:\n- Opened a backup twice\n- Looked at Messages\n- Saved 5 things in all');
  assert.equal(lib.summaryText(summary, [true, false, true]), 'Over 3 days:\n- Opened a backup twice\n- Saved 5 things in all');
  assert.equal(lib.summaryText({ days: 1, lines: ['Searched'] }), 'In one day:\n- Searched');
  assert.equal(lib.summaryText(summary, [false, false, false]), '');
});

test('ActivityLog keeps entries across a restart, drops old ones, and checks what it reads back', () => {
  const file = path.join(tmp, 'kept.jsonl');
  const old = Date.now() - 40 * 24 * 3600_000;
  fs.writeFileSync(file, [
    JSON.stringify({ t: old, e: 'screen', screen: 'messages' }),
    JSON.stringify({ t: Date.now(), e: 'screen', screen: 'Jane Appleseed' }),
    '{"t": 1, "e": "saved", "kind": "conv', // cut short
    JSON.stringify({ t: Date.now(), e: 'secret', text: 'Meet me at 5' }),
  ].join('\n'));
  const a = new log.ActivityLog(file, () => true);
  const kept = a.list();
  assert.equal(kept.length, 1);
  assert.deepEqual(Object.keys(kept[0]).sort(), ['e', 't']);
  assertNoPrivate(fs.readFileSync(file, 'utf-8'));

  a.record({ t: Date.now(), e: 'screen', screen: 'photos' });
  const b = new log.ActivityLog(file, () => true);
  assert.equal(b.list().length, 2);
  assert.equal(b.list().at(-1).screen, 'photos');
});

test('ActivityLog writes only checked entries, nothing while off, and clears', () => {
  const file = path.join(tmp, 'switch.jsonl');
  let on = false;
  const a = new log.ActivityLog(file, () => on);
  a.record({ t: Date.now(), e: 'screen', screen: 'photos' });
  assert.equal(a.list().length, 0);
  assert.ok(!fs.existsSync(file));

  on = true;
  a.record({ t: Date.now(), e: 'screen', screen: 'photos', name: 'Jane Appleseed' });
  a.record({ t: Date.now(), e: 'typed', text: 'Meet me at 5' });
  assert.equal(a.list().length, 1);
  assertNoPrivate(fs.readFileSync(file, 'utf-8'));

  a.clear();
  assert.equal(a.list().length, 0);
  assert.ok(!fs.existsSync(file));
});

test('ActivityLog keeps at most MAX_ENTRIES', () => {
  const file = path.join(tmp, 'many.jsonl');
  const a = new log.ActivityLog(file, () => true);
  for (let i = 0; i < log.MAX_ENTRIES + 450; i++) a.record({ t: Date.now(), e: 'screen', screen: 'photos' });
  assert.ok(a.list().length <= log.MAX_ENTRIES + 200);
  const b = new log.ActivityLog(file, () => true);
  assert.ok(b.list().length <= log.MAX_ENTRIES);
});

test('the log\'s screens are the backup\'s tabs and the window\'s own, as the window sends them', () => {
  const sections = fs.readFileSync(path.join(root, 'src/components/explore/sections.ts'), 'utf-8');
  const tabs = sections.match(/export type Tab =([\s\S]*?);/)[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1));
  for (const tab of tabs) assert.ok(log.SCREENS.includes(tab), `${tab} isn't one of the log's screens`);
  const types = fs.readFileSync(path.join(root, 'src/types.d.ts'), 'utf-8');
  const declared = types.match(/export type ActivityScreen =([\s\S]*?);/)[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1));
  assert.deepEqual([...declared].sort(), [...log.SCREENS].sort());
});

test('every save the engine can do has a kind in the log', () => {
  const engine = fs.readFileSync(path.join(root, 'python/main.py'), 'utf-8');
  const exports = [...engine.matchAll(/"(export_[a-z_]+)": self\./g)].map(m => m[1]);
  assert.ok(exports.length > 10);
  for (const method of exports) {
    const ev = log.describeCall(method, {}, { ok: true, result: {} });
    assert.equal(ev?.e, 'saved', `${method} isn't counted as a save`);
  }
});
