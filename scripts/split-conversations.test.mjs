// Tests for src/lib/splitConversations.ts and src/components/explore/SplitConversationNote:
// a person whose one-to-one messages sit in more than one Messages conversation (their
// number and their email; iMessage and SMS) gets a note under the open conversation's
// header saying how many more messages are in the others, with links to them and to
// People. Data is fictional.
// Run with: node --test scripts/split-conversations.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';

const split = loadTs('src/lib/splitConversations.ts');
const SplitConversationNote = loadTs('src/components/explore/SplitConversationNote.tsx').default;

let nextId = 1;
const chat = (o = {}) => ({
  chat_id: nextId++, chat_identifier: '+15555550100', display_name: 'Avery Quinn', service: 'iMessage',
  message_count: 10, last_message_date: '2026-11-01T10:00:00+00:00', last_message_preview: '', is_group: false, ...o,
});
const html = out => renderToStaticMarkup(out).replaceAll('&#x27;', "'");

test("the same person's number and email are two conversations of one person", () => {
  const number = chat();
  const email = chat({ chat_identifier: 'avery.quinn@example.com' });
  const friend = chat({ chat_identifier: '+15555550142', display_name: 'Jordan Lee' });
  const list = [friend, number, email];
  assert.deepEqual(split.otherConversations(list, number).map(c => c.chat_id), [email.chat_id]);
  assert.deepEqual(split.otherConversations(list, email).map(c => c.chat_id), [number.chat_id]);
  assert.deepEqual(split.otherConversations(list, friend), []);
});

test('iMessage and SMS for one number are two conversations of one person, with or without a name', () => {
  const imessage = chat();
  const sms = chat({ service: 'SMS' });
  assert.deepEqual(split.otherConversations([imessage, sms], imessage).map(c => c.chat_id), [sms.chat_id]);
  // No address-book name: each is named by its number, written however sms.db has it
  const a = chat({ display_name: '', chat_identifier: '+15555550177' });
  const b = chat({ display_name: '(555) 555-0177', chat_identifier: '+15555550177', service: 'RCS' });
  assert.deepEqual(split.otherConversations([a, b], a).map(c => c.chat_id), [b.chat_id]);
});

test('group conversations are never split this way, open or in the list', () => {
  const one = chat();
  const group = chat({ chat_identifier: 'chat123456789', is_group: true });
  assert.deepEqual(split.otherConversations([one, group], one), []);
  assert.deepEqual(split.otherConversations([one, group], group), []);
  assert.deepEqual(split.otherConversations([one], undefined), []);
  const nameless = chat({ display_name: '', chat_identifier: '' });
  assert.deepEqual(split.otherConversations([nameless, chat({ display_name: '', chat_identifier: '' })], nameless), []);
});

test("where the other conversation is: how its texts went, else the kind of address, else the address", () => {
  const number = chat();
  assert.equal(split.whereItIs(chat({ service: 'SMS' }), number), 'SMS');
  assert.equal(split.whereItIs(chat({ service: 'RCS' }), number), 'RCS');
  assert.equal(split.whereItIs(number, chat({ service: 'SMS' })), 'iMessage');
  assert.equal(split.whereItIs(chat({ chat_identifier: 'avery.quinn@example.com' }), number), 'email');
  assert.equal(split.whereItIs(number, chat({ chat_identifier: 'avery.quinn@example.com' })), 'phone number');
  assert.equal(split.whereItIs(chat({ chat_identifier: '+15555550199' }), number), '+1 555 555 0199');
  assert.equal(split.whereItIs(chat({ chat_identifier: 'aq@example.org' }), chat({ chat_identifier: 'avery.quinn@example.com' })),
    'aq@example.org');
});

test('the others are counted for the dates shown; one that fails to count is left out', async () => {
  const number = chat();
  const email = chat({ chat_identifier: 'avery.quinn@example.com' });
  const sms = chat({ service: 'SMS' });
  const broken = chat({ service: 'RCS' });
  const asked = [];
  const counted = await split.countOthers([email, sms, broken], number, async c => {
    asked.push(c.chat_id);
    if (c === broken) throw new Error('database is locked');
    return c === email ? 38 : 0;
  });
  assert.deepEqual(asked, [email.chat_id, sms.chat_id, broken.chat_id]);
  assert.deepEqual(counted.map(o => [o.chat.chat_id, o.where, o.messages]), [[email.chat_id, 'email', 38], [sms.chat_id, 'SMS', 0]]);
  assert.deepEqual(await split.countOthers([email], number, async () => NaN), []);
});

