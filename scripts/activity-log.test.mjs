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
  const src = fs.readFileSync(path.join(root, rel), 'utf-8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const file = path.join(tmp, rel.replace(/[\\/]/g, '_') + '.cjs');
  fs.writeFileSync(file, out);
  return require(file);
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
  assert.equal(log.describeEvent(ev), 'Saved conversations as PDF: 3 chosen, 2 saved, 1 not in the backup (4.2 s)');
});

test('describeCall: photos, PDF handler, a failed save', () => {
  const photos = log.describeCall('export_photos', { output_dir: '/Users/jane' },
    { ok: true, result: { exported: 120, already_there: 4, errors: 0, not_in_backup: 30, missing_from_folder: 2 } });
  assert.equal(photos.format, 'files');
  assert.deepEqual(photos.n, { saved: 120, already_there: 4, failed: 0, not_in_backup: 30, missing_from_folder: 2 });
  assert.equal(log.describeEvent(photos), 'Saved photos: 120 saved, 4 already in the folder, 30 not in the backup, 2 missing from the backup folder');

  const pdf = log.describeCall('pdf:export_notes', { note_ids: [1, 2] }, { ok: true, result: { files: ['/x/y.pdf'] } });
  assert.equal(pdf.kind, 'notes');
  assert.equal(pdf.format, 'pdf');
  assert.deepEqual(pdf.n, { selected: 2 });

  const failed = log.describeCall('export_calls', { format: 'csv' }, { ok: false, error: "No room on /Users/jane's drive" });
  assertNoPrivate(failed);
  assert.equal(failed.ok, false);
  assert.equal(failed.method, 'export_calls');
  assert.equal(log.describeEvent(failed), 'Tried to save calls as CSV, and it failed');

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
  assert.equal(log.describeEvent(ev), 'Opened a backup (iPhone14,2, iOS 18, encrypted, 64 GB)');
  assert.equal(log.describeCall('open_backup', {}, { ok: true, result: { status: 'password_required' } }), null);
});

test('describeCall: a search keeps how many it found, never what it looked for', () => {
  const ev = log.describeCall('search_messages', { query: 'divorce lawyer' }, { ok: true, result: [{ text: 'Meet me at 5' }, {}] }, 300);
  assertNoPrivate(ev);
  assert.deepEqual(ev.n, { results: 2 });
  assert.equal(log.describeEvent(ev), 'Searched Messages: 2 results');
});

test('describeCall skips lookups that aren\'t worth a line, and notes other failures by name', () => {
  assert.equal(log.describeCall('get_photo_thumbnail', {}, { ok: true, result: {} }), null);
  assert.equal(log.describeCall('get_photo_thumbnail', {}, { ok: false, error: 'x' }), null);
  assert.equal(log.describeCall('get_messages', { chat_id: 4 }, { ok: true, result: [] }), null);
  const err = log.describeCall('list_photos', {}, { ok: false, error: 'database disk image is malformed at /Users/jane' });
  assertNoPrivate(err);
  assert.equal(log.describeEvent(err), 'Something failed (list_photos)');
});

test('describeCall: recovering deleted messages counts what it found', () => {
  const ev = log.describeCall('recover_messages', {}, {
    ok: true, result: { conversations: [{ name: 'Jane Appleseed' }], messages_by_conversation: { a: [{}, {}], b: [{}] } },
  });
  assertNoPrivate(ev);
  assert.deepEqual(ev.n, { results: 3 });
});

test('formatActivity: one line each, days above, repeats shown once', () => {
  const day = new Date(2026, 10, 29, 10, 2).getTime();
  const text = log.formatActivity([
    { t: day, e: 'app.started', version: '0.23.0' },
    { t: day + 60_000, e: 'screen', screen: 'messages' },
    { t: day + 61_000, e: 'screen', screen: 'messages' },
    { t: day + 120_000, e: 'saved', kind: 'contacts', format: 'vcf', ok: true },
    { t: day + 86_400_000, e: 'screen', screen: 'photos' },
  ]);
  assert.equal(text, [
    'Sun, Nov 29:',
    '- 10:02 Opened OpenExtract 0.23.0',
    '- 10:03 Went to Messages',
    '- 10:04 Saved contacts as VCF',
    'Mon, Nov 30:',
    '- 10:02 Went to Photos',
  ].join('\n'));
});

test('summarizeActivity adds up, with no times', () => {
  const t = new Date(2026, 10, 29, 10, 2).getTime();
  const text = log.summarizeActivity([
    { t, e: 'backup.opened', ios: 18 },
    { t, e: 'screen', screen: 'messages' },
    { t, e: 'screen', screen: 'home' },
    { t, e: 'saved', kind: 'conversations', format: 'pdf', ok: true, n: { saved: 3 } },
    { t: t + 86_400_000, e: 'saved', kind: 'conversations', format: 'pdf', ok: true, n: { saved: 2 } },
    { t: t + 86_400_000, e: 'saved', kind: 'photos', format: 'pdf', ok: false },
    { t: t + 86_400_000, e: 'backup.opened', ios: 17 },
  ]);
  assert.equal(text, [
    'Over 2 days:',
    '- Opened a backup (iOS 17, 18) ×2',
    '- Looked at Messages',
    '- Saved conversations as PDF ×2',
    '- 5 items saved in all',
  ].join('\n'));
  assert.ok(!/\d\d:\d\d/.test(text));
  assert.equal(log.summarizeActivity([]), '');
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
