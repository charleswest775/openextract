// Tests for the plain logic inside the React hooks (src/hooks/*.ts), without a
// React test framework:
//  - the record normalizers in useTimeline.ts (engine rows → Timeline entries),
//    including private ones, exposed by load-ts;
//  - useTimeline's filtering, which is pure within one render: a stand-in for
//    React runs the hook once with useMemo/useCallback called straight through;
//  - useBackupIndex reading WhatsApp, against a fake engine: a stand-in for
//    React that keeps state between renders runs the load and reads the state;
//  - latestYear (useYearCounts.ts) and releaseNotesUrl (useUpdates.ts).
//  - useBackupIndex's other loads (calls) against a fake engine, the same way.
// Other hook state over time (growing the list as you scroll, retries) is left to the end-to-end UI tests.
// Run with: node --test scripts/hooks.test.mjs (also re-runs itself in other time zones)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { rerunInTimeZones } from './test-helpers/time-zones.mjs';

// One render's worth of React: state starts at its initial value, memos and
// callbacks run straight through, effects are collected to run by hand.
const effects = [];
const oneRender = {
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useMemo: fn => fn(),
  useCallback: fn => fn,
  useRef: current => ({ current }),
  useEffect: fn => { effects.push(fn); },
};

const timeline = loadTs('src/hooks/useTimeline.ts', {
  stubs: { react: oneRender },
  expose: ['appDisplayName', 'normalizePhoto', 'normalizeNote', 'normalizeBrowserVisit', 'dedupe'],
});
const { normalizeMessage, normalizeWhatsApp, normalizeCall, normalizeVoicemail, normalizePhoto, normalizeNote,
  normalizeBrowserVisit, dedupe, appDisplayName, useTimeline } = timeline;
const { latestYear } = loadTs('src/hooks/useYearCounts.ts', { stubs: { react: oneRender }, expose: ['latestYear'] });
const { releaseNotesUrl } = loadTs('src/hooks/useUpdates.ts', { stubs: { react: oneRender } });
const { buildContactOptions, buildIdentifierGroupMap } = loadTs('src/lib/people.ts');
const { gatherPeople } = loadTs('src/components/people/gather.ts');

const local = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);
const engine = date => date.toISOString().replace('Z', '+00:00');
const dayKey = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// ── Records as the engine sends them ─────────────────────────────────────────
const MOM_CHAT = {
  chat_id: 12, chat_identifier: '+15035550123', display_name: 'Mom', service: 'iMessage',
  message_count: 1532, last_message_date: '2024-03-10T09:59:59+00:00', last_message_preview: 'ok', is_group: false,
};
const msg = (id, date, text, over = {}) => ({
  message_id: id, text, message_type: 'text', date: engine(date), is_from_me: false,
  sender: '+15035550123', sender_handle: '+15035550123', has_attachments: false, is_reaction: false, ...over,
});
const UUID = '5B9C7F2E-1D3A-4E8B-9F60-2A7C1E4D8B93';

test('normalizeMessage: a message in its conversation', () => {
  const e = normalizeMessage(msg(9001, local(2024, 3, 10, 8, 15), 'Running late 🚗', { is_from_me: true }), MOM_CHAT);
  assert.equal(e.id, 'message:9001');
  assert.equal(e.type, 'message');
  assert.equal(e.contactName, 'Mom');
  assert.equal(e.contactIdentifier, '+15035550123');
  assert.deepEqual(e.message, {
    text: 'Running late 🚗', isFromMe: true, sender: '+15035550123', messageType: 'text', eventText: null,
    conversationName: 'Mom', service: 'iMessage', chatId: 12, isGroup: false,
  });
  // A group change or unsent message keeps the engine's words for it
  const event = normalizeMessage(msg(9002, local(2024, 3, 10, 8, 16), null, {
    message_type: 'group_member_added', event_text: 'Karin added Theo to the conversation',
  }), MOM_CHAT);
  assert.equal(event.message.messageType, 'group_member_added');
  assert.equal(event.message.eventText, 'Karin added Theo to the conversation');
  // An unnamed conversation goes by its handle
  const unnamed = normalizeMessage(msg(1, local(2024, 1, 1), null), { ...MOM_CHAT, display_name: '' });
  assert.equal(unnamed.contactName, '+15035550123');
  assert.equal(unnamed.message.conversationName, '+15035550123');
});

test('normalizeMessage keeps the files a message came with, so People and the Timeline can show them', () => {
  const photo = { attachment_id: 41, filename: '~/Library/SMS/Attachments/ab/11/A/IMG_0001.HEIC', mime_type: 'image/heic', transfer_name: 'IMG_0001.HEIC', total_bytes: 2_048_000, available: true, uti: 'public.heic', is_sticker: false };
  const video = { attachment_id: 42, filename: '~/Library/SMS/Attachments/ab/12/B/IMG_0002.MOV', mime_type: 'video/quicktime', transfer_name: 'IMG_0002.MOV', total_bytes: 9_000_000, available: true, uti: 'com.apple.quicktime-movie', is_sticker: false };
  const e = normalizeMessage(msg(9003, local(2024, 3, 10, 8, 17), null, { message_type: 'attachment', has_attachments: true, attachments: [photo, video] }), MOM_CHAT);
  assert.deepEqual(e.message.attachments, [photo, video]);
  // A message with no files has no attachments key at all (nothing extra held for 200,000 texts)
  const plain = normalizeMessage(msg(9004, local(2024, 3, 10, 8, 18), 'hi'), MOM_CHAT);
  assert.equal('attachments' in plain.message, false);
  const flaggedButEmpty = normalizeMessage(msg(9005, local(2024, 3, 10, 8, 19), 'hi', { has_attachments: true, attachments: [] }), MOM_CHAT);
  assert.equal('attachments' in flaggedButEmpty.message, false);
});

// ── WhatsApp, as the engine sends it (fictional people, 555 numbers) ────────────
const WA_RILEY = {
  chat_id: 12, chat_identifier: '15035550142@s.whatsapp.net', display_name: 'Riley Okafor', service: 'WhatsApp',
  message_count: 3, last_message_date: '2024-03-10T09:59:59+00:00', last_message_preview: 'ok', is_group: false,
  chat_jid: '15035550142@s.whatsapp.net', handle: '+15035550142', chat_type: 'individual', archived: false,
};
const WA_FAMILY = {
  ...WA_RILEY, chat_id: 30, chat_identifier: '120363000000000001@g.us', chat_jid: '120363000000000001@g.us',
  display_name: 'Family', handle: '', chat_type: 'group', is_group: true,
};
const waMsg = (id, date, text, over = {}) => ({
  message_id: id, text, message_type: 'text', event_text: null, link_preview: null,
  date: date === null ? null : engine(date), is_from_me: false, sender: 'Riley Okafor', sender_handle: '+15035550142',
  has_attachments: false, attachments: [], is_reaction: false, sort: id * 10, sender_jid: '15035550142@s.whatsapp.net',
  quoted: null, reactions: [], call: null, location: null, received_date: null, event_code: null, starred: false, vcard: null,
  ...over,
});

test('normalizeWhatsApp: a message in a one-to-one chat is with that number', () => {
  const e = normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 8, 15), 'Running late 🚗'), WA_RILEY);
  assert.equal(e.id, 'whatsapp:1');
  assert.equal(e.type, 'whatsapp');
  assert.equal(e.contactName, 'Riley Okafor');
  // The number, so the chat joins Riley's texts and calls; never the chat's WhatsApp address
  assert.equal(e.contactIdentifier, '+15035550142');
  assert.deepEqual(e.whatsapp, {
    text: 'Running late 🚗', isFromMe: false, sender: 'Riley Okafor', messageType: 'text', eventText: null,
    attachmentLabel: null, conversationName: 'Riley Okafor', chatId: 12, chatType: 'individual', isGroup: false,
    sort: 10, call: null,
  });
  // No message field: nothing that reads sms.db ids would pick it up
  assert.equal(e.message, undefined);
});

test('normalizeWhatsApp: a starred message says so, for the search', () => {
  assert.equal(normalizeWhatsApp(waMsg(1, local(2024, 3, 10), 'Key', { starred: true }), WA_RILEY).whatsapp.starred, true);
  assert.ok(!('starred' in normalizeWhatsApp(waMsg(1, local(2024, 3, 10), 'Key'), WA_RILEY).whatsapp));
});

test("normalizeWhatsApp: who a chat is with, by kind of chat", () => {
  const at = local(2024, 3, 10, 12);
  // A group, broadcast list or channel is the chat itself, like a group text
  const group = normalizeWhatsApp(waMsg(2, at, 'hi all', { sender: 'Ana' }), WA_FAMILY);
  assert.equal(group.contactIdentifier, '120363000000000001@g.us');
  assert.equal(group.contactName, 'Family');
  assert.deepEqual([group.whatsapp.isGroup, group.whatsapp.chatType, group.whatsapp.sender], [true, 'group', 'Ana']);
  const list = normalizeWhatsApp(waMsg(3, at, 'Party Saturday'),
    { ...WA_FAMILY, chat_identifier: '1700000000@broadcast', chat_jid: '1700000000@broadcast', chat_type: 'broadcast', is_group: false, display_name: 'Party list' });
  assert.equal(list.contactIdentifier, '1700000000@broadcast');
  assert.deepEqual([list.whatsapp.isGroup, list.whatsapp.chatType], [false, 'broadcast']);
  const channel = normalizeWhatsApp(waMsg(4, at, 'News'),
    { ...WA_FAMILY, chat_identifier: '120363000000000002@newsletter', chat_jid: '120363000000000002@newsletter', chat_type: 'channel', is_group: false, display_name: 'Garden club' });
  assert.equal(channel.contactIdentifier, '120363000000000002@newsletter');
  // A one-to-one chat WhatsApp couldn't tie to a number is with no one: it isn't anyone's in People
  const lid = normalizeWhatsApp(waMsg(5, at, 'hello'),
    { ...WA_RILEY, chat_identifier: '99000000000001@lid', chat_jid: '99000000000001@lid', handle: '', display_name: 'Unknown contact' });
  assert.equal(lid.contactIdentifier, null);
  assert.equal(lid.contactName, 'Unknown contact');
  // An engine without handles yet: still no WhatsApp address as a person
  const { handle, ...older } = WA_RILEY;
  assert.equal(normalizeWhatsApp(waMsg(6, at, 'x'), older).contactIdentifier, null);
  // A chat without a name goes by its number, never its address
  assert.equal(normalizeWhatsApp(waMsg(7, at, 'x'), { ...WA_RILEY, display_name: '' }).contactName, '+15035550142');
  assert.equal(normalizeWhatsApp(waMsg(8, at, 'x'), { ...WA_RILEY, display_name: '', handle: '' }).contactName, 'WhatsApp chat');
});

