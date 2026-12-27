// Tests for a chat's Media view (src/lib/chatMedia.ts): which files it shows of
// each kind, the months they're grouped in, and what it says about them. Items
// are shaped as the engine's list_chat_media gives them (python/chat_media.py).
// Run with: node --test scripts/chat-media.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { enUS } from './test-helpers/time-zones.mjs';

const {
  mediaKindOf, sortByKind, firstKind, groupByMonth, notInBackupLine, notInBackupHowTo, steppable, positionText,
  mediaSaveSummary, mediaSaveProgress, saveShownLabel, mediaKindName, MEDIA_KINDS,
} = loadTs('src/lib/chatMedia.ts');

let next = 1;
function item({ type = 'attachment', mime = 'image/jpeg', name = 'IMG_1.JPG', date = '2026-11-20T12:00:00Z', available, sticker } = {}) {
  const id = next++;
  return {
    message_id: id, date, is_from_me: false, sender: 'Karin', message_type: type,
    attachment: { attachment_id: id, filename: `~/Library/SMS/Attachments/${name}`, mime_type: mime, transfer_name: name, available, is_sticker: sticker },
  };
}

test('photos, videos and GIFs are together; songs are documents; stickers are left out', () => {
  assert.equal(mediaKindOf(item(), 'messages'), 'photos');
  assert.equal(mediaKindOf(item({ mime: 'video/quicktime', name: 'IMG_2.MOV' }), 'messages'), 'photos');
  assert.equal(mediaKindOf(item({ type: 'gif', mime: 'video/mp4', name: 'x.mp4' }), 'whatsapp'), 'photos');
  assert.equal(mediaKindOf(item({ type: 'audio', mime: 'audio/x-caf', name: 'Audio Message.caf' }), 'messages'), 'voice');
  assert.equal(mediaKindOf(item({ type: 'audio', mime: 'audio/ogg', name: 'voice.opus' }), 'whatsapp'), 'voice');
  assert.equal(mediaKindOf(item({ mime: 'audio/mpeg', name: 'song.mp3' }), 'messages'), 'documents');
  assert.equal(mediaKindOf(item({ type: 'document', mime: 'application/pdf', name: 'Report.pdf' }), 'whatsapp'), 'documents');
  assert.equal(mediaKindOf(item({ mime: null, name: '' }), 'messages'), 'documents');  // a file nothing is known about
  assert.equal(mediaKindOf(item({ sticker: true }), 'messages'), null);
  assert.equal(mediaKindOf(item({ type: 'sticker', mime: 'image/webp', name: 's.webp' }), 'whatsapp'), null);
});

test('each kind keeps the engine\'s order, and the view opens on the first kind there is', () => {
  const a = item(), doc = item({ mime: 'application/pdf', name: 'a.pdf' }), b = item(), sticker = item({ sticker: true });
  const by = sortByKind([a, doc, sticker, b], 'messages');
  assert.deepEqual(by.photos, [a, b]);
  assert.deepEqual(by.documents, [doc]);
  assert.deepEqual(by.voice, []);
  assert.equal(firstKind(by), 'photos');
  assert.equal(firstKind(sortByKind([doc], 'messages')), 'documents');
  assert.equal(firstKind(sortByKind([], 'messages')), 'photos');
  assert.deepEqual(MEDIA_KINDS.map(mediaKindName), ['Photos & videos', 'Documents', 'Voice messages']);
});

test('months newest first, in the order given within each; undated files last', () => {
  // Mid-month noon UTC: the same month in every time zone
  const nov1 = item({ date: '2026-11-20T12:00:00Z' }), nov2 = item({ date: '2026-11-03T12:00:00Z' });
  const mar = item({ date: '2025-03-15T12:00:00Z' }), none = item({ date: null });
  const groups = groupByMonth([nov1, none, nov2, mar]);
  assert.deepEqual(groups.map(g => g.key), ['2026-11', '2025-03', 'undated']);
  assert.deepEqual(groups[0].items, [nov1, nov2]);
  assert.equal(groups[2].label, 'No date');
  assert.deepEqual(groupByMonth([]), []);
});

