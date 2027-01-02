// Tests for what an open chat says of itself, in Messages and WhatsApp (MessageExplorer.tsx): how many of
// its photos Save takes, nothing about how many messages it has before they've been read, and what a screen
// reader says by itself when a chat opens, a search finds something or a filter leaves less.
// Run with: node --test scripts/chat-open.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';
import { enUS } from './test-helpers/time-zones.mjs';

const chat = (chat_id, display_name, message_count, more) => ({
  chat_id, chat_identifier: `+1503555010${chat_id}`, display_name, service: 'iMessage', message_count,
  last_message_date: '2026-08-30T02:22:34+00:00', last_message_preview: '', is_group: false, ...more,
});
const said = (chat, id) => ({ message_id: chat * 1000 + id, text: `message ${id}`, date: '2026-08-30T02:22:34+00:00', is_from_me: id % 2 === 0, sender: 'x', message_type: 'text', has_attachments: false, is_reaction: false });
const picture = (id, available, sender = 'Tom Becker') => ({ message_id: id, date: '2026-08-30T02:22:34+00:00', is_from_me: false, sender, message_type: 'image',
  attachment: { attachment_id: id, filename: `Media/${id}.jpg`, transfer_name: `${id}.jpg`, mime_type: 'image/jpeg', available } });

/** Messages or WhatsApp with some chats. `engine.answer` says what a call gets in place of the usual; a promise keeps it waiting. */
async function screen(t, { whatsapp = false, chats = [chat(1, 'Ana', 12), chat(2, 'Hikers', 2, { is_group: true })], media = [], props = {} } = {}) {
  const engine = { answer: () => undefined, asked: [] };
  const bridge = fakeBridge({ call: async (method, params) => {
    engine.asked.push([method, params]);
    const own = await engine.answer(method, params);
    if (own) return own;
    if (method === 'list_chat_media') return { success: true, data: { items: media } };
    if (/^list_/.test(method)) return { success: true, data: { conversations: chats } };
    if (/^count_/.test(method)) return { success: true, data: { counts: Object.fromEntries(params.chat_ids.map(id => [id, 1])) } };
    const total = chats.find(c => c.chat_id === params.chat_id).message_count;
    return { success: true, data: { messages: Array.from({ length: total }, (_, i) => said(params.chat_id, i + 1)), total, next_offset: total } };
  } });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const { default: MessageExplorer, MESSAGES_SOURCE } = loadTs('src/components/explore/MessageExplorer.tsx', { stubs: { react: { ...R, useContext: () => () => {} } } });
  const source = whatsapp ? loadTs('src/components/explore/WhatsAppExplorer.tsx').WHATSAPP_SOURCE : MESSAGES_SOURCE;
  const index = { entries: [], loading: false, loadingTypes: new Set(), errors: {}, slowChats: { message: 0, whatsapp: 0 }, whatsappCap: null };
  const given = { udid: `u${Math.random()}`, index, query: '', source, ...props };
  const render = mount(MessageExplorer, given);
  const done = async () => { for (let i = 0; i < 3; i++) { await settle(); render(); } return render(); };
  const press = words => find(render(), el => el.type === 'button' && textOf(el).startsWith(words)).props.onClick();
  const open = id => find(render(), el => el.key === String(id) && 'data-list-row' in el.props).props.onClick();
  await done();
  return { engine, given, done, render, press, open };
}

const save = out => find(out, el => el.type?.name === 'PageHeader').props.actions;
const saveShown = out => find(save(out), el => el.props?.onSave).props;

