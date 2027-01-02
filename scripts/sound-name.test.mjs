// Tests for what a voice message or song sent in a chat is called when it's saved from its player's own
// Download (src/lib/soundName.ts): the player's title is that name, and without one the file got a random
// one. Then that the players in chats, on cards and in a chat's Media have it
// (src/components/explore/MediaAttachment.tsx, ChatBubble.tsx).
// Data is fictional.
// Run with: node --test scripts/sound-name.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';
import { rerunInTimeZones } from './test-helpers/time-zones.mjs';

const { soundName } = loadTs('src/lib/soundName.ts');

const DATE = new Date(2026, 5, 6, 9, 5).toISOString(); // five past nine, on this computer's clock
const sent = (over = {}) => ({ date: DATE, is_from_me: false, sender: 'Lucía Navarro', ...over });
const file = (name, folder = 'Message/Media/15415550134@s.whatsapp.net/f/1/') => ({ filename: folder + name, transfer_name: name });
const OPUS = file('3d9bf4d4-1a2a-ee01-e4de-2c166b51368a.opus');

test('a voice message is called who sent it and when, in local time', () => {
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent()), 'Lucía Navarro 2026-06-06 09.05.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg; codecs=opus', sent({ is_from_me: true, sender: 'me' })), 'Me 2026-06-06 09.05.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ sender: '+1 541 555 0134' })), '+1 541 555 0134 2026-06-06 09.05.ogg');
});

test("what isn't known is left out", () => {
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ sender: '' })), 'Voice message 2026-06-06 09.05.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ date: null })), 'Lucía Navarro.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ date: 'never' })), 'Lucía Navarro.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg'), 'Voice message.ogg');
  assert.equal(soundName(file(''), 'audio', 'audio/mpeg'), 'Audio.mp3');
});

test('the ending is that of the sound in the player, not of the file it came from', () => {
  const caf = file('Audio Message.caf', '~/Library/SMS/Attachments/ab/12/');
  assert.equal(soundName(caf, 'voice', 'audio/wav', sent()), 'Lucía Navarro 2026-06-06 09.05.wav');
  assert.equal(soundName(file('a.m4a'), 'voice', 'audio/x-m4a', sent()), 'Lucía Navarro 2026-06-06 09.05.m4a');
  // A type that says nothing: the file's own ending if it's a sound's, else none. A wrong one is worse than none
  assert.equal(soundName(file('a.MP3'), 'voice', 'application/octet-stream', sent()), 'Lucía Navarro 2026-06-06 09.05.mp3');
  assert.equal(soundName(file('a.bin'), 'voice', 'application/octet-stream', sent()), 'Lucía Navarro 2026-06-06 09.05');
});

test("a song keeps the name it was sent under, and one WhatsApp named by number doesn't", () => {
  assert.equal(soundName(file('Night Song (demo).mp3'), 'audio', 'audio/mpeg', sent()), 'Night Song (demo).mp3');
  assert.equal(soundName(file('b0c1d2e3-1a2a-ee01-e4de-2c166b51368a.mp3'), 'audio', 'audio/mpeg', sent()), 'Lucía Navarro 2026-06-06 09.05.mp3');
  assert.equal(soundName({ filename: '', transfer_name: 'Audio' }, 'audio', 'audio/mp4', sent()), 'Lucía Navarro 2026-06-06 09.05.m4a');
});

test("nothing a file's name can't hold, or that hides what it is", () => {
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ sender: 'Mom / Dad: "home"?' })), 'Mom Dad home 2026-06-06 09.05.ogg');
  assert.equal(soundName(OPUS, 'voice', 'audio/ogg', sent({ sender: '..Ana\u202e' })), 'Ana 2026-06-06 09.05.ogg');
});

// ── In the players ───────────────────────────────────────────────────────────