test('normalizeWhatsApp: messages with no usable date are left off the Timeline', () => {
  assert.equal(normalizeWhatsApp(waMsg(1, null, 'lost in time'), WA_RILEY), null);
  assert.equal(normalizeWhatsApp({ ...waMsg(1, null, 'x'), date: '' }, WA_RILEY), null);
  assert.ok(normalizeWhatsApp(waMsg(1, local(2024, 1, 1), 'x'), WA_RILEY));
});

test('normalizeWhatsApp keeps what a message without words was', () => {
  const at = local(2024, 3, 10, 12);
  const photo = normalizeWhatsApp(waMsg(1, at, '', {
    message_type: 'image', has_attachments: true,
    attachments: [{ attachment_id: 4, filename: '', mime_type: 'image/jpeg', transfer_name: 'Photo', total_bytes: null, thumbnail_path: null, width: null, height: null, duration: null, available: false }],
  }), WA_RILEY);
  assert.deepEqual([photo.whatsapp.text, photo.whatsapp.messageType, photo.whatsapp.attachmentLabel], [null, 'image', 'Photo']);
  // Its media rides along, for the tiles on its card (a photo not in the backup says so instead of loading)
  assert.equal(photo.whatsapp.attachments.length, 1);
  assert.equal(photo.whatsapp.attachments[0].available, false);
  const call = normalizeWhatsApp(waMsg(2, at, '', {
    message_type: 'call', event_text: 'Missed voice call',
    call: { is_video: false, duration: null, outcome: 'missed', direction: 'incoming' },
  }), WA_RILEY);
  assert.equal(call.whatsapp.eventText, 'Missed voice call');
  assert.deepEqual(call.whatsapp.call, { outcome: 'missed', direction: 'incoming', isVideo: false, duration: null });
  // A notice belongs to no one in the chat
  const notice = normalizeWhatsApp(waMsg(3, at, '', { message_type: 'system', sender: '', event_text: 'Riley joined' }), WA_FAMILY);
  assert.deepEqual([notice.whatsapp.sender, notice.whatsapp.eventText, notice.whatsapp.isFromMe], ['', 'Riley joined', false]);
  // A message with no sort keeps null rather than a made-up order
  assert.equal(normalizeWhatsApp(waMsg(4, at, 'x', { sort: null }), WA_RILEY).whatsapp.sort, null);
});

test('a WhatsApp message and an sms.db message with the same number both stay', () => {
  const sms = normalizeMessage(msg(1, local(2024, 1, 1), 'from Messages'), MOM_CHAT);
  const wa = normalizeWhatsApp(waMsg(1, local(2024, 1, 1), 'from WhatsApp'), WA_RILEY);
  assert.deepEqual(dedupe([sms, wa]).map(e => e.id), ['message:1', 'whatsapp:1']);
});

test('normalizeCall: names, numbers, and app calls with UUID addresses', () => {
  const base = { call_id: 77, date: '2024-03-10T18:02:11+00:00', duration: 125.4, direction: 'outgoing', status: 'answered', app: 'com.apple.Telephony' };
  const named = normalizeCall({ ...base, address: '+14065550109', contact_name: 'Mom' });
  assert.deepEqual([named.id, named.contactName, named.contactIdentifier], ['call:77', 'Mom', '+14065550109']);
  assert.deepEqual(named.call, { direction: 'outgoing', status: 'answered', duration: 125.4, app: 'com.apple.Telephony' });

  assert.equal(normalizeCall({ ...base, address: '+14065550109', contact_name: '' }).contactName, '+14065550109');
  // WhatsApp/Messenger calls: the address is a UUID, the app names the caller
  const fb = normalizeCall({ ...base, address: UUID, contact_name: UUID, app: 'T84QZS65DQ.com.facebook.Facebook' });
  assert.deepEqual([fb.contactName, fb.contactIdentifier], ['Facebook', null]);
  assert.equal(normalizeCall({ ...base, address: UUID.toLowerCase(), contact_name: '', app: 'net.whatsapp.WhatsApp' }).contactName, 'WhatsApp');
  assert.equal(normalizeCall({ ...base, address: UUID, contact_name: 'Ana', app: 'net.whatsapp.WhatsApp' }).contactName, 'Ana');
  assert.deepEqual([normalizeCall({ ...base, address: UUID, contact_name: '', app: '' }).contactName], [null]);
  // A missing address doesn't throw
  assert.equal(normalizeCall({ ...base, address: null, contact_name: null, app: '' }).contactName, null);
});

test('appDisplayName strips the team id and keeps the last part of the bundle id', () => {
  assert.equal(appDisplayName('T84QZS65DQ.com.facebook.Facebook'), 'Facebook');
  assert.equal(appDisplayName('net.whatsapp.WhatsApp'), 'WhatsApp');
  assert.equal(appDisplayName('com.apple.Telephony'), 'Telephony');
  assert.equal(appDisplayName('Signal'), 'Signal');
  assert.equal(appDisplayName('com.example.'), 'com.example.');
});

test('normalizeVoicemail: the number stands in for a missing name', () => {
  const vm = { id: 5, phone_number: '+14065550109', contact_name: '', date_received: '2024-03-10T09:59:59+00:00', duration: 45, is_read: false };
  const e = normalizeVoicemail(vm);
  assert.deepEqual([e.id, e.contactName, e.contactIdentifier, e.timestamp], ['voicemail:5', '+14065550109', '+14065550109', vm.date_received]);
  assert.deepEqual(e.voicemail, { voicemailId: 5, duration: 45, transcript: '', phoneNumber: '+14065550109' });
  assert.equal(normalizeVoicemail({ ...vm, contact_name: 'Dr. Alvarez', transcript: 'Your appointment…' }).contactName, 'Dr. Alvarez');
  // A per-line store's copy keeps its id as the engine gave it, to play it by
  assert.equal(normalizeVoicemail({ ...vm, id: 'A-0B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D.418' }).voicemail.voicemailId,
    'A-0B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D.418');
});

test('normalizePhoto: photos without a date are left off the Timeline', () => {
  const p = { uuid: 'A1B2', filename: 'IMG_0001.HEIC', file_hash: 'f00d', kind: 'live_photo', width: 4032, height: 3024, duration: 0 };
  assert.equal(normalizePhoto({ ...p, date_created: null }), null);
  assert.equal(normalizePhoto({ ...p, date_created: '' }), null);
  const e = normalizePhoto({ ...p, date_created: '2024-03-10T09:59:59+00:00' });
  assert.deepEqual([e.id, e.timestamp, e.contactName], ['photo:A1B2', '2024-03-10T09:59:59+00:00', null]);
  assert.deepEqual(e.photo, { filename: 'IMG_0001.HEIC', fileHash: 'f00d', kind: 'live_photo', width: 4032, height: 3024, duration: 0 });
});

test('normalizeNote: dated by creation, titled, with a 120-character preview', () => {
  const body = 'x'.repeat(300);
  const e = normalizeNote({ note_id: 'p123', title: '', body, created: '', modified: '2024-03-10T09:59:59+00:00' });
  assert.equal(e.id, 'note:p123');
  assert.equal(e.timestamp, '2024-03-10T09:59:59+00:00');
  assert.equal(e.note.title, 'Untitled');
  assert.equal(e.note.bodyPreview.length, 120);
  assert.equal(e.note.body, body);
  const empty = normalizeNote({ note_id: 3, title: 'Groceries', body: null, created: '2024-01-01T00:00:00+00:00', modified: '' });
  assert.deepEqual([empty.timestamp, empty.note.bodyPreview, empty.note.body], ['2024-01-01T00:00:00+00:00', '', '']);
});

// Half an emoji shows as a broken character (U+FFFD once written to a file)
test("a note's preview doesn't cut an emoji in half", () => {
  const body = `${'a'.repeat(119)}🎂 birthday`;
  const preview = normalizeNote({ note_id: 1, title: 't', body, created: '', modified: '' }).note.bodyPreview;
  assert.ok(!/[\uD800-\uDBFF]$/.test(preview), 'preview ends with a lone high surrogate');
});

test('normalizeBrowserVisit: undated visits, and titles falling back to the domain or URL', () => {
  const v = { visit_id: 's_42', url: 'https://www.nhl.com/scores', title: '', domain: 'www.nhl.com', visit_date: null, browser: 'safari', visit_count: null };
  const e = normalizeBrowserVisit(v);
  assert.deepEqual([e.id, e.timestamp], ['browser:s_42', '']);
  assert.deepEqual(e.browser, { url: v.url, title: 'www.nhl.com', domain: 'www.nhl.com', browserName: 'safari' });
  assert.equal(normalizeBrowserVisit({ ...v, domain: '' }).browser.title, 'https://www.nhl.com/scores');
  assert.equal(normalizeBrowserVisit({ ...v, title: 'Scores' }).browser.title, 'Scores');
});

test('dedupe keeps the first copy of a message that is in two chats', () => {
  const a = normalizeMessage(msg(1, local(2024, 1, 1), 'hi'), MOM_CHAT);
  const b = normalizeMessage(msg(1, local(2024, 1, 1), 'hi'), { ...MOM_CHAT, chat_id: 13, display_name: 'Mom (SMS)' });
  const c = normalizeMessage(msg(2, local(2024, 1, 1), 'there'), MOM_CHAT);
  const out = dedupe([a, b, c]);
  assert.deepEqual(out.map(e => e.id), ['message:1', 'message:2']);
  assert.equal(out[0].message.conversationName, 'Mom');
  assert.deepEqual(dedupe([]), []);
});

// ── useTimeline's filters ────────────────────────────────────────────────────
function indexOf(entries, contacts = []) {
  const days = [];
  const sorted = [...entries].sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''));
  return {
    days,
    index: {
      entries: sorted,
      contacts: buildContactOptions(sorted),
      addressBook: [],
      identifierGroupMap: buildIdentifierGroupMap(contacts),
      counts: {}, loading: false, loadingTypes: new Set(), errors: {}, messageCap: null, whatsappCap: null,
      loadAllMessages: async () => {}, loadDay: day => days.push(day), refresh: () => {},
    },
  };
}
const ALL_TYPES = new Set(['message', 'whatsapp', 'call', 'photo', 'voicemail', 'note', 'browser']);
const filtered = (index, filters) => useTimeline(index, { types: ALL_TYPES, ...filters }).filteredEntries.map(e => e.id);

const DAYS = [[2024, 3, 10], [2024, 3, 31], [2024, 4, 7], [2024, 10, 6], [2024, 11, 3], [2024, 2, 29], [2024, 12, 31]];

test('a day filter keeps local midnight to local midnight, including DST days', () => {
  for (const [y, m, d] of DAYS) {
    const at = (id, date) => normalizeMessage(msg(id, date, id), MOM_CHAT);
    const { index } = indexOf([
      at('before', local(y, m, d - 1, 23, 59, 59, 999)),
      at('start', local(y, m, d, 0, 0, 0)),
      at('night', local(y, m, d, 23, 30)),
      at('end', local(y, m, d, 23, 59, 59, 999)),
      at('after', local(y, m, d + 1, 0, 0, 0)),
    ]);
    const key = dayKey(y, m, d);
    assert.deepEqual(filtered(index, { dateFrom: key, dateTo: key }), ['message:end', 'message:night', 'message:start'], key);
    // Open-ended ranges
    assert.deepEqual(filtered(index, { dateFrom: key }), ['message:after', 'message:end', 'message:night', 'message:start'], key);
    assert.deepEqual(filtered(index, { dateTo: key }), ['message:end', 'message:night', 'message:start', 'message:before'], key);
  }
});

