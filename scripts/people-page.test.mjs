// People while the backup is still being read (src/components/people/PeopleView.tsx and peopleIn in gather.ts):
// nobody's count is ever only what's been read so far. Who there is, and how much with each, comes from the
// lists of chats; the page of the person who is open waits for the whole of their chats, which are read first;
// and Save goes by that person, not by the whole backup. Data is fictional.
// A search there also finds the saved cards of people you were never in touch with.
// Run with: node --test scripts/people-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const { gatherPeople, peopleIn } = loadTs('src/components/people/gather.ts');
const { buildContactOptions, buildIdentifierGroupMap } = loadTs('src/lib/people.ts');

const at = n => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString().replace('Z', '+00:00');
const MARCUS = { name: 'Marcus Tillery', id: '+15035550142', chat: 7 };
const PRI = { name: 'Pri Raman', id: '+15035550177', chat: 9 };
const texts = (who, count, from = 0) => Array.from({ length: count }, (_, i) => ({
  id: `message:${who.chat * 100_000 + i}`, type: 'message', timestamp: at(from + i), contactName: who.name, contactIdentifier: who.id,
  message: { text: `text ${i}`, isFromMe: i % 2 === 0, sender: who.id, messageType: 'text', conversationName: who.name, service: 'iMessage', chatId: who.chat, isGroup: false },
}));
const calls = (who, count) => Array.from({ length: count }, (_, i) => ({
  id: `call:${who.chat * 1000 + i}`, type: 'call', timestamp: at(5000 + i), contactName: who.name, contactIdentifier: who.id,
  call: { direction: 'incoming', status: 'answered', duration: 60, app: 'com.apple.Telephony' },
}));
/** The chat as the index has it before it's read: its last message's date, and how many there are. */
const notRead = (who, count, from = 0) => ({ count, entry: { ...texts(who, 1, from + count - 1)[0], id: `message:-${who.chat}` } });

