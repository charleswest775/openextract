// Tests for dates and searches on the chat screens, in Messages and WhatsApp (MessageExplorer.tsx): what the two
// Save buttons take and say, how many messages there are in all, and what the calendar over a chat does.
// People took "Save all" beside "Save 62 messages" for the 16 conversations listed, and got the open one, whole.
// The same in the real app: scripts/e2e/suites/exports.mjs, search-save.mjs and go-to-date.mjs.
// Run with: node --test scripts/chat-list.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';
import { enUS } from './test-helpers/time-zones.mjs';

const { inDates } = loadTs('src/lib/chatDates.ts');
const at = (day, n = 0) => new Date(new Date(`${day}T12:00`).getTime() + n * 60_000).toISOString();

/** Ana: 3 on Aug 1, 2 on Aug 20, 1 in September. The hikers (a group): 4 on Aug 1. Ben: 5 in July. */
const SENT = {
  1: [at('2026-08-01'), at('2026-08-01', 1), at('2026-08-01', 2), at('2026-08-20'), at('2026-08-20', 1), at('2026-09-03')],
  2: [0, 1, 2, 3].map(n => at('2026-08-01', n)),
  3: [0, 1, 2, 3, 4].map(n => at('2026-07-04', n)),
};
const NAMES = { 1: 'Ana', 2: 'Hikers', 3: 'Ben' };
const chats = Object.keys(SENT).map(Number).map(chat_id => ({
  chat_id, chat_identifier: `+1503555010${chat_id}`, display_name: NAMES[chat_id], service: chat_id === 3 ? 'SMS' : 'iMessage', message_count: SENT[chat_id].length,
  last_message_date: SENT[chat_id].at(-1), last_message_preview: '', is_group: chat_id === 2, ...(chat_id === 2 && { chat_type: 'group' }),
}));
const messagesOf = id => SENT[id].map((date, i) => ({ message_id: id * 100 + i, text: `${NAMES[id]} ${i}`, date, is_from_me: false, sender: 'x', message_type: 'text', has_attachments: false, is_reaction: false }));

/** Messages or WhatsApp with those chats, answered as the engine does. */
async function screen(t, { whatsapp = false, media = [], props = {} } = {}) {
  const engine = { answer: () => undefined, asked: [] };
  const bridge = fakeBridge({ call: async (method, params) => {
    engine.asked.push([method, params]);
    const own = await engine.answer(method, params);
    if (own) return own;
    const data = body => ({ success: true, data: body });
    const from = id => messagesOf(id).filter(m => inDates(m.date, params));
    if (method === 'list_chat_media') return data({ items: media });
    if (/^list_/.test(method)) return data({ conversations: chats });
    if (/^count_/.test(method)) return data({ counts: Object.fromEntries(params.chat_ids.map(id => [id, from(id).length])) });
    if (/_offset$/.test(method)) return data({ offset: SENT[params.chat_id].length - 1 - (params.message_id % 100), found: true });
    const all = from(params.chat_id), end = all.length - params.offset, start = Math.max(0, end - params.limit);
    return data({ messages: all.slice(start, end), total: all.length, next_offset: params.offset + end - start });
  } });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const { default: MessageExplorer, MESSAGES_SOURCE } = loadTs('src/components/explore/MessageExplorer.tsx', { stubs: { react: { ...R, useContext: () => () => {} } } });
  const source = whatsapp ? loadTs('src/components/explore/WhatsAppExplorer.tsx').WHATSAPP_SOURCE : MESSAGES_SOURCE;
  const index = { entries: [], loading: false, loadingTypes: new Set(), errors: {}, slowChats: { message: 0, whatsapp: 0 }, whatsappCap: null };
  const given = { udid: `u${Math.random()}`, index, query: '', source, ...props };
  const render = mount(MessageExplorer, given);
  const done = async () => { for (let i = 0; i < 8; i++) { await settle(); render(); } return render(); };
  const el = test => find(render(), test);
  const header = () => el(e => e.type?.name === 'PageHeader').props;
  await done();
  return {
    engine, given, done, el, header,
    press: words => el(e => e.type === 'button' && textOf(e).startsWith(words)).props.onClick(),
    open: id => el(e => e.key === String(id) && 'data-list-row' in e.props).props.onClick(),
    row: id => textOf(el(e => e.key === String(id) && 'data-list-row' in e.props)),
    /** Dates under Filter, whether or not that's open. */
    async filter(from, to) {
      if (!el(e => e.props?.onChange && e.props.stacked)) el(e => e.type === 'button' && textOf(e).startsWith('Filter')).props.onClick();
      el(e => e.props?.onChange && e.props.stacked).props.onChange({ from, to });
      await done();
    },
    /** The Save buttons as they read, left to right, and the one for the chats listed. */
    buttons() {
      const actions = header().actions;
      const beside = find(actions, e => e.type?.name === 'SaveButton');
      const words = el => (Array.isArray(el) ? el.map(words).join('') : el?.props ? words(el.props.children) : el ?? '');
      const { opening = true, narrowed, what, disabled, label, allLabel = 'Save all' } = find(actions, e => e.type?.name === 'SaveButtons').props;
      return [beside && words(beside.props.label), opening && narrowed && allLabel, what && (!opening || narrowed) && !disabled ? `Save ${what}` : label].filter(Boolean);
    },
    beside: () => find(header().actions, e => e.type?.name === 'SaveButton').props,
    window: () => el(e => e.type?.name === 'ChatSaveDialog')?.props,
    calendar: () => el(e => e.type?.name === 'GoToDate').props,
    thread: () => el(e => e.props?.onEnd).props,
    over: () => textOf(el(e => e.props?.['data-chat-count'] !== undefined)),
  };
}