test('undated entries drop out of a date range, and show without one', () => {
  const undated = normalizeBrowserVisit({ visit_id: 's_1', url: 'https://a.test', title: 'A', domain: 'a.test', visit_date: null, browser: 'safari', visit_count: null });
  const dated = normalizeMessage(msg(1, local(2024, 3, 10, 12), 'hi'), MOM_CHAT);
  const { index } = indexOf([undated, dated]);
  assert.deepEqual(filtered(index, {}), ['message:1', 'browser:s_1']);
  assert.deepEqual(filtered(index, { dateFrom: '2024-03-01', dateTo: '2024-03-31' }), ['message:1']);
});

test('the type filter and the search box narrow the list', () => {
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 10, 12), 'Allergic to "peanuts"'), MOM_CHAT),
    normalizeMessage(msg(2, local(2024, 3, 10, 13), 'Café at noon?'), MOM_CHAT),
    normalizeCall({ call_id: 3, address: '+15035550123', contact_name: 'Mom', date: engine(local(2024, 3, 10, 14)), duration: 60, direction: 'incoming', status: 'answered', app: '' }),
  ];
  const { index } = indexOf(entries);
  assert.deepEqual(filtered(index, { types: new Set(['call']) }), ['call:3']);
  assert.deepEqual(filtered(index, { searchQuery: 'peanuts' }), ['message:1']);
  assert.deepEqual(filtered(index, { searchQuery: 'cafe' }), ['message:2']);
  assert.deepEqual(filtered(index, { searchQuery: '"at noon"' }), ['message:2']);
  assert.deepEqual(filtered(index, { searchQuery: 'nothing like this' }), []);
  // What the rest of the filters leave, whichever kinds are ticked: whose photos and videos People saves
  const everyKind = filters => useTimeline(index, { types: new Set(['photo']), ...filters }).everyKind.map(e => e.id);
  assert.deepEqual(everyKind({ searchQuery: 'cafe' }), ['message:2']);
  assert.deepEqual(everyKind({ contactIdentifier: '+15035550123' }), ['call:3', 'message:2', 'message:1']);
  assert.deepEqual(everyKind({}), ['call:3', 'message:2', 'message:1']);
});

test("picking a person shows their records, and never camera-roll photos from while you were in touch", () => {
  const DAD_CHAT = { ...MOM_CHAT, chat_id: 13, chat_identifier: '+15035550188', display_name: 'Dad' };
  const photo = (uuid, date) => normalizePhoto({ uuid, filename: `${uuid}.HEIC`, file_hash: uuid, kind: 'photo', width: 1, height: 1, duration: 0, date_created: engine(date) });
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 1, 9), 'first'), MOM_CHAT),
    normalizeCall({ call_id: 2, address: '5035550123', contact_name: '', date: engine(local(2024, 3, 5, 9)), duration: 60, direction: 'incoming', status: 'answered', app: '' }),
    normalizeVoicemail({ id: 3, phone_number: '+1 (503) 555-0123', contact_name: '', date_received: engine(local(2024, 3, 9, 9)), duration: 20, is_read: true }),
    normalizeMessage(msg(4, local(2024, 3, 2, 9), 'from Dad'), DAD_CHAT),
    photo('inside', local(2024, 3, 4, 12)),
    photo('before', local(2024, 2, 20, 12)),
    photo('after', local(2024, 3, 20, 12)),
    // Her email address, linked to her number only through the address book
    normalizeMessage(msg(5, local(2024, 3, 6, 9), 'from iCloud'), { ...MOM_CHAT, chat_id: 14, chat_identifier: 'mom@icloud.com', display_name: 'mom@icloud.com' }),
  ];
  const card = [{ phones: ['+1 503 555 0123'], emails: ['mom@icloud.com'] }];
  const { index } = indexOf(entries, card);
  assert.deepEqual(filtered(index, { contactIdentifier: '+15035550123' }),
    ['voicemail:3', 'message:5', 'call:2', 'message:1']);
  // Without the address book her email isn't hers
  const { index: noCard } = indexOf(entries);
  assert.deepEqual(filtered(noCard, { contactIdentifier: '+15035550123' }),
    ['voicemail:3', 'call:2', 'message:1']);
});

test('WhatsApp messages are in the Timeline by default, filtered and searched like the rest', () => {
  const { DEFAULT_FILTERS } = loadTs('src/types/timeline.ts');
  assert.ok(DEFAULT_FILTERS.types.has('whatsapp'));
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 10, 12), 'See you at the market'), MOM_CHAT),
    normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 13), 'Bring the blue tent'), WA_RILEY),
    normalizeWhatsApp(waMsg(2, local(2024, 3, 10, 14), 'Ana is driving', { sender: 'Ana' }), WA_FAMILY),
  ];
  const { index } = indexOf(entries);
  assert.deepEqual(useTimeline(index).filteredEntries.map(e => e.id), ['whatsapp:2', 'whatsapp:1', 'message:1']);
  assert.deepEqual(filtered(index, { types: new Set(['whatsapp']) }), ['whatsapp:2', 'whatsapp:1']);
  assert.deepEqual(filtered(index, { types: new Set(['message']) }), ['message:1']);
  assert.deepEqual(filtered(index, { searchQuery: 'tent' }), ['whatsapp:1']);
  // Picking Riley by the number on their texts finds their WhatsApp chat too
  assert.deepEqual(filtered(index, { contactIdentifier: '(503) 555-0142' }), ['whatsapp:1']);
});

test("picking someone never brings in another WhatsApp chat just because WhatsApp gave it the same name", () => {
  // Two strangers who both call themselves Alex on WhatsApp
  const usAlex = { ...WA_RILEY, chat_id: 3, chat_identifier: '15035550101@s.whatsapp.net', chat_jid: '15035550101@s.whatsapp.net', display_name: 'Alex', handle: '+15035550101' };
  const ukAlex = { ...usAlex, chat_id: 4, chat_identifier: '447700900123@s.whatsapp.net', chat_jid: '447700900123@s.whatsapp.net', handle: '+447700900123' };
  const entries = [
    normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 12), 'from the US'), usAlex),
    normalizeWhatsApp(waMsg(2, local(2024, 3, 10, 13), 'from the UK'), ukAlex),
  ];
  const { index } = indexOf(entries);
  assert.deepEqual(filtered(index, { contactIdentifier: '+447700900123' }), ['whatsapp:2']);
  assert.deepEqual(filtered(index, { contactIdentifier: '+15035550101' }), ['whatsapp:1']);
  // Nor someone from Messages with that name, whichever one is picked
  const smsAlex = normalizeMessage(msg(3, local(2024, 3, 10, 14), 'from Messages'), { ...MOM_CHAT, chat_id: 9, chat_identifier: '+15035550177', display_name: 'Alex' });
  const { index: mixed } = indexOf([entries[1], smsAlex]);
  assert.deepEqual(filtered(mixed, { contactIdentifier: '+447700900123' }), ['whatsapp:2']);
  assert.deepEqual(filtered(mixed, { contactIdentifier: '+15035550177' }), ['message:3']);
});

test("a WhatsApp chat with no number isn't anyone's, even with their name on it", () => {
  const RILEY_SMS = { ...MOM_CHAT, chat_id: 7, chat_identifier: '+15035550142', display_name: 'Riley' };
  // A one-to-one chat WhatsApp couldn't tie to a number, under the name WhatsApp has for it
  const unmapped = { ...WA_RILEY, chat_id: 40, chat_identifier: '86123456789012@lid', chat_jid: '86123456789012@lid', display_name: 'Riley', handle: '' };
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 10, 12), 'hi'), RILEY_SMS),
    normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 13), 'hello'), unmapped),
  ];
  assert.equal(entries[1].contactIdentifier, null);
  const { index } = indexOf(entries);
  assert.deepEqual(filtered(index, { contactIdentifier: '+15035550142' }), ['message:1']);
  // People agrees: Riley has one message and no WhatsApp
  const [riley] = gatherPeople(index.entries);
  assert.deepEqual([riley.total, riley.counts.whatsapp], [1, 0]);
});

test("someone's stream has the WhatsApp chats People counts for them, through their card", () => {
  // Mom texts from her email; her calls come from her number, which shares a card
  // with the number she uses WhatsApp on. People puts all three together.
  const momEmail = { ...MOM_CHAT, chat_id: 14, chat_identifier: 'mom@icloud.com', display_name: 'Mom' };
  const momWhatsApp = { ...WA_RILEY, chat_id: 21, chat_identifier: '447700900999@s.whatsapp.net', chat_jid: '447700900999@s.whatsapp.net', display_name: 'Mum', handle: '+447700900999' };
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 10, 12), 'from iCloud'), momEmail),
    normalizeCall({ call_id: 2, address: '+15035550123', contact_name: 'Mom', date: engine(local(2024, 3, 9, 9)), duration: 60, direction: 'incoming', status: 'answered', app: '' }),
    normalizeWhatsApp(waMsg(3, local(2024, 3, 8, 9), 'from WhatsApp'), momWhatsApp),
  ];
  const card = { id: 1, display_name: 'Mom', phones: ['+1 503 555 0123', '+44 7700 900999'], emails: [] };
  const { index } = indexOf(entries, [card]);
  const people = gatherPeople(index.entries, [card]);
  assert.equal(people.length, 1);
  const [mom] = people;
  assert.equal(mom.identifier, 'mom@icloud.com');
  const stream = useTimeline(index, { types: new Set(['message', 'whatsapp', 'call', 'voicemail']), contactIdentifier: mom.identifier }).filteredEntries;
  assert.deepEqual(stream.map(e => e.id), ['message:1', 'call:2', 'whatsapp:3']);
  assert.equal(stream.length, mom.total);
  // Without the card, the WhatsApp number is no one else's
  const { index: noCard } = indexOf(entries);
  assert.deepEqual(filtered(noCard, { contactIdentifier: 'mom@icloud.com' }), ['message:1', 'call:2']);
});