const newest = entries => [...entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
function index(entries, { unread = [], loading = [], errors = {}, addressBook = [] } = {}) {
  const loadingTypes = new Set(loading);
  const counts = { message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0 };
  for (const e of entries) counts[e.type]++;
  const asked = [];
  return {
    entries: newest(entries), contacts: buildContactOptions(entries), addressBook, identifierGroupMap: buildIdentifierGroupMap(addressBook ?? []), counts,
    loading: loadingTypes.size > 0, loadingTypes, errors, messageCap: null, whatsappCap: null, slowChats: { message: 0, whatsapp: 0 },
    unread, asked, readFirst: chats => asked.push(chats.map(c => c.entry.message.chatId)), loadAllMessages: async () => {}, loadDay() {}, refresh() {},
  };
}

test("a chat that isn't read yet counts whole, so reading it changes nothing", () => {
  const everything = [...texts(MARCUS, 900), ...calls(MARCUS, 12), ...texts(PRI, 40, 2000)];
  const final = gatherPeople(newest(everything));
  const facts = people => people.map(({ unread, ...p }) => p);
  const early = gatherPeople(newest(calls(MARCUS, 12)), [], [notRead(PRI, 40, 2000), notRead(MARCUS, 900)]);
  assert.deepEqual(facts(early), facts(final));
  assert.deepEqual(early.map(p => [p.name, p.total, p.unread?.length]), [['Marcus Tillery', 912, 1], ['Pri Raman', 40, 1]]);
  // A day of it read ahead for the Timeline is part of the count, not more
  const withADay = gatherPeople(newest([...calls(MARCUS, 12), ...texts(MARCUS, 900).slice(0, 30)]), [], [notRead(PRI, 40, 2000), notRead(MARCUS, 900)]);
  assert.deepEqual(facts(withADay), facts(final));
  // One with nothing but reactions in it is with no one, as when it's read
  assert.equal(gatherPeople([], [], [notRead(PRI, 0)]).length, 0);
});

test("who there is isn't said until every list they come from is in", () => {
  const entries = calls(MARCUS, 3), chats = { unread: [notRead(MARCUS, 900)] };
  assert.equal(peopleIn(index(entries, { ...chats, unread: null, loading: ['message'] })), null);
  assert.equal(peopleIn(index([], { ...chats, loading: ['message', 'call'] })), null);
  assert.equal(peopleIn(index(entries, { ...chats, loading: ['message', 'voicemail'] })), null);
  assert.equal(peopleIn(index(entries, { ...chats, addressBook: null })), null);
  assert.deepEqual(peopleIn(index(entries, { ...chats, loading: ['message', 'photo', 'note'] })).map(p => p.total), [903]);
});

/** The People screen; `show(index)` draws it until nothing changes and gives its words and its Save button. */
function screen(t) {
  const bridge = fakeBridge({});
  window.openextract.platform = 'darwin';
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const PeopleView = loadTs('src/components/people/PeopleView.tsx', { stubs: { react: { ...R, useDeferredValue: v => v }, 'benz-amr-recorder': {} } }).default;
  const props = { ctx: { udid: 'u1', openTab() {} }, query: '' };
  const render = mount(PeopleView, props);
  const show = idx => {
    props.ctx = { ...props.ctx, index: idx };
    render(); render();
    const html = renderToStaticMarkup(render());
    const words = html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&#x27;/g, "'");
    const save = html.match(/<button[^>]*hearth-primary-btn[^>]*>[\s\S]*?<\/button>/)[0];
    return { words, page: words.slice(words.indexOf('Everything between you and')), save: save.replace(/<[^>]+>/g, '').trim(), grey: /<button[^>]* disabled/.test(save) };
  };
  return Object.assign(show, {
    /** Presses what's found in the screen. */
    press(match) { find(render(), match).props.onClick(); render(); render(); },
    /** Presses a chip over the page. */
    pick(kind) { find(render(), el => el.props?.chips && el.props.label === 'Show').props.onPick(kind); render(); render(); },
    html: () => renderToStaticMarkup(render()),
    set(more) { Object.assign(props, more); render(); },
    /** What a screen reader says by itself, a moment later. */
    async said() {
      render(); render();
      await new Promise(r => setTimeout(r, 450));
      return find(render(), el => el.props?.role === 'status' && el.props.className === 'sr-only').props.children;
    },
  });
}
const person = name => el => el.props?.['data-list-row'] !== undefined && JSON.stringify(el.props.children).includes(name);

test("Marcus isn't someone with 639 calls while his messages are being read", t => {
  const show = screen(t);
  const waiting = index([...calls(MARCUS, 639)], { unread: [notRead(MARCUS, 34_678), notRead(PRI, 40)], loading: ['message', 'photo'] });
  const before = show(waiting);
  assert.match(before.words, /\|Marcus Tillery\|34,678 messages · 639 calls\|/);
  assert.match(before.words, /\|Pri Raman\|40 messages\|/);
  // His page says nothing yet, and what's unread of his is asked for first
  assert.doesNotMatch(before.page, /639|Everything ·|That's all/);
  assert.deepEqual([before.save, before.grey], ['Save', true]);
  assert.deepEqual(waiting.asked, [[7]]);
});

test("once his chats are there his page is whole and can be saved, whatever else is still being read", t => {
  const show = screen(t);
  const { page, save, grey } = show(index([...texts(MARCUS, 900), ...calls(MARCUS, 12)], { unread: [notRead(PRI, 40)], loading: ['message', 'photo', 'browser'] }));
  assert.match(page, /\|Everything · 912\|/);
  assert.match(page, /\|900 messages\|/);
  assert.match(page, /\|12 calls\|/);
  assert.deepEqual([save, grey], ['Save everything', false]);
});

test("when the chats couldn't all be read, People says so, and shows what there is", t => {
  const show = screen(t);
  const words = "Reading one conversation took too long, so the rest weren't read.";
  const { words: all, page, grey } = show(index(calls(MARCUS, 12), { unread: [notRead(MARCUS, 900)], errors: { message: words } }));
  assert.ok(all.includes(`|Messages: ${words}`), all);
  assert.match(all, /\|Marcus Tillery\|900 messages · 12 calls\|/);
  assert.match(page, /\|Everything · 12\|/);
  assert.equal(grey, false);
});

test('several kinds that could not be read are named in one line', t => {
  const damaged = 'could not be read.';
  const { words: all } = screen(t)({ ...index(calls(MARCUS, 12), { errors: { message: damaged, note: damaged } }), addressBookProblem: damaged });
  assert.ok(all.includes('|Not everything could be read: Messages, Notes, Address book. |Report this problem|'), all);
  const one = screen(t)({ ...index(calls(MARCUS, 12)), addressBookProblem: damaged }).words;
  assert.ok(one.includes(`|Address book: ${damaged} |Report this problem|`), one);
});

test("the Timeline's chips have no number either until their kind is read", () => {
  const Chips = loadTs('src/components/timeline/TimelineTypeChips.tsx').default;
  const { counts, loadingTypes } = index([...texts(MARCUS, 900), ...calls(MARCUS, 12)], { unread: [notRead(PRI, 40)], loading: ['message', 'photo'] });
  const words = loading => renderToStaticMarkup(createElement(Chips, { active: new Set(['message', 'call']), counts, loading, onToggle() {} })).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  assert.equal(words(loadingTypes), '|Messages|Calls|12|');
  assert.equal(words(new Set()), '|Messages|900|Calls|12|');
});

test("a screen reader says whose page opened and what's on it, and how many a search leaves", async t => {
  // Pressing someone said only the same button again: their page stands after everyone else in the list
  const show = screen(t);
  show(index([...texts(MARCUS, 9), ...calls(MARCUS, 2), ...calls(PRI, 3)]));
  assert.equal(await show.said(), '2 people. Marcus Tillery, 9 messages and 2 calls');
  show.press(person('Pri Raman'));
  assert.equal(await show.said(), 'Pri Raman, 3 calls');
  show.press(person('Marcus Tillery'));
  assert.equal(await show.said(), 'Marcus Tillery, 9 messages and 2 calls');
  show.pick('call');
  assert.equal(await show.said(), 'Marcus Tillery, 2 calls');
  show.set({ query: 'pri' });
  assert.equal(await show.said(), '1 of 2 people that match “pri”', 'his page is still the one that is open');
  show.set({ query: 'zebra' });
  assert.equal(await show.said(), 'No one matches "zebra"');
  show.set({ query: '' });
  assert.equal(await show.said(), '2 people');
  // The end of the list was said too, without the name
  assert.match(show.html(), /That&#x27;s all 2 calls/);
  assert.doesNotMatch(show.html(), /aria-live/);
});

test("nothing is said of someone whose messages are still being read, until all of it is there", async t => {
  const show = screen(t), marcus = calls(MARCUS, 2);
  show(index([...marcus, ...calls(PRI, 3)], { unread: [notRead(MARCUS, 900)], loading: ['message', 'photo'] }));
  assert.equal(await show.said(), '2 people');
  show.press(person('Pri Raman'));
  assert.equal(await show.said(), 'Pri Raman, 3 calls');
  show.press(person('Marcus Tillery'));
  assert.equal(await show.said(), 'Pri Raman, 3 calls');
  show(index([...texts(MARCUS, 900), ...marcus, ...calls(PRI, 3)]));
  assert.equal(await show.said(), 'Marcus Tillery, 900 messages and 2 calls');
});

const card = (id, display_name, over = {}) => ({ id, first_name: '', last_name: '', display_name, organization: '', phones: [], emails: [], note: '', ...over });

test("a search finds the saved cards too, of people you were never in touch with, and a click opens the card", async t => {
  // People typed a friend's name, read "No one matches" and gave up, though his card was in the address book
  const show = screen(t), opened = [];
  const addressBook = [
    card(1, '+48 600 555 012', { phones: ['+48 600 555 012'], emails: ['lukasz@example.com'] }),
    card(2, 'Łukasz Wrona', { organization: 'Tillery Boats', phones: ['+48 600 555 013'] }),
    card(3, 'Marcus Tillery', { organization: 'Ferry Lane Bakery', phones: [MARCUS.id] }),
    card(4, 'Ana Prado', { phones: ['+15035550199'] }),
  ];
  const idx = index([...texts(MARCUS, 9), ...calls(PRI, 3)], { addressBook });
  const list = query => {
    show.set({ query });
    const words = show.html().replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    return words.slice(words.indexOf('|', words.indexOf('shared notes')), words.search(/Everything between you and|Pick someone/));
  };
  show(idx);
  show.set({ ctx: { udid: 'u1', index: idx, openTab: (...to) => opened.push(to) } });
  // No search: only who you were in touch with, and no line about where the cards are
  assert.match(list(''), /^\|Marcus Tillery\|9 messages\|Pri Raman\|3 calls\|$/);
  assert.ok(!show.html().includes('Saved cards'));
  // Nobody found: the cards, one without a name after the others, and not "No one matches"
  assert.match(list('lukasz'), /^\|Address book\|Łukasz\| Wrona\|Tillery Boats · \+48 600 555 013\|\+48 600 555 012\|lukasz\|@example\.com\|$/);
  assert.equal(await show.said(), '0 of 2 people and 2 saved cards that match “lukasz”');
  show.press(person('Łukasz Wrona'));
  assert.deepEqual(opened, [['contacts', { contactId: 2 }]]);
  // Fewer than are in the address book: the cards come under who was found, and no one is there twice
  assert.match(list('tillery'), /^\|Marcus \|Tillery\|9 messages\|Address book\|Łukasz Wrona\|Tillery\| Boats/);
  // What only the card of someone you were in touch with says finds them
  assert.match(list('bakery'), /^\|Marcus Tillery\|9 messages\|$/);
  assert.match(await show.said(), /^1 of 2 people that match “bakery”/);
  assert.match(list('zebra'), /^\|No one matches &quot;zebra&quot;\|$/);
});

test('of thousands of saved cards a search finds, only the first are drawn', t => {
  const show = screen(t);
  const addressBook = Array.from({ length: 2000 }, (_, i) => card(i + 1, `Ana ${i}`, { phones: [`+1503556${String(i).padStart(4, '0')}`] }));
  show(index(calls(PRI, 3), { addressBook }));
  show.set({ query: 'ana' });
  assert.equal(show.html().match(/data-list-row/g).length, 150);
});
