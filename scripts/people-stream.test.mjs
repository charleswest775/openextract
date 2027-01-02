// Tests for one person's page on People (src/components/people/stream.ts): the
// chips over everything between you, what each one shows, what an empty stream
// says, and the Timeline's pointer to someone named in its search. People are fictional.
// Run with: node --test scripts/people-stream.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const {
  carriesPictures, kindChips, streamTypes, nothingBetween, personNamed, picturesHold, picturesIn, countOf, saveChoices, savePersonHolds,
  savePersonLabel, savePersonTitle, whatsShown,
} = loadTs('src/components/people/stream.ts');

const zero = { message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0 };

test('the chips are Everything, then each kind between you, in order', () => {
  const chips = kindChips({ ...zero, message: 114, call: 1, photo: 7, note: 1 }, 'all');
  assert.deepEqual(chips.map(c => c.label), ['Everything · 116', '114 messages', '1 call', '7 photos', '1 shared note']);
  // Photos come inside their messages, so Everything doesn't count them again
  assert.equal(chips[0].kind, 'all');
  assert.equal(kindChips({ ...zero, message: 1234 }, 'all')[0].label, 'Everything · 1,234');
});

test('a kind the dates or search leave none of has no chip, unless it is the one picked', () => {
  assert.deepEqual(kindChips({ ...zero, message: 3 }, 'all').map(c => c.kind), ['all', 'message']);
  assert.deepEqual(kindChips({ ...zero, message: 3 }, 'voicemail').map(c => c.label), ['Everything · 3', '3 messages', '0 voicemails']);
  // Web visits are never between people
  assert.deepEqual(kindChips({ ...zero, browser: 9 }, 'all').map(c => c.label), ['Everything · 0']);
});

test('Everything shows every kind but photos on their own; Photos shows the messages that carry them', () => {
  assert.deepEqual([...streamTypes('all')].sort(), ['call', 'message', 'note', 'voicemail', 'whatsapp']);
  assert.deepEqual([...streamTypes('photo')], ['photo']);
  assert.deepEqual([...streamTypes('note')], ['note']);
});

test('the list says how many of each kind, singular or plural', () => {
  assert.equal(countOf('whatsapp', 1), '1 WhatsApp message');
  assert.equal(countOf('voicemail', 2), '2 voicemails');
  assert.equal(countOf('note', 3), '3 shared notes');
});

test('Save says what it saves: how many of the one kind shown, and only a mix is "everything" or "these"', () => {
  const mix = { ...zero, message: 114, call: 14, photo: 7, note: 1 };
  assert.equal(savePersonLabel(mix, 'all', false), 'Save everything');
  assert.equal(savePersonLabel(mix, 'message', true), 'Save 114 messages');
  assert.equal(savePersonLabel(mix, 'photo', true), 'Save 7 photos');
  assert.equal(savePersonLabel(mix, 'note', true), 'Save 1 shared note');
  assert.equal(savePersonLabel(mix, 'all', true), 'Save these');
  // Someone there are only messages with: that's what "everything" is (photos come inside them)
  assert.equal(savePersonLabel({ ...zero, message: 285, photo: 1 }, 'all', false), 'Save 285 messages');
  assert.equal(savePersonLabel({ ...zero, message: 12 }, 'all', true), 'Save 12 messages');
  // Web visits are never between people
  assert.equal(savePersonLabel({ ...zero, message: 3, browser: 9 }, 'all', false), 'Save 3 messages');
});

test('the Save window names it all, and says whether calls, photos and notes are in it', () => {
  const mix = { ...zero, message: 3876, call: 14, photo: 5, note: 1 };
  const n = (3876).toLocaleString();
  assert.equal(savePersonTitle('Theo', mix, 'all', false), 'Save everything with Theo');
  assert.equal(savePersonTitle('Theo', mix, 'all', true), `Save ${n} messages, 14 calls and 1 shared note with Theo`);
  assert.equal(savePersonTitle('Theo', mix, 'message', true), `Save ${n} messages with Theo`);
  assert.equal(whatsShown(mix, 'call'), '14 calls');
  assert.match(savePersonHolds(mix, 'all'), new RegExp(`^${n} messages, 14 calls and 1 shared note, in one file\\. Photos, `));
  assert.match(savePersonHolds(mix, 'message'), /^Only your messages, in one file\. The photos/);
  assert.match(savePersonHolds(mix, 'call'), /^Only your calls/);
  assert.match(savePersonHolds({ ...zero, message: 3, photo: 1 }, 'all'), /^Only your messages/);
});