/** Presses Play on a file as a chat, or a card (`size: 'tile'`), shows it, and returns its player. */
async function played(t, props, reply) {
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { data: Buffer.from('sound').toString('base64'), ...reply } }) });
  t.after(bridge.restore);
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = () => 'blob:test/1';
  URL.revokeObjectURL = () => {};
  t.after(() => Object.assign(URL, { createObjectURL, revokeObjectURL }));
  const { R, mount } = hooksRuntime();
  const stubs = { react: R, '../../lib/appleAudio': { appleSoundKind: a => (/caf/.test(a.mime_type) ? 'caf' : null), isAmrFile: () => false, decodeAppleAudio: async () => new Uint8Array(44) } };
  const { default: MediaAttachment, Sound } = loadTs('src/components/explore/MediaAttachment.tsx', { stubs });
  const sound = find(MediaAttachment({ udid: 'u', isMine: false, messageType: 'audio', ...props }), el => el.type === Sound);
  const render = mount(Sound, sound.props);
  await find(render(), el => el.type === 'button').props.onClick();
  await settle();
  return find(render(), el => el.type === 'audio');
}

test("a chat's players have the name, in the chat and on a card", async t => {
  for (const size of ['bubble', 'tile']) {
    const player = await played(t, { source: 'whatsapp', size, attachment: { attachment_id: 3, ...OPUS, mime_type: 'audio/ogg; codecs=opus', available: true }, sent: sent() }, { mime_type: 'audio/ogg' });
    assert.equal(player.props.title, 'Lucía Navarro 2026-06-06 09.05.ogg', size);
    assert.equal(player.props.controlsList, undefined, 'its Download stays: nothing else saves just one');
  }
});

test('an iMessage voice message, turned into a WAV to play, is called one', async t => {
  const player = await played(t, { source: 'messages', attachment: { attachment_id: 3, ...file('Audio Message.caf', '~/Library/SMS/'), mime_type: 'audio/x-caf' }, sent: sent() }, { mime_type: 'audio/x-caf' });
  assert.equal(player.props.title, 'Lucía Navarro 2026-06-06 09.05.wav');
});

test("a chat hands each file its message's date and sender", () => {
  const { default: ChatBubble } = loadTs('src/components/explore/ChatBubble.tsx');
  const given = [];
  const Attachment = props => { given.push(soundName(props.attachment, 'voice', 'audio/ogg', props.sent)); return null; };
  const message = { message_id: 1, text: null, message_type: 'audio', ...sent(), has_attachments: true, is_reaction: false, attachments: [{ attachment_id: 3, ...OPUS, mime_type: 'audio/ogg' }] };
  for (const variant of ['whatsapp', 'messages']) renderToStaticMarkup(createElement(ChatBubble, { udid: 'u', variant, message, Attachment }));
  assert.deepEqual(given, Array(2).fill('Lucía Navarro 2026-06-06 09.05.ogg'));
});

test('so does a card on the Timeline, for one person and in a group', t => {
  t.after(fakeBridge({}).restore);
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const given = [];
  const media = { __esModule: true, default: props => { given.push(soundName(props.attachment, 'voice', 'audio/ogg', props.sent)); return null; }, onMac: () => false, useWindowButtonsHidden() {}, ChatOfFiles: createContext(null) };
  const Card = loadTs('src/components/timeline/TimelineEntryCard.tsx', { stubs: { '../voicemail/AmrPlayer': { __esModule: true, default: () => null }, '../explore/MediaAttachment': media } }).default;
  const attachments = [{ attachment_id: 3, ...OPUS, mime_type: 'audio/ogg' }];
  const text = over => ({ id: 'message:1', type: 'message', timestamp: DATE, message: { text: null, isFromMe: false, sender: 'Ana', messageType: 'audio', eventText: null, conversationName: 'Ana', service: 'iMessage', chatId: 8, isGroup: false, attachments, ...over } });
  const wa = over => ({ id: 'whatsapp:1', type: 'whatsapp', timestamp: DATE, whatsapp: { text: null, isFromMe: false, sender: 'Ana', messageType: 'audio', eventText: null, conversationName: 'Ana', chatId: 30, chatType: 'individual', isGroup: false, attachments, ...over } });
  const entries = [text(), text({ conversationName: 'Family', isGroup: true }), text({ isFromMe: true, sender: 'me' }), wa(), wa({ conversationName: 'Family', chatType: 'group', isGroup: true })];
  for (const entry of entries) renderToStaticMarkup(createElement(Card, { entry, udid: 'u1' }));
  assert.deepEqual(given, ['Ana', 'Ana', 'Me', 'Ana', 'Ana'].map(who => `${who} 2026-06-06 09.05.ogg`));
});

rerunInTimeZones(import.meta.url);