test('what the note says: one other conversation, several, the date filter, and nothing to say', () => {
  const email = { chat: chat(), where: 'email', messages: 38 };
  const sms = { chat: chat(), where: 'SMS', messages: 14 };
  const none = { chat: chat(), where: 'RCS', messages: 0 };
  assert.equal(split.splitNote('Avery Quinn', [email]), '38 more messages with Avery Quinn in another conversation (email)');
  assert.equal(split.splitNote('Avery Quinn', [{ ...sms, messages: 1 }]), '1 more message with Avery Quinn in another conversation (SMS)');
  assert.equal(split.splitNote('Avery Quinn', [email, sms, none]), '52 more messages with Avery Quinn in 2 other conversations');
  assert.equal(split.splitNote('Avery Quinn', [email, none], 'from Nov 3, 2026 on'),
    '38 more messages from Nov 3, 2026 on with Avery Quinn in another conversation (email)');
  assert.equal(split.splitNote('Avery Quinn', [none]), null);
  assert.equal(split.splitNote('Avery Quinn', []), null);
  assert.equal(split.splitNote('Avery Quinn', [{ ...email, messages: 1200 }]), '1,200 more messages with Avery Quinn in another conversation (email)');
  assert.equal(split.otherLabel(email), 'email · 38');
});

// The buttons in a rendered note, found by their text, so a test can click them.
function buttons(element, out = []) {
  if (!element || typeof element !== 'object') return out;
  if (Array.isArray(element)) { element.forEach(e => buttons(e, out)); return out; }
  if (element.type === 'button') out.push(element);
  buttons(element.props?.children, out);
  return out;
}
const textOf = el => (typeof el === 'string' || typeof el === 'number' ? String(el)
  : Array.isArray(el) ? el.map(textOf).join('') : el?.props ? textOf(el.props.children) : '');

test('the note under the header: the count, a link to the other conversation and one to People', () => {
  const email = { chat: chat(), where: 'email', messages: 38 };
  const opened = [];
  let people = 0;
  const props = { name: 'Avery Quinn', others: [email], onOpen: id => opened.push(id), onOpenPerson: () => { people += 1; } };
  const out = html(createElement(SplitConversationNote, props));
  assert.match(out, /role="note"/);
  assert.match(out, /38 more messages with Avery Quinn in another conversation \(email\)\./);
  assert.match(out, />Open that conversation</);
  assert.match(out, /Everything with Avery Quinn/);

  const [open, everything] = buttons(SplitConversationNote(props));
  open.props.onClick();
  everything.props.onClick();
  assert.deepEqual(opened, [email.chat.chat_id]);
  assert.equal(people, 1);
});

test('with several other conversations, each has its own link; with the date filter the count says so', () => {
  const email = { chat: chat(), where: 'email', messages: 38 };
  const sms = { chat: chat(), where: 'SMS', messages: 14 };
  const none = { chat: chat(), where: 'RCS', messages: 0 };
  const opened = [];
  const props = { name: 'Avery Quinn', others: [email, none, sms], since: 'from Nov 3, 2026 on', onOpen: id => opened.push(id) };
  const out = html(createElement(SplitConversationNote, props));
  assert.match(out, /52 more messages from Nov 3, 2026 on with Avery Quinn in 2 other conversations\./);
  assert.match(out, /aria-label="Open the other conversation \(email\), 38 messages"/);
  assert.doesNotMatch(out, /RCS/);
  // No People link without somewhere to open it
  assert.doesNotMatch(out, /Everything with/);
  const links = buttons(SplitConversationNote(props));
  assert.deepEqual(links.map(textOf), ['email · 38', 'SMS · 14']);
  links.forEach(b => b.props.onClick());
  assert.deepEqual(opened, [email.chat.chat_id, sms.chat.chat_id]);
});

test('no note at all when no other conversation has messages to count', () => {
  const none = { chat: chat(), where: 'SMS', messages: 0 };
  assert.equal(html(createElement(SplitConversationNote, { name: 'Avery Quinn', others: [none], onOpen: () => {} })), '');
  assert.equal(html(createElement(SplitConversationNote, { name: 'Avery Quinn', others: [], onOpen: () => {} })), '');
});

test('Messages says so; WhatsApp keeps one chat per person and has no note', () => {
  const { MESSAGES_SOURCE } = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  assert.equal(MESSAGES_SOURCE.splitConversations, true);
  assert.ok(!WHATSAPP_SOURCE.splitConversations);
});