// "Everything · 285" beside "285 messages", over a line saying "Only your messages": nothing to choose
test('the Save window offers a choice only when there are two kinds of thing with someone', () => {
  const kinds = (counts, picked = 'all') => saveChoices({ ...zero, ...counts }, picked).map(c => c.kind);
  assert.deepEqual(kinds({ message: 285 }), []);
  assert.deepEqual(kinds({ call: 3 }), []);
  // Photos come inside the messages, so they aren't a second kind; nor are web visits, or a chip with none left
  assert.deepEqual(kinds({ message: 285, photo: 12 }), []);
  assert.deepEqual(kinds({ message: 285, browser: 4 }), []);
  assert.deepEqual(kinds({ message: 285 }, 'voicemail'), []);
  assert.deepEqual(kinds({ message: 285, photo: 12 }, 'photo'), []);
  assert.deepEqual(kinds({ message: 285, whatsapp: 4 }), ['all', 'message', 'whatsapp']);
  assert.deepEqual(kinds({ message: 285, call: 1, photo: 12 }), ['all', 'message', 'call', 'photo']);
  assert.deepEqual(kinds({}), []);
  // What it says instead of the choices
  assert.equal(savePersonTitle('Theo', { ...zero, message: 285, photo: 12 }, 'all', false), 'Save 285 messages with Theo');
});

test('photos and videos only: from the chats shown, and it says which, and where a group\'s are', () => {
  const both = { ...zero, message: 114, whatsapp: 20, call: 3, photo: 7 };
  for (const kind of ['all', 'photo']) assert.deepEqual(picturesIn(both, kind), ['Messages', 'WhatsApp']);
  assert.deepEqual(picturesIn(both, 'message'), ['Messages']);
  assert.deepEqual(picturesIn(both, 'whatsapp'), ['WhatsApp']);
  assert.deepEqual(picturesIn({ ...zero, call: 3 }, 'all'), []);
  assert.deepEqual(['all', 'message', 'whatsapp', 'photo', 'call', 'voicemail', 'note'].filter(carriesPictures), ['all', 'message', 'whatsapp', 'photo']);
  const named = "Each file is named by who it's with, the date and who sent it.";
  assert.equal(picturesHold(['Messages', 'WhatsApp'], { group: false, narrowed: false }),
    `Every photo and video sent between you in Messages and WhatsApp, in one folder, without the messages. ${named} Photos sent in group chats are on each group's own page.`);
  assert.equal(picturesHold(['Messages'], { group: true, narrowed: true }),
    `Only the photos and videos sent in this group in Messages that fit the dates and search, in one folder, without the messages. ${named}`);
});

test('an empty stream says what left nothing', () => {
  assert.equal(nothingBetween('Karin', { kind: 'all', dates: true, within: '' }), 'Nothing with Karin in these dates');
  assert.equal(nothingBetween('Karin', { kind: 'all', dates: false, within: ' tent ' }), 'Nothing with Karin matches “tent”');
  assert.equal(nothingBetween('Karin', { kind: 'call', dates: true, within: 'tent' }), 'No calls with Karin in these dates match “tent”');
});

const person = (name, total, isGroup = false) => ({ name, total, isGroup, identifier: name, numbers: new Set(), ids: new Set() });
const PEOPLE = [person('Theo Navarro', 482), person('Climbing crew', 300, true), person('Karin Lindqvist', 114), person('Lucía Navarro', 41)];

test("a name in the Timeline's search points to that person, most in touch first", () => {
  assert.equal(personNamed(PEOPLE, 'karin')?.name, 'Karin Lindqvist');
  assert.equal(personNamed(PEOPLE, 'navarro')?.name, 'Theo Navarro');
  assert.equal(personNamed(PEOPLE, 'lucia')?.name, 'Lucía Navarro');
  // Groups, words that aren't anyone's name, and a single letter name no one
  assert.equal(personNamed(PEOPLE, 'climbing'), undefined);
  assert.equal(personNamed(PEOPLE, 'tent'), undefined);
  assert.equal(personNamed(PEOPLE, 'k'), undefined);
  assert.equal(personNamed(PEOPLE, 'karin tent'), undefined);
});
