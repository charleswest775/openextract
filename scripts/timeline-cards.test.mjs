// Tests for what the Timeline's cards (src/components/timeline/TimelineEntryCard.tsx) and the search results
// (src/components/search/SearchResults.tsx) say about a record: who wrote a text in a group, and which way a
// call went (src/lib/calls.ts, which Calls goes by too).
// Run with: node --test scripts/timeline-cards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const WHEN = '2026-04-07T17:30:00+00:00';
const words = markup => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&quot;/g, '"').replace(/&#x27;/g, "'");

// A text and a WhatsApp message as useTimeline's normalizers make them (fictional people, 555 numbers)
const text = (over = {}) => ({
  id: 'message:1', type: 'message', timestamp: WHEN, contactName: 'Cottonwood crew', contactIdentifier: 'chat812',
  message: { text: 'Please congratulate Maren', isFromMe: false, sender: 'Priya Raman', messageType: 'text', eventText: null, conversationName: 'Cottonwood crew', service: 'iMessage', chatId: 8, isGroup: true, ...over },
});
const whatsapp = (over = {}) => ({
  id: 'whatsapp:1', type: 'whatsapp', timestamp: WHEN, contactName: 'Family', contactIdentifier: '120363000000000001@g.us',
  whatsapp: { text: 'Running late', isFromMe: false, sender: 'Ana', messageType: 'text', eventText: null, attachmentLabel: null, conversationName: 'Family', chatId: 30, chatType: 'group', isGroup: true, sort: 1, call: null, ...over },
});

/** What the Timeline's card says for an entry, then what the search results say of that and as many more as `entries` has. */
function shown(t, entry, entries = [entry]) {
  t.after(fakeBridge({}).restore);
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const stubs = { '../voicemail/AmrPlayer': { __esModule: true, default: () => null } }; // it needs a browser to load
  const Card = loadTs('src/components/timeline/TimelineEntryCard.tsx', { stubs }).default;
  const SearchResults = loadTs('src/components/search/SearchResults.tsx', { stubs }).default;
  const ctx = { index: { entries: [], addressBook: [], events: [], albums: [], unread: [], errors: {}, loading: false, loadingTypes: new Set() }, data: [], overview: null, notInBackup: null, openTab() {}, openSettings() {} };
  const timeline = { filteredEntries: entries, totalFiltered: entries.length, loading: false, loadingTypes: new Set(), errors: {}, counts: {}, filters: { searchQuery: 'zzz' } };
  return [
    words(renderToStaticMarkup(createElement(Card, { entry, udid: 'u1' }))),
    words(renderToStaticMarkup(createElement(SearchResults, { ctx, timeline, query: 'zzz', keyRef: { current: null } }))),
  ];
}

test('a text in a group says who wrote it, as a WhatsApp message in a group does', t => {
  // The card said only "Cottonwood crew", and so did the line in the results
  const [card, result] = shown(t, text());
  assert.ok(card.includes('|Priya Raman → Cottonwood crew|Please congratulate Maren|'), card);
  assert.ok(result.includes('|Cottonwood crew|Priya Raman: Please congratulate Maren|'), result);
  const [waCard, waResult] = shown(t, whatsapp());
  assert.ok(waCard.includes('|Ana → Family|Running late|'), waCard);
  assert.ok(waResult.includes('|Family|Ana: Running late|'), waResult);
});

test("a text of yours, one with a single person and a change to the group don't name a sender", t => {
  assert.ok(shown(t, text({ isFromMe: true, sender: 'me' }))[0].includes('|Me → Cottonwood crew|'));
  assert.ok(shown(t, text({ isGroup: false, conversationName: 'Priya Raman' }))[0].includes('|Priya Raman|Please'));
  for (const isFromMe of [true, false]) {
    const [card, result] = shown(t, text({ text: null, messageType: 'group_renamed', eventText: 'The conversation was named "Crew"', isFromMe }));
    assert.ok(card.includes('|Cottonwood crew|The conversation was named "Crew"|'), card);
    assert.ok(result.includes('|Cottonwood crew|The conversation was named "Crew"|'), result);
  }
});

test("a picture in a group says whose it is, and that it's a picture, where there are no words", t => {
  const photo = { attachment_id: 1, filename: 'a/IMG_4127.HEIC', mime_type: 'image/heic', transfer_name: 'IMG_4127.HEIC' };
  assert.ok(shown(t, text({ text: null, messageType: 'attachment', attachments: [photo] }))[1].includes('|Cottonwood crew|Priya Raman: Photo|'));
});

test('a call you made that nobody answered says so, and not in red', t => {
  const call = (direction, status, duration = 0) => ({ id: 'call:1', type: 'call', timestamp: WHEN, contactName: 'Greg Lindqvist', contactIdentifier: '+14065550109', call: { direction, status, duration, app: 'Phone' } });
  const say = (...c) => shown(t, call(...c));
  // The card said "Outgoing · Missed" and the line in the results "Missed call", as if Greg had rung
  const [card, result] = say('outgoing', 'missed');
  assert.ok(card.includes('|Outgoing · Not answered|'), card);
  assert.ok(result.includes('|Greg Lindqvist|Outgoing call, not answered|'), result);
  assert.ok(say('incoming', 'missed')[0].includes('|Incoming · Missed|'));
  // A missed call's length is its voicemail's
  assert.ok(say('incoming', 'missed', 26)[1].includes('|Greg Lindqvist|Missed call|'));
  assert.ok(say('outgoing', 'answered', 125)[1].includes('|Outgoing call · 2:05|'));
  // Red is for the ones that were missed: theirs to you
  const Card = loadTs('src/components/timeline/TimelineEntryCard.tsx', { stubs: { '../voicemail/AmrPlayer': { __esModule: true, default: () => null } } }).default;
  const red = entry => /var\(--error\)/.test(renderToStaticMarkup(createElement(Card, { entry, udid: 'u1' })));
  assert.deepEqual([red(call('incoming', 'missed')), red(call('outgoing', 'missed')), red(call('incoming', 'answered'))], [true, false, false]);
  const waCall = (direction, outcome) => whatsapp({ text: null, messageType: 'call', eventText: 'a call', call: { outcome, direction, isVideo: false, duration: null } });
  assert.deepEqual([red(waCall('incoming', 'missed')), red(waCall('outgoing', 'missed'))], [true, false]);
});

test('"Show all" counts each kind in the words the saves use', t => {
  // It said "Show all 9 voicemail" and "Show all 357 web history"
  const six = entry => Array.from({ length: 6 }, (_, i) => ({ ...entry, id: `${entry.type}:${i}` }));
  const all = entry => shown(t, entry, six(entry))[1].match(/\|(Show all [^|]+)\|/)?.[1];
  const base = { timestamp: WHEN, contactName: 'Greg Lindqvist', contactIdentifier: '+14065550109' };
  assert.equal(all({ ...base, type: 'voicemail', voicemail: { voicemailId: 1, duration: 20, transcript: 'Call me', phoneNumber: '+14065550109' } }), 'Show all 6 voicemails');
  assert.equal(all({ ...base, type: 'browser', browser: { url: 'https://example.com', title: 'Example', domain: 'example.com', browserName: 'safari' } }), 'Show all 6 page visits');
  assert.equal(all({ ...base, type: 'photo', photo: { filename: 'IMG_1.MOV', fileHash: 'x', kind: 'video', width: 1, height: 1, duration: 3 } }), 'Show all 6 photos and videos');
  assert.equal(all(text()), 'Show all 6 messages');
  assert.equal(all(whatsapp()), 'Show all 6 WhatsApp messages');
});

/** Noon on a day of 2026 on this computer's clock: noon in London is the next day already in Auckland. */
const noon = (month, day) => new Date(2026, month - 1, day, 12).toISOString();

test("a note found by a search says which of its dates that is, and the iPhone's folder it's in", t => {
  // It said "Note · Apr 19, 2026" here and "Jun 2, 2026" in Notes, and neither said which was which
  const note = (timestamp, over) => ({ id: 'note:1', type: 'note', timestamp, contactName: null, contactIdentifier: null,
    note: { noteId: 1, title: 'Oven', bodyPreview: 'Loud fan', body: 'Loud fan', created: timestamp, modified: noon(6, 2), ...over } });
  const [card, result] = shown(t, note(noon(4, 19)));
  assert.ok(result.includes('|Oven|Loud fan|Created Apr 19, 2026|'), result);
  assert.ok(card.includes('|Modified: Jun 2, 2026|'), card);
  assert.ok(shown(t, note(noon(6, 2), { created: '' }))[1].includes('|Loud fan|Edited Jun 2, 2026|'));
  const inFolder = shown(t, note(noon(4, 19), { folder: 'House' }));
  assert.ok(inFolder[1].includes('|Created Apr 19, 2026 · House|'), inFolder[1]);
  assert.ok(inFolder[0].includes('|Modified: Jun 2, 2026 · House|'), inFolder[0]);
  const { matchesTerms, parseQuery, searchText } = loadTs('src/lib/search.ts');
  assert.ok(matchesTerms(searchText(note('', { folder: 'House' })), parseQuery('house')));
});