for (const whatsapp of [false, true]) {
  const where = whatsapp ? 'WhatsApp' : 'Messages';

  test(`${where}: Save over a chat's Media counts the photos it can save, not one that isn't in the backup`, async t => {
    const media = [picture(1, true), picture(2, false)];
    const { engine, done, press, open } = await screen(t, { whatsapp, media });
    press('Media');
    assert.deepEqual([saveShown(await done()).label, saveShown(await done()).disabled], ['Save 1 photo', false]);

    // One with none of its photos in the backup: no number, and pressing it still says why
    engine.answer = method => (method === 'list_chat_media' ? { success: true, data: { items: [picture(2, false), picture(3, false)] } } : undefined);
    open(2);
    assert.deepEqual([saveShown(await done()).label, saveShown(await done()).disabled], ['Save', false]);
  });

  test(`${where}: until a chat has been read, no number of messages is said over it, and a slow one shows the loading sign`, async t => {
    const { engine, done, render, open } = await screen(t, { whatsapp });
    const over = () => textOf(find(render(), el => el.props?.['data-chat-count'] !== undefined));
    const loading = () => !!find(find(render(), el => el.props?.onEnd).props.children, el => el.type?.name === 'OrganicLoader');
    assert.deepEqual([over(), loading()], ['12 messages', false]);

    let read;
    engine.answer = method => (/^get_.*messages$/.test(method) ? new Promise(r => { read = r; }) : undefined);
    open(2);
    await done();
    assert.deepEqual([over(), loading()], ['', false], 'not "0 messages"');
    await new Promise(r => setTimeout(r, 550));
    assert.deepEqual([over(), loading()], ['', true], 'half a second later there is a sign that it is loading');
    read();
    await done();
    assert.deepEqual([over(), loading()], [whatsapp ? '2 messages' : '2 messages · Group', false]);

    // Nor when it can't be read: that says so itself
    engine.answer = method => (/^get_.*messages$/.test(method) ? { success: false, error: 'disk I/O error' } : undefined);
    open(1);
    await done();
    assert.equal(over(), '');
    assert.match(find(render(), el => el.type?.name === 'EmptyState' && /^Couldn't read/.test(el.props.title)).props.title, /this (conversation|chat)$/);
  });

  test(`${where}: a screen reader hears what opened and how many, then only what changes`, async t => {
    const { engine, given, done, render, press, open } = await screen(t, { whatsapp, media: [picture(1, true), picture(2, true)] });
    const noun = whatsapp ? 'chat' : 'conversation';
    /** What it says by itself, once things have settled. */
    const heard = async () => { await done(); await new Promise(r => setTimeout(r, 420)); return textOf(find(render(), el => el.props?.role === 'status' && el.props.className === 'sr-only')); };
    assert.equal(await heard(), `2 ${noun}s. Ana, 12 messages`);

    open(2);
    assert.equal(await heard(), 'Hikers, 2 messages', 'the one pressed; the list is as it was');
    open(2);
    assert.equal(await heard(), 'Hikers, 2 messages', 'pressed again: the same words, which nothing says twice');

    // One that takes long: nothing until it is there, so never the wrong chat or "0 messages"
    let read;
    engine.answer = method => (/^get_.*messages$/.test(method) ? new Promise(r => { read = r; }) : undefined);
    open(1);
    assert.equal(await heard(), 'Hikers, 2 messages');
    read();
    engine.answer = () => undefined;
    assert.equal(await heard(), 'Ana, 12 messages');

    press('Media');
    assert.equal(await heard(), 'Photos 2');
    press('Messages');
    assert.equal(await heard(), '');

    // A search: what the list has left, and the match the open chat stands at
    const entry = id => ({ id: `${whatsapp ? 'whatsapp' : 'message'}:${1000 + id}`, type: whatsapp ? 'whatsapp' : 'message', timestamp: '2026-08-30T02:22:34+00:00', message: { chatId: 1, text: 'soup' }, whatsapp: { chatId: 1, text: 'soup', sort: id } });
    given.index = { ...given.index, entries: [entry(9), entry(3)] };
    given.query = 'soup';
    assert.equal(await heard(), `1 of 2 ${noun}s that match “soup”. Match 2 of 2`);
    find(render(), el => el.props?.title === 'Earlier match').props.onClick();
    assert.equal(await heard(), 'Match 1 of 2');
    given.query = 'zebra';
    assert.equal(await heard(), 'No messages match "zebra"');
    given.query = '';
    assert.equal(await heard(), `2 ${noun}s`);

    // Dates: what the list and the chat have left
    press('Filter');
    find(render(), el => el.props?.onChange && el.props.stacked).props.onChange({ from: '2026-08-01', to: '2026-09-30' });
    assert.match(await heard(), new RegExp(`^2 messages, 2 ${noun}s\\. Ana, 12 messages from Aug(ust)? 1`));
  });
}

test("a picture's tile in Media says who sent it and when, to the mouse and to a screen reader", { skip: !enUS && 'needs an en-US locale' }, () => {
  const { default: ChatMediaView } = loadTs('src/components/explore/ChatMediaView.tsx');
  const video = picture(2, true, 'Jo Park');
  Object.assign(video.attachment, { filename: 'Media/2.mp4', transfer_name: '2.mp4', mime_type: 'video/mp4', duration: 12 });
  const items = [picture(1, true), { ...video, message_type: 'video' }, { ...picture(3, true), is_from_me: true }, picture(4, false)];
  const html = renderToStaticMarkup(createElement(ChatMediaView, {
    udid: 'u', source: 'whatsapp', icon: () => null, chatName: 'Hikers', isGroup: true, datesLabel: '', kind: 'photos', onKind() {}, onShowInChat() {},
    picks: { picked: new Set(['3']), selecting: true, pick() {} }, media: { loading: false, items, error: null, note: null },
  }));
  const tiles = html.slice(html.indexOf('<section'));
  const day = 'Aug (29|30), 2026'; // wherever this runs
  const all = (text, attribute) => [...text.matchAll(new RegExp(` ${attribute}="([^"]*)"`, 'g'))].map(m => m[1].replace(new RegExp(day), 'that day'));
  const [circles, buttons] = [true, false].map(pick => [...tiles.matchAll(/<button[^>]*>/g)].map(m => m[0]).filter(b => b.includes('data-pick') === pick).join(''));
  assert.deepEqual(all(circles, 'aria-label'), ['Select Photo · Tom Becker · that day', 'Select Video · Jo Park · that day', 'Select Photo · You · that day'], 'a circle on each that can be saved');
  assert.deepEqual(all(circles, 'aria-pressed'), ['false', 'false', 'true'], 'which says whether it is picked');
  assert.deepEqual(all(buttons, 'aria-label'), ['Photo · Tom Becker · that day', 'Video · Jo Park · that day, 12 s', 'Photo · You · that day']);
  assert.deepEqual(all(buttons, 'title'), ['Photo · Tom Becker · that day', 'Video · Jo Park · that day', 'Photo · You · that day']);
  assert.equal(all(tiles, 'title').length, 4, 'and nothing round them has another: the one that is missing says that');
});

test('each message says who wrote it to a screen reader, and to the eye only as before', () => {
  const { default: ChatBubble } = loadTs('src/components/explore/ChatBubble.tsx');
  const draw = (more, showSender = false) => renderToStaticMarkup(createElement(ChatBubble, { udid: 'u', showSender, message: { ...said(1, 1), sender: 'Ana', ...more } }));
  const quiet = html => html.match(/<div data-who="([^"]*)" class="sr-only before:content-\[attr\(data-who\)\]"><\/div>/)?.[1];
  assert.equal(quiet(draw({ is_from_me: true, sender: 'me' })), 'You');
  assert.equal(quiet(draw({})), 'Ana');
  assert.ok(draw({}).indexOf('Ana') < draw({}).indexOf('message 1'), 'before the words');
  assert.equal(quiet(draw({ sender: '' })), undefined, 'nothing rather than an empty line');
  // In a group the name is there for everyone: not twice
  assert.deepEqual([quiet(draw({}, true)), draw({}, true).match(/Ana/g).length], [undefined, 1]);
  assert.equal(quiet(draw({ is_from_me: true, sender: 'me' }, true)), 'You');
});
