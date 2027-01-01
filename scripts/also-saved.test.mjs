// Tests for the words beside a save's number when it's bigger than the main page's (src/lib/alsoSaved.ts):
// 205 photos there and 210 in a save, which has the 5 hidden ones too.
// Run with: node --test scripts/also-saved.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const { alsoWords } = loadTs('src/lib/alsoSaved.ts');

test('the bigger number says what is in it', () => {
  assert.equal(alsoWords('photos', 5, 210), ', with 5 hidden');
  assert.equal(alsoWords('calendar', 11, 43), ', with 11 from subscribed calendars');
  assert.equal(alsoWords('voicemail', 1_204, 3_000), ', with 1,204 deleted');
  assert.equal(alsoWords('voice_memos', 1, 11), ', with 1 from Recently Deleted');
  assert.equal(alsoWords('files', 2, 9), ', with 2 from Recently Deleted');
  assert.equal(alsoWords('notes', 1, 26), ', with 1 from Recently Deleted');
});

test("when it's all of them, it doesn't count them twice; with none, or none to speak of, it says nothing", () => {
  assert.equal(alsoWords('calendar', 43, 43), ', all from subscribed calendars');
  assert.equal(alsoWords('photos', 1, 1), ', hidden');
  for (const [also, count] of [[0, 210], [undefined, 210], [6, 5]]) assert.equal(alsoWords('photos', also, count), '');
  for (const same of ['messages', 'whatsapp', 'contacts', 'calls', 'browser_history', 'podcasts']) assert.equal(alsoWords(same, 3, 9), '', same);
});

test('Save to computer says it, for every kind whose save has more than the main page counts', t => {
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  const ExportPanel = loadTs('src/components/explore/ExportPanel.tsx').default;
  const panel = more => {
    const overview = {
      total_messages: 11995, photos_in_backup: 205, hidden_photos_in_backup: 5, total_contacts: 125, total_calls: 166, total_notes: 25, total_deleted_notes: 1, total_voicemails: 9,
      total_voice_memos: 11, total_deleted_voice_memos: 1, total_voice_memos_with_audio: 11, total_deleted_voice_memos_with_audio: 1,
      total_calendar_events: 32, total_subscribed_events: 11, total_files: 9, total_deleted_files: 1, ...more,
    };
    return renderToStaticMarkup(createElement(ExportPanel, { udid: 'u', overview, notInBackup: null })).replace(/<[^>]+>/g, '|').replace(/&#x27;/g, "'");
  };
  const says = panel();
  for (const words of [
    '|All 11,995 messages, with names and dates|', '|210 photos and videos, with 5 hidden|', '|125 contacts, to import',
    '|166 calls, with who, when and how long|', '|43 events, with 11 from subscribed calendars, to import', '|26 notes, with 1 from Recently Deleted, in one file|',
    // As Save everything counts them: recordings there's audio of
    "|11 voice memos, with 1 from Recently Deleted, as the recordings themselves or a spreadsheet. 1 more isn't in this backup|",
    '|10 files from On My iPhone in the Files app, with 1 from Recently Deleted, in their folders|',
    // The engine counts these once the panel is up, deleted ones too
    '|Every voicemail, as MP3s you can play anywhere|',
  ]) assert.ok(says.includes(words), `${words} not in ${says.replace(/\|+/g, '|')}`);
  // Only the calls that left a voicemail, in a backup that isn't encrypted
  assert.ok(panel({ total_calls: 9, call_history_left_out: true }).includes('|The 9 calls that left a voicemail. Only an encrypted backup has the rest|'));
  // No audio of any recording in the backup: the list of them is what a save has
  assert.ok(panel({ total_voice_memos_with_audio: 0, total_deleted_voice_memos_with_audio: 0 }).includes('|12 voice memos, with 1 from Recently Deleted, as the recordings'));
});