// ── People's counts are their streams ──────────────────────────────────────────
// Everyone People lists, against their stream on the People page (the person filter
// on their identifier, with People's kinds): the same records, so the Everything
// chip, each kind's chip and the list's summary say what the stream shows.
const PERSON_TYPES = ['message', 'whatsapp', 'call', 'voicemail'];
function assertCountsAreStreams(entries, cards = []) {
  const { index } = indexOf(entries, cards);
  return gatherPeople(index.entries, cards).map(person => {
    const streamOf = types => useTimeline(index, { types: new Set(types), contactIdentifier: person.identifier }).filteredEntries;
    const stream = streamOf(PERSON_TYPES).map(e => e.id);
    assert.equal(stream.length, person.total, `${person.name}: the stream has ${stream.length}, the count says ${person.total}`);
    for (const kind of PERSON_TYPES) assert.equal(streamOf([kind]).length, person.counts[kind], `${person.name}'s ${kind} count`);
    return { person, stream };
  });
}
const DIANE = '+15035550301';
const DIANE_CHAT = { ...MOM_CHAT, chat_id: 40, chat_identifier: DIANE, display_name: 'Diane' };
const dianeMsg = (id, date, chat = DIANE_CHAT) => normalizeMessage(msg(id, date, 'hi', { sender: chat.chat_identifier }), chat);
const callFrom = (id, date, address, contactName, app = '') => normalizeCall({
  call_id: id, address, contact_name: contactName, date: engine(date), duration: 60, direction: 'incoming', status: 'answered', app,
});
const voicemailFrom = (id, date, phoneNumber, contactName) => normalizeVoicemail({
  id, phone_number: phoneNumber, contact_name: contactName, date_received: engine(date), duration: 92, is_read: true,
});

test('a call or voicemail with no number is in no one\'s stream, even someone the address book calls "Unknown"', () => {
  // The engine names both "Unknown"; a saved spam number can be called that too
  const chat = { ...MOM_CHAT, chat_id: 41, chat_identifier: '+15035550399', display_name: 'Unknown' };
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 1, 9), 'hi', { sender: chat.chat_identifier }), chat),
    voicemailFrom(2, local(2024, 3, 2, 9), '', 'Unknown'),
    callFrom(3, local(2024, 3, 3, 9), '', 'Unknown'),
  ];
  const [unknown, ...rest] = assertCountsAreStreams(entries);
  assert.equal(rest.length, 0);
  assert.deepEqual(unknown.stream, ['message:1']);
  assert.deepEqual(unknown.person.counts, { message: 1, whatsapp: 0, call: 0, voicemail: 0 });
});

test("an app's call with only a name counts for the person of that name, as their stream shows it", () => {
  // A WhatsApp or FaceTime call keeps an id in place of the number, and the name the app had
  const entries = [
    dianeMsg(1, local(2024, 3, 1, 9)),
    callFrom(2, local(2024, 3, 12, 9), UUID, 'Diane', 'net.whatsapp.WhatsApp'),
    dianeMsg(3, local(2024, 3, 9, 9)),
    // One that kept no name goes by its app's name, and no one is called that
    callFrom(4, local(2024, 3, 6, 9), '6B1F2C8E-1D2A-4C1B-9F7E-0A1B2C3D4E5F', '', 'com.apple.FaceTime'),
  ];
  assert.deepEqual([entries[1].contactIdentifier, entries[1].contactName], [null, 'Diane']);
  assert.equal(entries[3].contactName, 'FaceTime');
  const [diane, ...rest] = assertCountsAreStreams(entries);
  assert.equal(rest.length, 0);
  assert.deepEqual(diane.stream, ['call:2', 'message:3', 'message:1']);
  assert.deepEqual(diane.person.counts, { message: 2, whatsapp: 0, call: 1, voicemail: 0 });
  assert.equal(diane.person.last, entries[1].timestamp, 'last in touch on that call');
  assert.deepEqual([...diane.person.numbers], [DIANE], 'the call adds no number');
  // WhatsApp's own name for someone isn't enough: only the address book's names count
  const pip = normalizeWhatsApp(waMsg(5, local(2024, 3, 2, 9), 'hey'), { ...WA_RILEY, chat_id: 22, display_name: 'Pip', handle: '+15035550399' });
  const pipCall = callFrom(6, local(2024, 3, 3, 9), '7C2A9B1D-3E4F-4A5B-8C6D-7E8F9A0B1C2D', 'Pip', 'net.whatsapp.WhatsApp');
  const people = assertCountsAreStreams([...entries, pip, pipCall]);
  assert.deepEqual(people.map(p => [p.person.name, p.person.total]), [['Diane', 3], ['Pip', 1]]);
});

test("a voicemail or call with no number and no name is no one's, even while you were in touch", () => {
  const photo = normalizePhoto({ uuid: 'p1', filename: 'p1.HEIC', file_hash: 'p1', kind: 'photo', width: 1, height: 1, duration: 0, date_created: engine(local(2024, 3, 4, 12)) });
  const entries = [
    dianeMsg(1, local(2024, 3, 1, 9)),
    voicemailFrom(2, local(2024, 3, 3, 9), '', ''),
    callFrom(3, local(2024, 3, 4, 9), '', ''),
    // The engine's word for a caller with no number and no name
    callFrom(4, local(2024, 3, 5, 9), '', 'Unknown'),
    photo,
    dianeMsg(5, local(2024, 3, 9, 9)),
  ];
  assert.deepEqual([entries[1].contactIdentifier, entries[1].contactName], ['', '']);
  assert.deepEqual([entries[2].contactIdentifier, entries[2].contactName], ['', null]);
  const [diane, ...rest] = assertCountsAreStreams(entries);
  assert.equal(rest.length, 0);
  assert.deepEqual(diane.stream, ['message:5', 'message:1']);
  // Nor is a camera-roll photo from while you were in touch: their stream is only what passed between you
  assert.deepEqual(filtered(indexOf(entries).index, { contactIdentifier: DIANE }), ['message:5', 'message:1']);
});

test("a number on someone's address-book card counts for them, whatever kind of record it is", () => {
  // Diane's other number, which these records didn't get her name on
  const other = '+15035550302';
  const entries = [
    dianeMsg(1, local(2024, 3, 1, 9)),
    callFrom(2, local(2024, 3, 2, 9), other, other),
    voicemailFrom(3, local(2024, 3, 3, 9), other, ''),
    dianeMsg(4, local(2024, 3, 4, 9), { ...DIANE_CHAT, chat_id: 41, chat_identifier: other, display_name: '' }),
  ];
  const card = { id: 1, display_name: 'Diane', phones: ['+1 503 555 0301', '+1 503 555 0302'], emails: [] };
  const [diane, ...rest] = assertCountsAreStreams(entries, [card]);
  assert.equal(rest.length, 0, 'one person, not her other number on its own');
  assert.deepEqual(diane.person.counts, { message: 2, whatsapp: 0, call: 1, voicemail: 1 });
  assert.equal(diane.person.identifier, DIANE);
  // The same when her newest record is from an address that isn't on that card
  const fromICloud = dianeMsg(5, local(2024, 3, 10, 9), { ...DIANE_CHAT, chat_id: 42, chat_identifier: 'diane@icloud.com' });
  const [withICloud, ...none] = assertCountsAreStreams([...entries, fromICloud], [card]);
  assert.equal(none.length, 0);
  assert.deepEqual([withICloud.person.identifier, withICloud.person.total], ['diane@icloud.com', 5]);
  // Without the address book nothing says the other number is hers: it's someone of its own
  assert.deepEqual(assertCountsAreStreams(entries).map(p => [p.person.name, p.person.total]), [[other, 3], ['Diane', 1]]);
  // Two numbers on one card that nothing names: one person
  const unnamed = [callFrom(6, local(2024, 3, 5, 9), DIANE, DIANE), voicemailFrom(7, local(2024, 3, 6, 9), other, '')];
  const [both, ...nobody] = assertCountsAreStreams(unnamed, [card]);
  assert.deepEqual([nobody.length, both.person.total, both.person.key], [0, 2, 'card:1']);
});

test('a record named only by its number counts for whoever has the number, read first or not', () => {
  // The engine names a record by its number when it has no name for it
  const entries = [
    callFrom(1, local(2024, 3, 12, 9), '5035550301', '5035550301'),
    voicemailFrom(2, local(2024, 3, 7, 9), '+1 (503) 555-0301', ''),
    dianeMsg(3, local(2024, 3, 1, 9)),
    // Her email, hers by name only
    dianeMsg(4, local(2024, 3, 2, 9), { ...DIANE_CHAT, chat_id: 42, chat_identifier: 'diane@icloud.com' }),
  ];
  const [diane, ...rest] = assertCountsAreStreams(entries);
  assert.equal(rest.length, 0);
  assert.equal(diane.person.name, 'Diane');
  assert.deepEqual(diane.person.counts, { message: 2, whatsapp: 0, call: 1, voicemail: 1 });
  // The picker lists the number under her name too, though a record with only the number is read first
  assert.deepEqual(indexOf(entries).index.contacts.filter(c => c.identifier.endsWith('0301')), [{ identifier: DIANE, name: 'Diane' }]);
});

test("everyone's count is their stream, in one backup with all of these", () => {
  const other = '+15035550302';
  const card = { id: 1, display_name: 'Diane', phones: ['+1 503 555 0301', '+1 503 555 0302'], emails: [] };
  const momCard = { id: 2, display_name: 'Mom', phones: ['+1 503 555 0123', '+44 7700 900999'], emails: ['mom@icloud.com'] };
  const momWhatsApp = { ...WA_RILEY, chat_id: 21, chat_identifier: '447700900999@s.whatsapp.net', chat_jid: '447700900999@s.whatsapp.net', display_name: 'Mum', handle: '+447700900999' };
  const entries = [
    dianeMsg(1, local(2024, 3, 1, 9)),
    callFrom(2, local(2024, 3, 2, 9), UUID, 'Diane', 'net.whatsapp.WhatsApp'),
    callFrom(3, local(2024, 3, 3, 9), other, other),
    voicemailFrom(4, local(2024, 3, 4, 9), '', ''),
    callFrom(5, local(2024, 3, 5, 9), '', 'Unknown'),
    normalizeMessage(msg(6, local(2024, 3, 6, 9), 'hi'), MOM_CHAT),
    normalizeMessage(msg(7, local(2024, 3, 7, 9), 'from iCloud'), { ...MOM_CHAT, chat_id: 14, chat_identifier: 'mom@icloud.com', display_name: 'mom@icloud.com' }),
    normalizeWhatsApp(waMsg(8, local(2024, 3, 8, 9), 'from WhatsApp'), momWhatsApp),
    callFrom(9, local(2024, 3, 9, 9), '5035550123', ''),
    normalizeWhatsApp(waMsg(10, local(2024, 3, 10, 9), 'Ana is driving', { sender: 'Ana' }), WA_FAMILY),
    normalizeWhatsApp(waMsg(11, local(2024, 3, 11, 9), 'tent?'), WA_RILEY),
    callFrom(12, local(2024, 3, 12, 9), '+15035550142', 'Riley Okafor'),
    normalizeMessage(msg(13, local(2024, 3, 13, 9), 'Ana added you', { message_type: 'group_member_added' }), { ...MOM_CHAT, chat_id: 50, chat_identifier: 'chat684461829582950397', display_name: 'Book club', is_group: true }),
  ];
  const people = assertCountsAreStreams(entries, [card, momCard]);
  assert.deepEqual(people.map(p => [p.person.name, p.person.total]).sort(),
    [['Book club', 1], ['Diane', 3], ['Family', 1], ['Mom', 4], ['Riley Okafor', 2]]);
  // Every record of theirs is someone's, once; the two with no number and no name are no one's
  assert.equal(people.reduce((n, p) => n + p.person.total, 0), entries.length - 2);
});