test('month names', { skip: !enUS && 'needs an en-US locale' }, () => {
  assert.deepEqual(groupByMonth([item({ date: '2026-11-20T12:00:00Z' })], 'en-US').map(g => g.label), ['November 2026']);
});

test('the line about files the backup hasn\'t got', () => {
  const here = item(), gone = item({ available: false }), gone2 = item({ available: false });
  assert.equal(notInBackupLine([here, item()]), null);
  assert.equal(notInBackupLine([here, gone]), "1 of these isn't in this backup.");
  assert.equal(notInBackupLine([here, gone, gone2]), "2 of these aren't in this backup.");
  assert.equal(notInBackupLine([gone]), "This file isn't in this backup.");
  assert.equal(notInBackupLine([gone, gone2]), 'None of these 2 files are in this backup.');
});

test('how to get a file that isn\'t in the backup: download it on the iPhone, then back up again', () => {
  const text = ({ why, steps, also = '' }) => [why, ...steps, also].join('\n');
  for (const source of ['whatsapp', 'messages']) {
    const { why, steps } = notInBackupHowTo(source);
    assert.match(why, /^A backup has only the files that were on the iPhone\./);
    assert.match(steps[0], /open the (?:chat|conversation) and tap .* to download it\.$/);
    assert.match(steps.at(-1), /^Back up the iPhone again/);
  }
  const whatsapp = text(notInBackupHowTo('whatsapp')), messages = text(notInBackupHowTo('messages'));
  // WhatsApp's own reason, and that it can't always download an old one, nor one deleted to free up
  // space; Messages' is iCloud.
  assert.match(whatsapp, /In WhatsApp on the iPhone/);
  assert.match(whatsapp, /hasn't downloaded/);
  assert.match(whatsapp, /can't download it any more, because it's old or was deleted to free up space, ask whoever sent it/);
  assert.doesNotMatch(whatsapp, /iCloud/);
  assert.match(messages, /Messages in iCloud/);
  // All at once, where the iPhone has the setting: thousands can be missing, too many to tap.
  assert.match(messages, /If there's a Download Attachments setting, choose Download All/);
});

test('the viewer steps through the photos and videos the backup has', () => {
  const a = item(), gone = item({ available: false }), doc = item({ mime: 'application/pdf', name: 'a.pdf' });
  const video = item({ mime: 'video/mp4', name: 'v.mp4' });
  assert.deepEqual(steppable([a, gone, doc, video], 'messages'), [a, video]);
  assert.equal(positionText(0, 1), '');
  assert.equal(positionText(2, 3), '3 of 3');
});

test('save wording', () => {
  assert.equal(mediaSaveSummary({ exported: 3, already_there: 0, not_in_backup: 0, errors: 0, folder: '/x' }), '3 saved');
  assert.equal(mediaSaveSummary({ exported: 3, already_there: 1, not_in_backup: 2, errors: 1, folder: '/x' }),
    "2 saved · 1 was already in that folder · 2 not in this backup · 1 couldn't be copied");
  assert.equal(mediaSaveProgress(0, 1), 'Saving 1 of 1 file…');
  assert.equal(mediaSaveProgress(4, 12), 'Saving 5 of 12 files…');
  assert.equal(mediaSaveProgress(12, 12), 'Saving 12 of 12 files…');
  assert.equal(saveShownLabel('photos', 0), 'Save');
  assert.equal(saveShownLabel('photos', 1), 'Save 1 photo or video');
  assert.equal(saveShownLabel('photos', 120), 'Save 120 photos & videos');
  assert.equal(saveShownLabel('documents', 1), 'Save 1 document');
  assert.equal(saveShownLabel('voice', 9), 'Save 9 voice messages');
});