/** The shared index with what a search finds: these messages say "soup". */
const soup = (whatsapp, ids) => ids.map(id => {
  const chatId = Math.floor(id / 100), type = whatsapp ? 'whatsapp' : 'message';
  return { id: `${type}:${id}`, type, timestamp: SENT[chatId][id % 100], [type]: { chatId, text: 'soup', sort: id } };
}).sort((a, z) => (a.timestamp < z.timestamp ? 1 : -1));

for (const whatsapp of [false, true]) {
  const where = whatsapp ? 'WhatsApp' : 'Messages';
  const noun = whatsapp ? 'chat' : 'conversation';

  test(`${where}: with dates on, the second button saves every ${noun} listed, from those dates, and the heading says how many messages`, async t => {
    const s = await screen(t, { whatsapp });
    assert.deepEqual([s.buttons(), s.header().count], [[`Save ${noun}`], `3 ${noun}s`], 'as it opens: one button');

    await s.filter('2026-08-01', '2026-08-31');
    assert.deepEqual([s.buttons(), s.header().count], [[`Save 2 ${noun}s`, 'Save 5 messages'], '9 messages']);
    s.beside().onClick();
    await s.done();
    const { chats: saved, start, title, found } = s.window();
    assert.deepEqual([saved.map(c => c.chat_id), start, title, found], [[1, 2], { from: '2026-08-01', to: '2026-08-31' }, `Save 2 ${noun}s`, null]);
    s.window().onCancel();

    // All of a chat is from the dates: its button says how many all the same
    s.open(2);
    await s.done();
    assert.deepEqual(s.buttons(), [`Save 2 ${noun}s`, 'Save 4 messages']);

    // Only one chat has any: the second button would save the same
    await s.filter('2026-08-20', '2026-08-20');
    assert.deepEqual([s.buttons(), s.header().count], [['Save 2 messages'], '2 messages']);
    await s.filter('2026-08-25', '2026-08-25');
    assert.equal(s.header().count, '0 messages');
    await s.filter('', '');
    assert.deepEqual([s.buttons(), s.header().count], [[`Save ${noun}`], `3 ${noun}s`]);
  });

  test(`${where}: until the messages from the dates are counted there is no number, and no button for them`, async t => {
    const s = await screen(t, { whatsapp });
    let count;
    s.engine.answer = method => (/^count_/.test(method) ? new Promise(r => { count = () => r(undefined); }) : undefined);
    await s.filter('2026-08-01', '2026-08-31');
    assert.deepEqual([s.buttons(), !!s.header().count], [['Save 5 messages'], false]);
    count();
    await s.done();
    assert.deepEqual([s.buttons(), s.header().count], [[`Save 2 ${noun}s`, 'Save 5 messages'], '9 messages']);

    // They can't be: the list goes by each one's last date, and can be saved
    s.engine.answer = method => (/^count_/.test(method) ? { success: false, error: 'disk I/O error' } : undefined);
    await s.filter('2026-08-01', '2026-08-30');
    assert.deepEqual([s.buttons(), !!s.header().count], [[`Save 2 ${noun}s`, 'Save 5 messages'], false]);
  });

  test(`${where}: with a search on, the second button saves what matches in every ${noun}`, async t => {
    const s = await screen(t, { whatsapp });
    s.given.index = { ...s.given.index, entries: soup(whatsapp, [100, 103, 201]) };
    s.given.query = 'soup';
    await s.done();
    assert.deepEqual(s.buttons(), [`Save 3 messages from 2 ${noun}s`, 'Save 2 messages']);
    s.beside().onClick();
    await s.done();
    const { query, matches } = s.window().found;
    assert.deepEqual([s.window().chats.map(c => c.chat_id), query, ...[1, 2].map(id => matches.get(id).map(m => m.id))], [[1, 2], 'soup', [100, 103], [201]]);
    s.window().onCancel();

    // With dates too: what matches from them
    await s.filter('2026-08-01', '2026-08-10');
    assert.deepEqual(s.buttons(), [`Save 2 messages from 2 ${noun}s`, 'Save 1 message']);
    await s.filter('', '');

    // Ticked: one button, for what matches in those
    s.press('Select');
    await s.done();
    for (const id of [1, 2]) s.open(id);
    await s.done();
    assert.deepEqual(s.buttons(), [`Save 3 messages from 2 ${noun}s`]);
    s.given.query = '';
    await s.done();
    assert.deepEqual(s.buttons(), [`Save 2 ${noun}s`], 'without the search: those, whole');
    s.press('Done');

    // Only the open one has a match, or it was found by its name: one button
    Object.assign(s.given, { query: 'soup', index: { ...s.given.index, entries: soup(whatsapp, [100]) } });
    await s.done();
    assert.deepEqual(s.buttons(), ['Save 1 message']);
    Object.assign(s.given, { query: 'ana', index: { ...s.given.index, entries: soup(whatsapp, [100, 201]).map(e => ({ ...e, [e.type]: { ...e[e.type], text: 'ana' } })) } });
    await s.done();
    assert.deepEqual(s.buttons(), [`Save ${noun}`]);

    // Others are still being read: not before all that match are known
    Object.assign(s.given, { query: 'soup', index: { ...s.given.index, entries: soup(whatsapp, [100, 201]), loadingTypes: new Set([whatsapp ? 'whatsapp' : 'message']) } });
    await s.done();
    assert.deepEqual(s.buttons(), ['Save 1 message']);
  });

  test(`${where}: over Media, Save all is only on the list it opens with`, async t => {
    const file = (id, name, mime_type) => ({ message_id: id, date: at('2026-08-01'), is_from_me: false, sender: 'Ana', message_type: 'attachment', attachment: { attachment_id: id, filename: name, transfer_name: name, mime_type, available: true } });
    const s = await screen(t, { whatsapp, media: [file(1, 'a.jpg', 'image/jpeg'), file(2, 'b.pdf', 'application/pdf')] });
    s.press('Media');
    await s.done();
    const all = `Save from all ${noun}s`;
    assert.deepEqual(s.buttons(), [all, 'Save all', 'Save 1 photo']);
    s.el(e => e.type?.name === 'ChatMediaView').props.onKind('documents');
    await s.done();
    assert.deepEqual(s.buttons(), [all, 'Save 1 document']);
    s.el(e => e.type?.name === 'ChatMediaView').props.onKind('photos');
    await s.filter('2026-08-01', '2026-08-31');
    assert.deepEqual(s.buttons(), [all, 'Save 1 photo']);
  });

  test(`${where}: files ticked in Media are the one thing Save takes, until another kind, other dates or another chat`, async t => {
    const file = (id, available = true) => ({ message_id: id, date: at('2026-08-01'), is_from_me: false, sender: 'Ana', message_type: 'attachment', attachment: { attachment_id: id, filename: `${id}.jpg`, transfer_name: `${id}.jpg`, mime_type: 'image/jpeg', available } });
    const pdf = file(9);
    Object.assign(pdf.attachment, { filename: 'b.pdf', transfer_name: 'b.pdf', mime_type: 'application/pdf' });
    const s = await screen(t, { whatsapp, media: [file(1), file(2, false), file(3), file(4), pdf] });
    Object.assign(window, { addEventListener() {}, removeEventListener() {} }); // for Escape
    window.openextract.saveFolder = async () => '/out';
    assert.ok(s.el(e => e.type === 'button' && textOf(e) === 'Select'));
    s.press('Media');
    await s.done();
    assert.equal(s.el(e => e.type === 'button' && textOf(e) === 'Select'), undefined, 'that one picks whole chats, and people pressed it here for the pictures');
    const all = `Save from all ${noun}s`, view = () => s.el(e => e.type?.name === 'ChatMediaView').props;
    const before = [all, 'Save all', 'Save 3 photos'];
    assert.deepEqual(s.buttons(), before);

    view().picks.pick('1', false);
    assert.deepEqual(s.buttons(), ['Save 1 selected']);
    view().picks.pick('4', true);
    assert.deepEqual(s.buttons(), ['Save 3 selected'], 'every one in between that the backup has');
    view().picks.pick('3', false);
    const asked = find(s.header().actions, e => e.type?.name === 'SaveButtons').props.onSave('shown');
    await asked;
    await s.done();
    assert.deepEqual(s.engine.asked.filter(([m]) => m === 'save_chat_media').map(([, p]) => p.attachment_ids), [[1, 4]]);

    // To a message in the chat and back: they're as they were
    s.press('Messages');
    await s.done();
    s.press('Media');
    await s.done();
    assert.deepEqual(s.buttons(), ['Save 2 selected']);

    view().onKind('documents');
    await s.done();
    assert.deepEqual(s.buttons(), [all, 'Save 1 document']);
    view().onKind('photos');
    await s.done();
    assert.deepEqual(s.buttons(), before);
    view().picks.pick('1', false);
    await s.filter('2026-08-01', '2026-08-31');
    assert.deepEqual(s.buttons(), [all, 'Save 3 photos']);
    await s.filter('', '');
    view().picks.pick('1', false);
    s.open(2);
    await s.done();
    assert.deepEqual(s.buttons(), before);

    // While whole chats are being picked, the files can't be
    s.press('Messages');
    await s.done();
    s.press('Select');
    s.press('Media');
    await s.done();
    assert.equal(view().picks, null);
    s.press('Done');
    assert.ok(view().picks);
  });

  test(`${where}: the calendar over a chat sets the dates Filter has, and the chat opens at the first message from them`, async t => {
    const s = await screen(t, { whatsapp });
    assert.deepEqual([s.over(), s.calendar().from, s.calendar().to], ['6 messages', '', '']);
    assert.deepEqual(await s.calendar().days(), { years: [2026], first: '2026-08-01', last: '2026-09-03', complete: true });

    s.calendar().onPick({ from: '2026-08-01', to: '2026-08-31' }, true);
    await s.done();
    assert.match(s.over(), /^5 messages from /);
    assert.deepEqual([s.thread().opened.at, s.thread().messages.map(m => m.message_id), s.thread().note], ['first', [100, 101, 102, 103, 104], null]);
    assert.deepEqual([s.calendar().from, s.calendar().to, s.buttons()], ['2026-08-01', '2026-08-31', [`Save 2 ${noun}s`, 'Save 5 messages']]);
    assert.ok(s.el(e => e.type === 'button' && /^Filter ?\(1\)$/.test(textOf(e))), 'they are the same dates');
    // The days offered are the chat's own still, and the same dates again take it back to their start
    assert.equal((await s.calendar().days()).last, '2026-09-03');
    const before = s.thread().opened;
    s.calendar().onPick({ from: '2026-08-01', to: '2026-08-31' }, true);
    await s.done();
    assert.ok(s.thread().opened !== before && s.thread().opened.at === 'first');

    // Another chat shows its messages from them, at the newest as ever
    s.open(2);
    await s.done();
    assert.deepEqual([s.thread().opened.at, s.thread().messages.length], [null, 4]);

    // "Any date": the whole chat, at its newest
    s.calendar().onPick({ from: '', to: '' }, true);
    await s.done();
    assert.deepEqual([s.thread().opened.at, s.calendar().from, s.header().count], [null, '', `3 ${noun}s`]);
  });

  test(`${where}: dates with nothing open the chat at the nearest messages, and say so`, { skip: !enUS && 'English strings' }, async t => {
    const s = await screen(t, { whatsapp });
    s.press('Media');
    await s.done();
    s.calendar().onPick({ from: '2026-08-12', to: '2026-08-12' }, true);
    await s.done();
    assert.deepEqual([s.over(), s.calendar().from, s.thread().hidden], ['6 messages', '', false], 'the whole chat, its messages');
    assert.deepEqual([s.thread().opened.at, s.thread().note], [103, { messageId: 103, text: 'Nothing on Aug 12, 2026. Showing Aug 20, 2026.' }]);
    await new Promise(r => setTimeout(r, 420));
    assert.match(textOf(await s.done().then(out => find(out, e => e.props?.role === 'status' && e.props.className === 'sr-only'))), /Nothing on Aug 12, 2026\. Showing Aug 20, 2026\.$/);

    // From dates that were on, and a stretch; the words go with the next chat
    await s.filter('2026-08-20', '2026-08-20');
    s.calendar().onPick({ from: '2026-08-02', to: '2026-08-05' }, true);
    await s.done();
    assert.deepEqual([s.over(), s.thread().note], ['6 messages', { messageId: 100, text: 'Nothing from Aug 2, 2026 to Aug 5, 2026. Showing Aug 1, 2026.' }]);
    s.open(2);
    await s.done();
    assert.equal(s.thread().note, null);
  });

  test(`${where}: dates picked over a chat never take it away`, async t => {
    const s = await screen(t, { whatsapp });
    // By "At least 4 messages", which it has fewer of from the dates
    s.press('Filter');
    s.el(e => e.type === 'input').props.onChange({ target: { value: '4' } });
    await s.done();
    s.calendar().onPick({ from: '2026-08-20', to: '2026-08-20' }, true);
    await s.done();
    assert.match(s.over(), /^2 messages on /);
    s.el(e => e.type === 'input').props.onChange({ target: { value: '' } });
    s.calendar().onPick({ from: '', to: '' }, true);
    await s.done();
    // By a search with no match from them
    Object.assign(s.given, { query: 'soup', index: { ...s.given.index, entries: soup(whatsapp, [105, 201]) } });
    await s.done();
    s.calendar().onPick({ from: '2026-08-01', to: '2026-08-02' }, true);
    await s.done();
    assert.deepEqual([s.thread().messages.map(m => m.message_id), s.thread().opened.at], [[100, 101, 102], 'first']);
    // And the click that closed the calendar was on another: that one, from the dates
    s.given.query = '';
    await s.done();
    s.calendar().onPick({ from: '2026-08-01', to: '2026-08-01' }, false);
    s.open(2);
    await s.done();
    assert.deepEqual([s.thread().messages.map(m => m.message_id), s.calendar().from], [[200, 201, 202, 203], '2026-08-01']);
  });
}

test('the Messages list says which conversations are groups, as WhatsApp\'s does', async t => {
  const s = await screen(t);
  assert.match(s.row(2), /4 messages · Group$/);
  assert.match(s.row(1), /6 messages$/);
  assert.match(s.row(3), /5 messages · SMS$/);
  const wa = await screen(t, { whatsapp: true });
  assert.match(wa.row(2), /4 messages · Group$/);
});