test("picking a phone number never brings in a WhatsApp group whose address ends in its digits", () => {
  const club = { ...WA_FAMILY, chat_id: 31, chat_identifier: '120363025246125486@g.us', chat_jid: '120363025246125486@g.us', display_name: 'Book club' };
  const pat = { ...MOM_CHAT, chat_id: 8, chat_identifier: '+15246125486', display_name: 'Pat' };
  const entries = [
    normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 12), 'chapter 3', { sender: 'Ana' }), club),
    normalizeMessage(msg(2, local(2024, 3, 10, 13), 'hi'), pat),
  ];
  const { index } = indexOf(entries);
  assert.deepEqual(filtered(index, { contactIdentifier: '+15246125486' }), ['message:2']);
  assert.deepEqual(filtered(index, { contactIdentifier: '120363025246125486@g.us' }), ['whatsapp:1']);
});

test("each kind's count is what ticking it would show: the person, dates and search apply, the kinds ticked don't", () => {
  const DAD_CHAT = { ...MOM_CHAT, chat_id: 13, chat_identifier: '+15035550188', display_name: 'Dad' };
  const vm = (id, number, date, transcript = '') => normalizeVoicemail({ id, phone_number: number, contact_name: '', date_received: engine(date), duration: 53, is_read: true, transcript });
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 1, 9), 'first'), MOM_CHAT),
    normalizeMessage(msg(2, local(2024, 4, 1, 9), 'tent?'), MOM_CHAT),
    normalizeCall({ call_id: 3, address: '+15035550123', contact_name: 'Mom', date: engine(local(2024, 3, 5, 9)), duration: 60, direction: 'incoming', status: 'answered', app: '' }),
    vm(4, '+15035550123', local(2024, 3, 20, 9), 'call me back'),
    normalizeMessage(msg(5, local(2024, 3, 2, 9), 'from Dad'), DAD_CHAT),
    vm(6, '+15035550188', local(2024, 3, 3, 9)),
    vm(7, '+15035550188', local(2024, 3, 4, 9)),
    vm(8, '+15035550188', local(2024, 3, 6, 9)),
  ];
  const { index } = indexOf(entries);
  const backup = { message: 3, whatsapp: 0, call: 1, photo: 0, voicemail: 4, note: 0, browser: 0 };
  index.counts = backup;
  const view = filters => useTimeline(index, filters);
  const zero = { message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0 };

  // No person, dates or search: the backup's own totals, whatever kinds are ticked
  assert.equal(view({}).counts, backup);
  assert.equal(view({ types: new Set(['call']) }).counts, backup);
  assert.equal(view({}).totals, backup);

  // Mom, with only Messages ticked: the list is her texts, the chips count all of hers
  const mom = view({ types: new Set(['message']), contactIdentifier: '+15035550123' });
  assert.deepEqual(mom.filteredEntries.map(e => e.id), ['message:2', 'message:1']);
  assert.deepEqual(mom.counts, { ...zero, message: 2, call: 1, voicemail: 1 });
  assert.equal(mom.totals, backup, 'the totals stay the whole backup');

  // Dad's three voicemails aren't Mom's
  assert.deepEqual(view({ contactIdentifier: '+15035550188' }).counts, { ...zero, message: 1, voicemail: 3 });

  // Dates and search narrow the counts too
  assert.deepEqual(view({ dateFrom: '2024-03-04', dateTo: '2024-03-31' }).counts, { ...zero, call: 1, voicemail: 3 });
  assert.deepEqual(view({ searchQuery: 'tent' }).counts, { ...zero, message: 1 });
  assert.deepEqual(view({ contactIdentifier: '+15035550123', searchQuery: 'call me' }).counts, { ...zero, voicemail: 1 });
});

// sms.db attachments as get_messages lists them
const smsPhoto = (id, name = `IMG_${id}.HEIC`) => ({ attachment_id: id, filename: `~/Library/SMS/Attachments/${name}`, mime_type: 'image/heic', transfer_name: name, total_bytes: 1000 });
const smsFile = id => ({ attachment_id: id, filename: `~/Library/SMS/Attachments/plan${id}.pdf`, mime_type: 'application/pdf', transfer_name: `plan${id}.pdf`, total_bytes: 1000 });
const waPicture = (id, over = {}) => ({
  attachment_id: id, filename: `Message/Media/${id}.jpg`, mime_type: 'image/jpeg', transfer_name: 'Photo', total_bytes: 1000,
  thumbnail_path: `Message/Media/${id}.thumb`, width: 800, height: 600, duration: null, available: true, ...over,
});

test('a text carries the photos sent with it, and only photos', () => {
  const e = normalizeMessage(msg(1, local(2024, 3, 10, 12), null, { message_type: 'attachment', has_attachments: true, attachments: [smsPhoto(7), smsFile(8)] }), MOM_CHAT);
  assert.deepEqual(e.message.photos, [{ attachment_id: 7, filename: '~/Library/SMS/Attachments/IMG_7.HEIC', mime_type: 'image/heic', transfer_name: 'IMG_7.HEIC' }]);
  assert.equal(timeline.photosIn(e), 1);
  // A name is enough when the type is missing
  const named = normalizeMessage(msg(2, local(2024, 3, 10, 12), null, { attachments: [{ ...smsPhoto(9, 'beach.jpg'), mime_type: '' }] }), MOM_CHAT);
  assert.equal(timeline.photosIn(named), 1);
  // Most texts have none, and carry nothing for it
  const plain = normalizeMessage(msg(3, local(2024, 3, 10, 12), 'hi'), MOM_CHAT);
  assert.equal('photos' in plain.message, false);
  assert.equal(timeline.photosIn(plain), 0);
  const fileOnly = normalizeMessage(msg(4, local(2024, 3, 10, 12), null, { attachments: [smsFile(10)] }), MOM_CHAT);
  assert.equal(timeline.photosIn(fileOnly), 0);
});

test("a WhatsApp photo message carries its picture when it's in the backup", () => {
  const photo = normalizeWhatsApp(waMsg(1, local(2024, 3, 10, 12), null, { message_type: 'image', has_attachments: true, attachments: [waPicture(5)] }), WA_RILEY);
  assert.deepEqual(photo.whatsapp.photos.map(a => a.attachment_id), [5]);
  assert.equal(timeline.photosIn(photo), 1);
  const gone = normalizeWhatsApp(waMsg(2, local(2024, 3, 10, 12), null, { message_type: 'image', has_attachments: true, attachments: [waPicture(6, { available: false })] }), WA_RILEY);
  assert.equal(timeline.photosIn(gone), 0);
  // A sticker is a picture, not a photo someone sent
  const sticker = normalizeWhatsApp(waMsg(3, local(2024, 3, 10, 12), null, { message_type: 'sticker', has_attachments: true, attachments: [waPicture(7, { mime_type: 'image/webp' })] }), WA_RILEY);
  assert.equal(timeline.photosIn(sticker), 0);
});

test('a shared note knows who it is shared with', () => {
  const shared = normalizeNote({
    note_id: 1, title: 'Trip', body: 'tents', created: '2024-03-01T00:00:00+00:00', modified: '2024-03-02T00:00:00+00:00',
    shared_with: [{ name: 'Mom', email: 'mom@icloud.com', phone: null }, { name: 'Riley', email: null, phone: '+15035550142' }],
  });
  assert.deepEqual(shared.note.sharedWith, ['mom@icloud.com', '+15035550142']);
  const mine = normalizeNote({ note_id: 2, title: 'Mine', body: '', created: '', modified: '', shared_with: [] });
  assert.equal('sharedWith' in mine.note, false);
  // An engine that doesn't say who a note is shared with
  assert.equal('sharedWith' in normalizeNote({ note_id: 3, title: 'Old', body: '', created: '', modified: '' }).note, false);
});

test("someone's stream is only what passed between you: chat photos yes, camera roll, your own notes and web visits no", () => {
  const RILEY_SMS = { ...MOM_CHAT, chat_id: 7, chat_identifier: '+15035550142', display_name: 'Riley' };
  const photoAsset = (uuid, date) => normalizePhoto({ uuid, filename: `${uuid}.HEIC`, file_hash: uuid, kind: 'photo', width: 1, height: 1, duration: 0, date_created: engine(date) });
  const note = (id, date, shared_with) => normalizeNote({ note_id: id, title: id, body: id, created: engine(date), modified: engine(date), shared_with });
  const visit = (id, date) => normalizeBrowserVisit({ visit_id: id, url: `https://${id}.test`, title: id, domain: `${id}.test`, visit_date: engine(date), browser: 'safari', visit_count: 1 });
  const entries = [
    normalizeMessage(msg(1, local(2024, 3, 1, 9), 'first'), MOM_CHAT),
    normalizeMessage(msg(2, local(2024, 3, 2, 9), null, { message_type: 'attachment', attachments: [smsPhoto(20), smsPhoto(21)] }), MOM_CHAT),
    normalizeMessage(msg(3, local(2024, 3, 3, 9), 'the plan', { attachments: [smsFile(22)] }), MOM_CHAT),
    normalizeMessage(msg(4, local(2024, 3, 4, 9), 'for Riley', { attachments: [smsPhoto(23)] }), RILEY_SMS),
    normalizeVoicemail({ id: 5, phone_number: '+15035550123', contact_name: '', date_received: engine(local(2024, 3, 5, 9)), duration: 53, is_read: true }),
    // Between her first and last text, but not hers
    photoAsset('camera', local(2024, 3, 3, 12)),
    note('mine', local(2024, 3, 3, 12), []),
    visit('news', local(2024, 3, 3, 12)),
    // Shared with her, by the address on her card; and with Riley only
    note('ours', local(2024, 3, 4, 12), [{ name: 'Mom', email: 'mom@icloud.com', phone: null }]),
    note('rileys', local(2024, 3, 4, 13), [{ name: 'Riley', email: null, phone: '(503) 555-0142' }]),
  ];
  const card = [{ phones: ['+1 503 555 0123'], emails: ['mom@icloud.com'] }];
  const { index } = indexOf(entries, card);
  const mom = '+15035550123';
  const zero = { message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0 };

  const all = useTimeline(index, { types: ALL_TYPES, contactIdentifier: mom });
  assert.deepEqual(all.filteredEntries.map(e => e.id), ['voicemail:5', 'note:ours', 'message:3', 'message:2', 'message:1']);
  // Photos counts the photos in her texts, not the texts
  assert.deepEqual(all.counts, { ...zero, message: 3, photo: 2, voicemail: 1, note: 1 });

  // Photos alone: the texts the photos came in
  assert.deepEqual(filtered(index, { types: new Set(['photo']), contactIdentifier: mom }), ['message:2']);
  // Messages without Photos still has the text that carried them
  assert.deepEqual(filtered(index, { types: new Set(['message']), contactIdentifier: mom }), ['message:3', 'message:2', 'message:1']);
  // Riley's note is Riley's, found by a number written differently
  assert.deepEqual(filtered(index, { contactIdentifier: '+15035550142' }), ['note:rileys', 'message:4']);

  // With no one picked, Photos is the camera roll, and every note and visit shows
  assert.deepEqual(filtered(index, { types: new Set(['photo']) }), ['photo:camera']);
  assert.deepEqual(filtered(index, { types: new Set(['note', 'browser']) }), ['note:rileys', 'note:ours', 'note:mine', 'browser:news']);
});

test('a note in Recently Deleted is only in the stream of someone it is shared with, marked', () => {
  const note = (id, day, over = {}) => normalizeNote({ note_id: id, title: id, body: `${id} tents`, created: engine(local(2024, 3, day, 12)), modified: engine(local(2024, 3, day, 12)), ...over });
  const withMom = { shared_with: [{ name: 'Mom', email: 'mom@icloud.com', phone: null }] };
  const gone = note('gone', 4, { ...withMom, is_deleted: true });
  assert.equal(gone.note.deleted, true);
  assert.equal('deleted' in note('kept', 1).note, false);
  assert.equal('deleted' in note('old', 1, { is_deleted: false }).note, false);
  const { index } = indexOf([note('kept', 1, withMom), note('mine-gone', 2, { is_deleted: true }), gone,
    normalizeMessage(msg(1, local(2024, 3, 3, 9), 'tents?'), MOM_CHAT)], [{ phones: ['+1 503 555 0123'], emails: ['mom@icloud.com'] }]);
  // The Timeline and search leave them out, whatever else is chosen
  assert.deepEqual(filtered(index, {}), ['message:1', 'note:kept']);
  assert.deepEqual(filtered(index, { types: new Set(['note']) }), ['note:kept']);
  assert.deepEqual(filtered(index, { searchQuery: 'tents' }), ['message:1', 'note:kept']);
  assert.deepEqual(filtered(index, { dateFrom: dayKey(2024, 3, 2), dateTo: dayKey(2024, 3, 4) }), ['message:1']);
  // In her stream (People, and so a person save) the shared one is there, and counted
  const stream = useTimeline(index, { types: ALL_TYPES, contactIdentifier: '+15035550123' });
  assert.deepEqual(stream.filteredEntries.map(e => e.id), ['note:gone', 'message:1', 'note:kept']);
  assert.equal(stream.counts.note, 2);
});

test('searching for "photo" finds texts with photos', () => {
  const { index } = indexOf([
    normalizeMessage(msg(1, local(2024, 3, 2, 9), null, { message_type: 'attachment', attachments: [smsPhoto(20)] }), MOM_CHAT),
    normalizeMessage(msg(2, local(2024, 3, 3, 9), 'hello'), MOM_CHAT),
  ]);
  assert.deepEqual(filtered(index, { searchQuery: 'photo' }), ['message:1']);
});

test('the whole filtered list comes back, newest first, with no pages (the screens grow it as you scroll)', () => {
  const entries = Array.from({ length: 250 }, (_, i) => normalizeMessage(msg(i, new Date(Date.UTC(2024, 0, 1) + i * 60_000), `m${i}`), MOM_CHAT));
  const { index } = indexOf(entries);
  const view = useTimeline(index, { types: ALL_TYPES });
  assert.equal(view.totalFiltered, 250);
  assert.equal(view.filteredEntries.length, 250);
  assert.equal(view.filteredEntries[0].id, 'message:249'); // newest first
  assert.equal(view.filteredEntries[249].id, 'message:0');
  for (const gone of ['page', 'setPage', 'pageSize', 'entries']) assert.equal(gone in view, false, `${gone} is gone`);
});

test("opening the Timeline on one day reads that day's messages first", () => {
  const { index, days } = indexOf([]);
  const run = filters => {
    effects.length = 0;
    useTimeline(index, filters);
    for (const effect of effects) effect();
  };
  run({ dateFrom: '2024-03-10', dateTo: '2024-03-10' });
  assert.deepEqual(days, ['2024-03-10']);
  run({ dateFrom: '2024-03-10', dateTo: '2024-03-11' });
  run({ dateFrom: '2024-03-10', dateTo: '2024-03-10', types: new Set(['photo']) });
  run({});
  assert.deepEqual(days, ['2024-03-10']);
});

// ── useBackupIndex reading WhatsApp ──────────────────────────────────────────
// A stand-in for React that keeps each useState slot between renders, so the
// load's setState calls can be read back. Slots are in the hook's order:
// 0 the entries, 1 the kinds still loading, 2 the errors.
const RAW = 0, LOADING = 1, ERRORS = 2;

function fakeIndex(engine) {
  const slots = [];
  let at = 0;
  const runEffects = [];
  const react = {
    useState: init => {
      const k = at++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], v => { slots[k] = typeof v === 'function' ? v(slots[k]) : v; }];
    },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useRef: current => ({ current }),
    useEffect: fn => { runEffects.push(fn); },
  };
  const calls = [];
  // The real module (outside Electron) but for the engine's calls
  const ipc = {
    ...loadTs('src/lib/ipc.ts'),
    sidecarCall: async (method, params) => {
      calls.push([method, params]);
      return engine(method, params);
    },
  };
  const { useBackupIndex } = loadTs('src/hooks/useTimeline.ts', { stubs: { react, '../lib/ipc': ipc } });
  const render = () => { at = 0; runEffects.length = 0; return useBackupIndex('UDID-1'); };
  return {
    calls,
    slots,
    /** Renders once, starts the load, and waits for the fake engine's answers to land. */
    async load() {
      const index = render();
      for (const effect of [...runEffects]) effect();
      await settle();
      return index;
    },
    render,
  };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

// Everything but WhatsApp: an empty backup
function emptyBackup(method) {
  switch (method) {
    case 'list_conversations': return { conversations: [] };
    case 'list_calls': return { calls: [] };
    case 'list_photos': return { photos: [], total: 0 };
    case 'list_voicemails': return { voicemails: [] };
    case 'list_notes': return { notes: [] };
    case 'list_browser_history': return { visits: [] };
    case 'list_contacts': return { contacts: [] };
    default: throw new Error(`the fake engine has no ${method}`);
  }
}

const withWhatsApp = chats => (method, params) =>
  method === 'list_whatsapp_chats' || method === 'get_whatsapp_messages' ? chats(method, params) : emptyBackup(method);

test('a backup without WhatsApp, or with none in it, finishes loading calmly', async () => {
  for (const reason of ['not_in_backup', 'no_records']) {
    const fake = fakeIndex(withWhatsApp(() => ({ conversations: [], empty_reason: reason })));
    await fake.load();
    assert.ok(!fake.slots[LOADING].has('whatsapp'), reason);
    assert.equal(fake.slots[LOADING].size, 0, reason);
    assert.deepEqual(fake.slots[ERRORS], {}, reason);
    assert.deepEqual(fake.slots[RAW], [], reason);
    assert.ok(!fake.calls.some(([m]) => m === 'get_whatsapp_messages'), reason);
  }
});

test("a WhatsApp version the app can't read yet is empty here, not a Timeline error", async () => {
  const fake = fakeIndex(withWhatsApp(() => ({
    conversations: [], error: "This WhatsApp version isn't supported yet", empty_reason: 'unsupported_format',
  })));
  await fake.load();
  assert.ok(!fake.slots[LOADING].has('whatsapp'));
  assert.deepEqual(fake.slots[ERRORS], {});
});

test("WhatsApp that's there but can't be read says so, and stops loading", async () => {
  const unreadable = fakeIndex(withWhatsApp(() => ({ conversations: [], error: "WhatsApp's chats couldn't be read" })));
  await unreadable.load();
  assert.ok(!unreadable.slots[LOADING].has('whatsapp'));
  assert.deepEqual(unreadable.slots[ERRORS], { whatsapp: "WhatsApp's chats couldn't be read" });

  // The engine call itself failing
  const failed = fakeIndex(withWhatsApp(() => { throw new Error('The engine stopped'); }));
  await failed.load();
  assert.ok(!failed.slots[LOADING].has('whatsapp'));
  assert.deepEqual(failed.slots[ERRORS], { whatsapp: 'The engine stopped' });
});

test('every row of a conversation is read, though its number of messages leaves the reactions out', async () => {
  // 501 rows, the oldest the first message, then a reaction, so 500 messages: a read that went by
  // the messages would stop at the end of the first page of 500 and leave the oldest one out
  const rows = Array.from({ length: 501 }, (_, i) => msg(i + 1, new Date(Date.UTC(2024, 0, 1) + i * 60_000), `m${i + 1}`, { is_reaction: i === 1 }));
  const conv = { ...MOM_CHAT, message_count: 500, row_count: 501 };
  const fake = fakeIndex((method, params) => {
    if (method === 'list_conversations') return { conversations: [conv] };
    if (method !== 'get_messages') return emptyBackup(method);
    const end = rows.length - params.offset;
    const messages = rows.slice(Math.max(0, end - params.limit), Math.max(0, end));
    return { messages, total: rows.length, message_total: 500, next_offset: params.offset + messages.length };
  });
  await fake.load();
  const read = fake.slots[RAW].filter(e => e.type === 'message').map(e => e.id);
  assert.equal(read.length, 500);
  assert.ok(read.includes('message:1') && !read.includes('message:2'), 'the first message is there, the reaction is not');
  const index = fake.render();
  assert.equal(index.messageCap, null, 'nothing was left out');
  assert.equal(index.counts.message, conv.message_count, 'as many as the Messages screen says');
});

test('WhatsApp chats are read a page at a time, newest chat first, apart from Messages', async () => {
  // 600 messages with Riley (two pages), one undated; one notice in the family group
  const riley = Array.from({ length: 600 }, (_, i) => waMsg(i + 1, new Date(Date.UTC(2024, 0, 1) + i * 60_000), `r${i + 1}`));
  riley[0] = { ...riley[0], date: null };
  const family = [waMsg(700, new Date(Date.UTC(2024, 5, 1)), '', { message_type: 'system', sender: '', event_text: 'Ana joined' })];
  const sms = { ...MOM_CHAT, message_count: 1 };
  const fake = fakeIndex((method, params) => {
    switch (method) {
      case 'list_whatsapp_chats':
        return { conversations: [
          { ...WA_RILEY, message_count: 600, last_message_date: '2024-01-01T09:59:00+00:00' },
          { ...WA_FAMILY, message_count: 1, last_message_date: '2024-06-01T00:00:00+00:00' },
        ] };
      case 'get_whatsapp_messages': {
        const all = params.chat_id === WA_RILEY.chat_id ? riley : family;
        // offset counts back from the newest; each page comes oldest first
        const end = all.length - params.offset;
        const page = all.slice(Math.max(0, end - params.limit), Math.max(0, end));
        return { messages: page, total: all.length, offset: params.offset, limit: params.limit, next_offset: params.offset + page.length };
      }
      // Messages has its own message 1: it mustn't be lost to WhatsApp's, or the other way round
      case 'list_conversations': return { conversations: [sms] };
      case 'get_messages': return { messages: [msg(1, local(2024, 2, 1), 'from Messages')], total: 1, next_offset: 1 };
      default: return emptyBackup(method);
    }
  });
  await fake.load();

  const pages = fake.calls.filter(([m]) => m === 'get_whatsapp_messages').map(([, p]) => [p.chat_id, p.offset, p.limit, p.udid]);
  assert.deepEqual(pages, [[30, 0, 500, 'UDID-1'], [12, 0, 500, 'UDID-1'], [12, 500, 500, 'UDID-1']]);
  // No WhatsApp id ever went to a Messages call
  assert.deepEqual(fake.calls.filter(([m]) => m === 'get_messages').map(([, p]) => p.chat_id), [MOM_CHAT.chat_id]);

  const raw = fake.slots[RAW];
  const wa = raw.filter(e => e.type === 'whatsapp');
  assert.equal(wa.length, 600, 'every dated message, the undated one left out');
  assert.ok(!wa.some(e => e.id === 'whatsapp:1'));
  assert.ok(wa.some(e => e.id === 'whatsapp:700' && e.whatsapp.eventText === 'Ana joined'));
  assert.deepEqual(raw.filter(e => e.type === 'message').map(e => e.id), ['message:1']);
  assert.equal(fake.slots[LOADING].size, 0);
  assert.deepEqual(fake.slots[ERRORS], {});

  // The next render counts them
  const index = fake.render();
  assert.equal(index.counts.whatsapp, 600);
  assert.equal(index.whatsappCap, null, 'every message was read');
  assert.equal(index.counts.message, 1);
  assert.equal(index.entries[0].id, 'whatsapp:700'); // newest first, across both
});

test("one WhatsApp chat that can't be read is skipped; all of them failing is an error", async () => {
  const chats = { conversations: [WA_RILEY, WA_FAMILY] };
  const someFail = fakeIndex(withWhatsApp((method, params) => {
    if (method === 'list_whatsapp_chats') return chats;
    if (params.chat_id === WA_FAMILY.chat_id) return { messages: [], total: 0, error: "That chat couldn't be read" };
    return { messages: [waMsg(5, local(2024, 3, 1), 'hi')], total: 1 };
  }));
  await someFail.load();
  assert.deepEqual(someFail.slots[RAW].map(e => e.id), ['whatsapp:5']);
  assert.deepEqual(someFail.slots[ERRORS], {});
  assert.ok(!someFail.slots[LOADING].has('whatsapp'));

  const allFail = fakeIndex(withWhatsApp((method) => {
    if (method === 'list_whatsapp_chats') return chats;
    throw new Error("That chat couldn't be read");
  }));
  await allFail.load();
  assert.deepEqual(allFail.slots[RAW], []);
  assert.deepEqual(allFail.slots[ERRORS], { whatsapp: "That chat couldn't be read" });
  assert.ok(!allFail.slots[LOADING].has('whatsapp'));

  // A chat that's simply empty (the engine says why) isn't a failure
  const quiet = fakeIndex(withWhatsApp((method) => method === 'list_whatsapp_chats'
    ? chats
    : { messages: [], total: 0, error: 'Not in this backup', empty_reason: 'not_in_backup' }));
  await quiet.load();
  assert.deepEqual(quiet.slots[ERRORS], {});
  assert.ok(!quiet.slots[LOADING].has('whatsapp'));
});

test('past its allowance, WhatsApp says how much was read, and the oldest chats are left out', async () => {
  // 150,000 + 100,000 + 10 messages, newest chat first; only 200,000 are read.
  // The fake's messages have no date (so nothing is kept): only the counting matters here.
  const chats = [
    { ...WA_RILEY, chat_id: 1, message_count: 150_000, last_message_date: '2024-03-03T00:00:00+00:00' },
    { ...WA_RILEY, chat_id: 2, message_count: 100_000, last_message_date: '2024-03-02T00:00:00+00:00' },
    { ...WA_FAMILY, chat_id: 3, message_count: 10, last_message_date: '2024-03-01T00:00:00+00:00' },
  ];
  const fake = fakeIndex(withWhatsApp((method, params) => {
    if (method === 'list_whatsapp_chats') return { conversations: chats };
    const total = chats.find(c => c.chat_id === params.chat_id).message_count;
    const n = Math.max(0, Math.min(params.limit, total - params.offset));
    const messages = Array.from({ length: n }, (_, i) => ({ message_id: params.chat_id * 1e6 + params.offset + i, date: null }));
    return { messages, total, offset: params.offset, limit: params.limit, next_offset: params.offset + n };
  }));
  await fake.load();
  assert.ok(!fake.calls.some(([m, p]) => m === 'get_whatsapp_messages' && p.chat_id === 3), 'the oldest chat is never read');
  assert.ok(!fake.slots[LOADING].has('whatsapp'));
  assert.deepEqual(fake.slots[ERRORS], {});
  const index = fake.render();
  assert.deepEqual(index.whatsappCap, { loaded: 200_000, total: 250_010 });
  assert.equal(index.counts.whatsapp, 250_010, 'the chip counts every message');
  assert.equal(index.messageCap, null, "Messages' own cap is apart");
  // The Timeline hands it on
  assert.deepEqual(useTimeline(index).whatsappCap, { loaded: 200_000, total: 250_010 });
  // Reading the backup again starts over
  index.refresh();
  assert.equal(fake.render().whatsappCap, null);
  await settle();
});

test("photos are listed after the chats: it takes the engine seconds, and the screens' own questions wait behind it", async () => {
  const answers = [];
  const fake = fakeIndex((method, params) => {
    if (method === 'list_photos') return { photos: [{ uuid: 'P1', filename: 'IMG_1.JPG', date_created: '2024-01-01T10:00:00+00:00', file_hash: 'h', kind: 'photo' }], total: 1 };
    if (method === 'list_conversations') return { conversations: [MOM_CHAT] };
    if (method === 'list_whatsapp_chats') return { conversations: [WA_RILEY] };
    if (method !== 'get_messages' && method !== 'get_whatsapp_messages') return emptyBackup(method);
    return new Promise(done => answers.push(() => done(method === 'get_messages'
      ? { messages: [msg(1, local(2024, 2, 1), 'hi')], total: 1, next_offset: 1 } : { messages: [waMsg(2, local(2024, 2, 2), 'hey')], total: 1 })));
  });
  const index = await fake.load();
  const asked = () => fake.calls.map(([method]) => method);
  assert.equal(answers.length, 2, 'both apps\' chats are being read');
  assert.ok(asked().includes('list_contacts') && !asked().includes('list_photos'), asked().join());
  answers[0]();
  await settle();
  assert.ok(!asked().includes('list_photos'));
  answers[1]();
  await settle();
  assert.equal(asked().at(-1), 'list_photos');
  assert.equal(fake.slots[LOADING].size, 0);
  assert.deepEqual(fake.slots[RAW].map(e => e.type).sort(), ['message', 'photo', 'whatsapp']);

  // Closing the backup, or reading it again, before then: the old read asks for none
  answers.length = 0;
  index.refresh();
  await settle();
  const before = asked().filter(m => m === 'list_photos').length;
  index.refresh();
  answers.forEach(answer => answer());
  await settle();
  assert.equal(asked().filter(m => m === 'list_photos').length, before);
});

test("the index says which chats it hasn't read, and reads those of whoever is open before the rest", async () => {
  const PAT = { ...MOM_CHAT, chat_id: 13, chat_identifier: '+15035550199', display_name: 'Pat', message_count: 700, row_count: 720, last_message_date: '2023-01-01T00:00:00+00:00' };
  const answers = [];
  const fake = fakeIndex((method, params) => {
    if (method === 'list_conversations') return { conversations: [MOM_CHAT, PAT] };
    if (method === 'list_whatsapp_chats') return { conversations: [WA_RILEY] };
    if (method === 'get_whatsapp_messages') return { messages: [waMsg(2, local(2024, 2, 2), 'hey')], total: 1 };
    if (method !== 'get_messages') return emptyBackup(method);
    const size = params.chat_id === PAT.chat_id ? PAT.row_count : MOM_CHAT.message_count;
    return new Promise(done => answers.push(() => done({
      messages: Array.from({ length: Math.min(500, size - params.offset) }, (_, i) => msg(params.chat_id * 10_000 + params.offset + i, local(2024, 2, 1), 'hi')), total: size })));
  });
  const index = await fake.load();
  const unread = () => fake.render().unread.map(c => [c.entry.type, c.entry.contactName, c.entry.contactIdentifier, c.count]);
  // WhatsApp is read; neither conversation is, though Mom's has begun
  assert.deepEqual(unread(), [['message', 'Mom', '+15035550123', 1532], ['message', 'Pat', '+15035550199', 700]]);
  index.readFirst(fake.render().unread.filter(c => c.entry.contactName === 'Pat'));
  for (let n = 0; n < 3; n++) { answers.shift()(); await settle(); }
  const pages = fake.calls.filter(([m]) => m === 'get_messages').map(([, p]) => `${p.chat_id}@${p.offset}`);
  assert.deepEqual(pages, ['12@0', '13@0', '13@500', '12@500']);
  // Pat's is there, whole; of Mom's nothing yet, and it's still said to be missing
  assert.equal(fake.slots[RAW].filter(e => e.type === 'message').every(e => e.contactName === 'Pat'), true);
  assert.deepEqual(unread().map(c => c[1]), ['Mom']);
  while (answers.length) { answers.shift()(); await settle(); }
  assert.deepEqual(unread(), []);
  assert.equal(fake.slots[LOADING].size, 0);
});

test('a WhatsApp read that a newer load replaced writes nothing', async () => {
  let release;
  const first = new Promise(r => { release = r; });
  let asked = 0;
  const fake = fakeIndex(withWhatsApp((method, params) => {
    if (method === 'list_whatsapp_chats') {
      asked++;
      // The first load's answer comes late, after the backup was read again
      return asked === 1 ? first : { conversations: [WA_FAMILY] };
    }
    return { messages: [waMsg(params.chat_id === WA_FAMILY.chat_id ? 9 : 8, local(2024, 3, 1), 'x')], total: 1 };
  }));
  const index = await fake.load();
  index.refresh();
  await settle();
  release({ conversations: [WA_RILEY] });
  await settle();
  assert.deepEqual(fake.slots[RAW].map(e => e.id), ['whatsapp:9']);
  assert.ok(!fake.calls.some(([m, p]) => m === 'get_whatsapp_messages' && p.chat_id === WA_RILEY.chat_id));
});

// ── useBackupIndex against a fake engine ─────────────────────────────────────
// React that keeps state between renders: each hook call gets the slot it had
// last render, setters write to it, and render() runs the hook again.
function stateful() {
  const slots = [];
  let slot = 0;
  let effects = [];
  const react = {
    useState: init => {
      const i = slot++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: current => {
      const i = slot++;
      if (!(i in slots)) slots[i] = { current };
      return slots[i];
    },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect: fn => { effects.push(fn); },
  };
  return {
    react,
    render(hook) {
      slot = 0;
      effects = [];
      const out = hook();
      return { out, runEffects: () => effects.forEach(fn => fn()) };
    },
  };
}

// Runs useBackupIndex once with the engine answering from `results` (method →
// data, or a function of the params that returns it or throws the engine's error),
// lets every load finish, and returns what the hook hands over then. `slow`: the
// conversations the main process remembers as having run out of time (slowReads.ts).
async function loadIndex(results, slow) {
  const react = stateful();
  const asked = [];
  const calls = [];
  globalThis.window = {
    openextract: {
      call: async (method, params) => {
        asked.push(method);
        calls.push({ method, params });
        if (!(method in results)) return { success: false, error: `${method} isn't in this fake engine` };
        if (typeof results[method] !== 'function') return { success: true, data: results[method] };
        try {
          return { success: true, data: await results[method](params) };
        } catch (e) {
          return { success: false, error: e.message };
        }
      },
      ...(slow ? { slowReads: async () => slow } : {}),
    },
  };
  try {
    const { useBackupIndex } = loadTs('src/hooks/useTimeline.ts', { stubs: { react: react.react } });
    react.render(() => useBackupIndex('fake-udid')).runEffects();
    for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve));
    return { index: react.render(() => useBackupIndex('fake-udid')).out, asked, calls };
  } finally {
    delete globalThis.window;
  }
}

const QUIET_ENGINE = {
  list_conversations: { conversations: [] },
  list_photos: { photos: [], total: 0 },
  list_voicemails: { voicemails: [], empty_reason: 'not_in_backup' },
  list_notes: { notes: [] },
  list_browser_history: { visits: [] },
  list_contacts: { contacts: [] },
  list_whatsapp_chats: { conversations: [], empty_reason: 'not_in_backup' },
};

test('an unencrypted backup has no call history, and the Timeline says nothing is wrong', async () => {
  const { index, asked } = await loadIndex({
    ...QUIET_ENGINE,
    // What the engine sends for every unencrypted backup
    list_calls: {
      calls: [], total: 0, offset: 0, limit: 999999,
      empty_reason: 'requires_encryption',
      error: "Call history not found. Apple requires backups to be encrypted to include call logs. Please enable 'Encrypt local backup' in iTunes/Finder.",
    },
  });
  assert.ok(asked.includes('list_calls'));
  assert.equal(index.loadingTypes.has('call'), false);
  assert.equal(index.errors.call, undefined);
  assert.deepEqual(index.errors, {});
  assert.equal(index.loading, false);
  assert.equal(index.counts.call, 0);

  // The other calm empties end quietly too
  for (const empty_reason of ['not_in_backup', 'no_records']) {
    const { index: other } = await loadIndex({ ...QUIET_ENGINE, list_calls: { calls: [], total: 0, empty_reason } });
    assert.equal(other.loadingTypes.has('call'), false, empty_reason);
    assert.deepEqual(other.errors, {}, empty_reason);
  }
});

test("call history the engine couldn't read is still an error", async () => {
  const error = 'Call history is in this backup but could not be read. The backup may be incomplete or damaged.';
  const { index } = await loadIndex({ ...QUIET_ENGINE, list_calls: { calls: [], total: 0, error } });
  assert.equal(index.loadingTypes.has('call'), false);
  assert.equal(index.errors.call, error);
  assert.deepEqual(Object.keys(index.errors), ['call']);
});

test('the calendar and the albums are read for the search, and change nothing on the Timeline', async () => {
  const [events, albums] = [[{ id: 1, title: 'Dentist' }], [{ id: '7', title: 'Halloween' }]];
  const calls = { list_calls: { calls: [], total: 0 } };
  const { index } = await loadIndex({ ...QUIET_ENGINE, ...calls, list_calendar_events: { events }, list_albums: { albums } });
  assert.deepEqual([index.events, index.eventsProblem, index.albums, index.entries, index.errors], [events, null, albums, [], {}]);
  // No calendar in the backup is calm; one that couldn't be read is said, and neither keeps the search waiting
  const none = (await loadIndex({ ...QUIET_ENGINE, ...calls, list_calendar_events: { events: [], empty_reason: 'not_in_backup' } })).index;
  assert.deepEqual([none.events, none.eventsProblem, none.albums, none.errors], [[], null, [], {}]);
  for (const answer of [{ events: [], error: 'damaged' }, () => { throw new Error('damaged'); }]) {
    const bad = (await loadIndex({ ...QUIET_ENGINE, ...calls, list_calendar_events: answer })).index;
    assert.deepEqual([bad.events, bad.eventsProblem, bad.errors], [[], 'damaged', {}]);
  }
});

// ── A conversation whose reading ran out of time (OE-354) ─────────────────────
// The engine never answered one conversation's read, in the background, for hours; every
// other call waited behind it, and reopening the app got stuck on the same one again.
const { SLOW_CONVERSATION, SLOW_CHAT, slowChatsNote } = timeline;
const chatNo = n => ({ ...MOM_CHAT, chat_id: n, display_name: `Chat ${n}`, message_count: 1, last_message_date: `2024-03-0${n}T09:00:00+00:00` });
const THREE_CHATS = { ...QUIET_ENGINE, list_calls: { calls: [], total: 0 }, list_conversations: { conversations: [chatNo(1), chatNo(2), chatNo(3)] } };
const oneEach = params => ({ messages: [msg(params.chat_id * 100, local(2024, 3, params.chat_id), `in ${params.chat_id}`)], total: 1, next_offset: 1 });
const failingOn = (chat, why) => params => {
  if (params.chat_id === chat) throw new Error(why);
  return oneEach(params);
};
const readChats = calls => calls.filter(c => c.method === 'get_messages').map(c => c.params.chat_id);
const indexedChats = index => index.entries.filter(e => e.type === 'message').map(e => e.message.chatId).sort();
const STILL_BUSY = "OpenExtract is still busy with a save that took too long, so it can't do this yet. Try again in a few minutes, or quit and reopen OpenExtract to stop it.";

test('a conversation whose reading ran out of time before is left out, and the index says how many', async () => {
  const { index, calls } = await loadIndex({ ...THREE_CHATS, get_messages: oneEach }, { message: [2], whatsapp: [] });
  assert.deepEqual(readChats(calls), [3, 1]);
  assert.deepEqual(indexedChats(index), [1, 3]);
  assert.deepEqual(index.slowChats, { message: 1, whatsapp: 0 });
  assert.equal(index.errors.message, undefined);
  assert.equal(index.loadingTypes.has('message'), false);
  // Without the main process's list (an older one): every conversation, as before
  const { calls: all, index: none } = await loadIndex({ ...THREE_CHATS, get_messages: oneEach });
  assert.deepEqual(readChats(all), [3, 2, 1]);
  assert.deepEqual(none.slowChats, { message: 0, whatsapp: 0 });
});

test('when the engine runs out of time on a conversation, the read stops there and says what to do', async () => {
  const { index, calls } = await loadIndex({ ...THREE_CHATS, get_messages: failingOn(2, 'Sidecar call timed out: get_messages') });
  assert.deepEqual(readChats(calls), [3, 2], 'nothing more is asked of an engine that is still at it');
  assert.deepEqual(indexedChats(index), [3], 'what was read before is kept');
  assert.equal(index.errors.message, SLOW_CONVERSATION);
  assert.equal(index.loadingTypes.has('message'), false);
  // Refused because the engine is stuck on something else: its own words, which say what to do
  const { index: refused, calls: asked } = await loadIndex({ ...THREE_CHATS, get_messages: failingOn(2, STILL_BUSY) });
  assert.deepEqual(readChats(asked), [3, 2]);
  assert.equal(refused.errors.message, STILL_BUSY);
  // Any other failure skips that one conversation only, as before
  const { index: other, calls: rest } = await loadIndex({ ...THREE_CHATS, get_messages: failingOn(2, 'disk I/O error') });
  assert.deepEqual(readChats(rest), [3, 2, 1]);
  assert.deepEqual(indexedChats(other), [1, 3]);
  assert.equal(other.errors.message, undefined);
});

test('WhatsApp chats are left out and stopped on the same way', async () => {
  const chats = { ...THREE_CHATS, list_whatsapp_chats: { conversations: [WA_RILEY, WA_FAMILY] } };
  const page = params => ({ messages: [waMsg(params.chat_id, local(2024, 3, 9), `in ${params.chat_id}`)], total: 1 });
  const waRead = calls => calls.filter(c => c.method === 'get_whatsapp_messages').map(c => c.params.chat_id);
  const waIndexed = index => index.entries.filter(e => e.type === 'whatsapp').length;

  const { index, calls } = await loadIndex({ ...chats, get_messages: oneEach, get_whatsapp_messages: page }, { message: [], whatsapp: [WA_RILEY.chat_id] });
  assert.deepEqual(waRead(calls), [WA_FAMILY.chat_id]);
  assert.equal(waIndexed(index), 1);
  assert.deepEqual(index.slowChats, { message: 0, whatsapp: 1 });

  const timedOut = params => {
    if (params.chat_id === WA_RILEY.chat_id) throw new Error('Sidecar call timed out: get_whatsapp_messages');
    return page(params);
  };
  const { index: stopped, calls: asked } = await loadIndex({ ...chats, get_messages: oneEach, get_whatsapp_messages: timedOut });
  assert.deepEqual(waRead(asked), [WA_RILEY.chat_id]);
  assert.equal(stopped.errors.whatsapp, SLOW_CHAT);
});

test('what the Timeline says about the ones left out', () => {
  assert.equal(slowChatsNote('message', 1), 'one conversation is left out of the Timeline and search, because reading it took too long before.');
  assert.equal(slowChatsNote('whatsapp', 2), '2 chats are left out of the Timeline and search, because reading them took too long before.');
});

// ── useYearCounts, useUpdates ────────────────────────────────────────────────
test("latestYear: this year if the backup has it, else the latest before it, ignoring a camera clock's future years", () => {
  assert.equal(latestYear([2019, 2020, 2026], 2026), 2026);
  assert.equal(latestYear([2019, 2020, 2024], 2026), 2024);
  assert.equal(latestYear([2019, 2026, 2031], 2026), 2026);
  assert.equal(latestYear([2016, 2031], 2026), 2016);
  assert.equal(latestYear([2031], 2026), 2031);
  assert.equal(latestYear([], 2026), null);
});

test('releaseNotesUrl points at the version\'s tag', () => {
  const releases = 'https://github.com/openextract/openextract/releases';
  assert.equal(releaseNotesUrl(releases, '0.10.1'), `${releases}/tag/v0.10.1`);
  assert.equal(releaseNotesUrl(releases, '1.0.0-beta.2'), `${releases}/tag/v1.0.0-beta.2`);
  assert.equal(releaseNotesUrl(releases), releases);
  assert.equal(releaseNotesUrl(releases, ''), releases);
});

rerunInTimeZones(import.meta.url);
