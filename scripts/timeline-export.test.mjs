// Tests for saving the Timeline as CSV, plain text, a web page or a PDF (src/lib/timelineExport.ts;
// the PDF is the web page, printed by the main process).
// Entries are shaped like useTimeline's normalizers make them from the engine's
// records; timestamps are the engine's UTC ISO strings, grouped by local day.
// Run with: node --test scripts/timeline-export.test.mjs (also re-runs itself in other time zones)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { rerunInTimeZones, enUS, childZone } from './test-helpers/time-zones.mjs';

const { formatTimeline, FORMAT_FILTERS, whatsAppText, whatsAppMediaLabel, whatsAppSender } = loadTs('src/lib/timelineExport.ts');
const { formatDate, formatTime } = loadTs('src/lib/dates.ts');

const local = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);
const engine = date => date.toISOString().replace('Z', '+00:00');

/** RFC 4180 reader: quoted fields, doubled quotes, line breaks inside quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  row.push(field); rows.push(row);
  return rows;
}

let n = 0;
const at = when => (typeof when === 'string' ? when : engine(when));
const message = (when, text, over = {}) => ({
  id: `message:${++n}`, type: 'message', timestamp: at(when), contactName: 'Mom', contactIdentifier: '+15035550123',
  message: { text, isFromMe: false, sender: '+15035550123', messageType: 'text', conversationName: 'Mom', service: 'iMessage', ...over },
});
// A text in a group: the conversation's name isn't who wrote it
const inCrew = (when, text, over = {}) => ({
  ...message(when, text, { sender: 'Priya Raman', conversationName: 'Cottonwood crew', isGroup: true, ...over }), contactName: 'Cottonwood crew', contactIdentifier: 'chat812',
});
const call = (when, over = {}) => ({
  id: `call:${++n}`, type: 'call', timestamp: at(when), contactName: 'Dad', contactIdentifier: '+15035550188',
  call: { direction: 'incoming', status: 'answered', duration: 0, app: 'com.apple.Telephony', ...over },
});
const photo = (when, over = {}) => ({
  id: `photo:${++n}`, type: 'photo', timestamp: at(when), contactName: null, contactIdentifier: null,
  photo: { filename: 'IMG_0001.HEIC', fileHash: 'abc', kind: 'photo', width: 4032, height: 3024, duration: 0, ...over },
});
const voicemail = (when, over = {}) => ({
  id: `voicemail:${++n}`, type: 'voicemail', timestamp: at(when), contactName: null, contactIdentifier: '+14065550109',
  voicemail: { duration: 45, transcript: '', phoneNumber: '+14065550109', ...over },
});
const note = (when, over = {}) => ({
  id: `note:${++n}`, type: 'note', timestamp: at(when), contactName: null, contactIdentifier: null,
  note: { noteId: n, title: 'Groceries', bodyPreview: 'eggs, flour', body: 'eggs, flour', modified: at(when), ...over },
});
// A WhatsApp message as normalizeWhatsApp makes it (fictional people, 555 numbers)
const whatsapp = (when, text, over = {}, entry = {}) => ({
  id: `whatsapp:${++n}`, type: 'whatsapp', timestamp: at(when), contactName: 'Riley Okafor', contactIdentifier: '+15035550142',
  whatsapp: {
    text, isFromMe: false, sender: 'Riley Okafor', messageType: 'text', eventText: null, attachmentLabel: null,
    conversationName: 'Riley Okafor', chatId: 12, chatType: 'individual', isGroup: false, sort: n, call: null, ...over,
  },
  ...entry,
});
const inFamily = (when, text, over = {}) => whatsapp(when, text, {
  sender: 'Ana', conversationName: 'Family', chatId: 30, chatType: 'group', isGroup: true, ...over,
}, { contactName: 'Family', contactIdentifier: '120363000000000001@g.us' });
const visit = (when, over = {}) => ({
  id: `browser:s_${++n}`, type: 'browser', timestamp: when === null ? '' : at(when), contactName: null, contactIdentifier: null,
  browser: { url: 'https://www.nhl.com/scores', title: 'NHL Scores', domain: 'www.nhl.com', browserName: 'safari', ...over },
});

const DAY = local(2024, 3, 9, 15, 30);
const BOM = '\uFEFF';
// Every CSV starts with a byte-order mark, so Excel reads it as UTF-8
const csvText = entries => {
  const text = formatTimeline(entries, 'csv');
  assert.ok(text.startsWith(BOM), 'no byte-order mark');
  return text.slice(1);
};
const csvRows = entries => parseCsv(csvText(entries));
const describe = entry => csvRows([entry])[1][4];

test('CSV: a header, then one row of five fields per entry', () => {
  const entries = [message(DAY, 'hi'), call(DAY), photo(DAY)];
  const rows = csvRows(entries);
  assert.deepEqual(rows[0], ['Date', 'Time', 'Type', 'Contact', 'Description']);
  assert.equal(rows.length, 4);
  for (const [i, r] of rows.slice(1).entries()) {
    assert.equal(r.length, 5);
    assert.deepEqual(r.slice(0, 3), [formatDate(entries[i].timestamp), formatTime(entries[i].timestamp), entries[i].type]);
  }
  assert.equal(formatTimeline([], 'csv'), `${BOM}Date,Time,Type,Contact,Description`);
});

test('CSV keeps commas, quotes, line breaks, emoji and right-to-left text intact', () => {
  const tricky = 'Running late, there at 7 "ish"\nsave me a seat 🙏 — مرحبا';
  const entries = [
    message(DAY, tricky, { conversationName: 'Tom, Jerry & "Spike"' }),
    message(DAY, '=HYPERLINK("http://x")', { isFromMe: true, conversationName: 'שרה' }),
  ];
  const rows = csvRows(entries);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(3), ['Tom, Jerry & "Spike"', `Received: ${tricky}`]);
  assert.deepEqual(rows[2].slice(3), ['שרה', 'Sent: =HYPERLINK("http://x")']);
});

test('what each kind of entry says', () => {
  assert.equal(describe(message(DAY, 'See you soon')), 'Received: See you soon');
  assert.equal(describe(message(DAY, 'On my way', { isFromMe: true })), 'Sent: On my way');
  assert.equal(describe(message(DAY, null, { messageType: 'attachment' })), 'Received: [Attachment]');
  // A message's files are named, after its words or in place of them
  const heic = { attachment_id: 1, filename: '~/Library/SMS/Attachments/a/1/X/IMG_4127.HEIC', mime_type: 'image/heic', transfer_name: 'IMG_4127.HEIC' };
  const mp4 = { attachment_id: 2, filename: '~/Library/SMS/Attachments/a/2/Y/trail-cam.mp4', mime_type: 'video/mp4', transfer_name: 'trail-cam.mp4' };
  assert.equal(describe(message(DAY, null, { messageType: 'attachment', attachments: [heic, mp4] })), 'Received: [Photo: IMG_4127.HEIC] [Video: trail-cam.mp4]');
  assert.equal(describe(message(DAY, 'Look at this', { isFromMe: true, attachments: [heic] })), 'Sent: Look at this [Photo: IMG_4127.HEIC]');
  const caf = { attachment_id: 3, filename: '~/Library/SMS/Attachments/a/3/Z/Audio Message.caf', mime_type: 'audio/x-caf', transfer_name: 'Audio Message.caf' };
  assert.equal(describe(message(DAY, null, { messageType: 'audio', attachments: [caf] })), 'Received: [Voice message: Audio Message.caf]');
  // Photos alone, when the engine didn't list the files: how many
  const pic = { attachment_id: 1, filename: '~/Library/SMS/Attachments/a.jpg', mime_type: 'image/jpeg', transfer_name: 'a.jpg' };
  assert.equal(describe(message(DAY, null, { messageType: 'attachment', photos: [pic] })), 'Received: [Photo]');
  assert.equal(describe(message(DAY, null, { messageType: 'attachment', photos: [pic, { ...pic, attachment_id: 2 }] })), 'Received: [2 photos]');
  assert.equal(describe(message(DAY, 'Look!', { messageType: 'attachment', photos: [pic] })), 'Received: Look!');
  assert.equal(describe(message(DAY, null, { messageType: 'digital_touch' })), 'Received: [Digital Touch]');
  assert.equal(describe(message(DAY, '', { messageType: 'sticker' })), 'Received: [sticker]');
  assert.equal(describe(message(DAY, null, { messageType: '' })), 'Received: [No text]');
  // Unsent messages: the engine's words
  assert.equal(describe(message(DAY, null, { messageType: 'unsent', eventText: 'You unsent a message', isFromMe: true })),
    'Sent: [You unsent a message]');

  assert.equal(describe(call(DAY, { status: 'missed' })), 'Incoming - Missed');
  assert.equal(describe(call(DAY, { status: 'missed', duration: 26 })), 'Incoming - Missed', 'its voicemail\'s length');
  // One you made that nobody answered isn't "missed"
  assert.equal(describe(call(DAY, { direction: 'outgoing', status: 'missed' })), 'Outgoing - Not answered');
  assert.equal(describe(call(DAY, { direction: 'outgoing', duration: 3725 })), 'Outgoing - Answered - 62:05');
  assert.equal(describe(call(DAY, { status: 'declined', duration: 0 })), 'Incoming - declined');

  assert.equal(describe(photo(DAY)), '[Photo] IMG_0001.HEIC (4032x3024)');
  assert.equal(describe(photo(DAY, { kind: 'video', filename: 'IMG_0002.MOV', width: 1920, height: 1080, duration: 12.5 })),
    '[Video] IMG_0002.MOV (1920x1080) 0:12');
  assert.equal(describe(photo(DAY, { kind: 'live_photo' })), '[Live Photo] IMG_0001.HEIC (4032x3024)');
  assert.equal(describe(photo(DAY, { kind: 'screenshot', width: 0, height: 0 })), '[Screenshot] IMG_0001.HEIC');

  assert.equal(describe(voicemail(DAY)), '[Voicemail] 0:45');
  assert.equal(describe(voicemail(DAY, { transcript: 'Call me "back", ok?' })), '[Voicemail] 0:45 - "Call me "back", ok?"');

  assert.equal(describe(note(DAY)), 'Groceries - eggs, flour');
  assert.equal(describe(note(DAY, { bodyPreview: '' })), 'Groceries');

  assert.equal(describe(visit(DAY)), '[Safari] NHL Scores (https://www.nhl.com/scores)');
  assert.equal(describe(visit(DAY, { browserName: 'firefox', title: '' })), '[Firefox] www.nhl.com (https://www.nhl.com/scores)');
});

test('a text in a group says who wrote it, in every format, as in a WhatsApp group', () => {
  // It said only "Received:", with the group's name beside it
  assert.equal(describe(inCrew(DAY, 'Please congratulate Maren')), 'Received from Priya Raman: Please congratulate Maren');
  assert.equal(describe(inCrew(DAY, 'Hi all', { sender: '+15415550144' })), 'Received from +15415550144: Hi all');
  const heic = { attachment_id: 1, filename: 'a/IMG_4127.HEIC', mime_type: 'image/heic', transfer_name: 'IMG_4127.HEIC' };
  assert.equal(describe(inCrew(DAY, null, { messageType: 'attachment', attachments: [heic] })), 'Received from Priya Raman: [Photo: IMG_4127.HEIC]');
  assert.equal(describe(inCrew(DAY, null, { messageType: 'facetime', eventText: 'FaceTime call' })), 'Received from Priya Raman: [FaceTime call]');
  // Yours is just Sent, and with one person the conversation is the person already
  assert.equal(describe(inCrew(DAY, 'Thank you!', { isFromMe: true, sender: 'me' })), 'Sent: Thank you!');
  assert.equal(describe(message(DAY, 'hi', { isGroup: false, sender: 'Mom' })), 'Received: hi');
  // One the iPhone kept no sender for
  assert.equal(describe(inCrew(DAY, 'hi', { sender: '' })), 'Received: hi');
  // A change to the group is no one's: no Sent/Received, whoever made it
  assert.equal(describe(inCrew(DAY, null, { messageType: 'group_member_left', eventText: 'Theo left the conversation' })), '[Theo left the conversation]');
  assert.equal(describe(inCrew(DAY, null, { messageType: 'group_renamed', eventText: 'You named the conversation "Crew"', isFromMe: true, sender: 'me' })),
    '[You named the conversation "Crew"]');
  const entry = inCrew(DAY, 'Please congratulate Maren');
  assert.ok(formatTimeline([entry], 'txt').includes(' · Message · Cottonwood crew\nReceived from Priya Raman: Please congratulate Maren\n'));
  for (const format of ['html', 'pdf']) assert.ok(formatTimeline([entry], format).includes('>Received from Priya Raman: Please congratulate Maren</div>'), format);
});

test('what a WhatsApp message says', () => {
  assert.equal(describe(whatsapp(DAY, 'Bring the blue tent')), 'Received: Bring the blue tent');
  assert.equal(describe(whatsapp(DAY, 'On my way', { isFromMe: true, sender: 'me' })), 'Sent: On my way');
  // In a group, who said it; from you, just Sent
  assert.equal(describe(inFamily(DAY, 'Ana is driving')), 'Received from Ana: Ana is driving');
  assert.equal(describe(inFamily(DAY, 'Me too', { isFromMe: true, sender: 'me' })), 'Sent: Me too');
  // A notice is no one's: no Sent/Received, no sender
  assert.equal(describe(inFamily(DAY, null, { messageType: 'system', sender: '', eventText: 'Riley joined' })), '[Riley joined]');
  // Calls and locations: the engine's words
  assert.equal(describe(whatsapp(DAY, null, {
    messageType: 'call', eventText: 'Missed voice call', call: { outcome: 'missed', direction: 'incoming', isVideo: false, duration: null },
  })), 'Received: [Missed voice call]');
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'call', eventText: 'Outgoing video call · 2:05', isFromMe: true, sender: 'me' })),
    'Sent: [Outgoing video call · 2:05]');
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'shared_location', eventText: 'Location' })), 'Received: [Location]');
  // Media without words says what it was; with a caption, both
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'image', attachmentLabel: 'Photo' })), 'Received: [Photo]');
  assert.equal(describe(whatsapp(DAY, 'At the lake', { messageType: 'image', attachmentLabel: 'Photo' })), 'Received: [Photo] At the lake');
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'document', attachmentLabel: 'Packing list.pdf' })), 'Received: [Packing list.pdf]');
  assert.equal(describe(whatsapp(DAY, 'for Saturday', { messageType: 'document', attachmentLabel: 'Packing list.pdf' })),
    'Received: [Packing list.pdf] for Saturday');
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'sticker', attachmentLabel: 'a1b2c3.webp' })), 'Received: [Sticker]');
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'deleted', eventText: 'This message was deleted' })),
    'Received: [This message was deleted]');
  assert.equal(describe(whatsapp(DAY, 'https://example.com/tents', { messageType: 'link' })), 'Received: https://example.com/tents');
  assert.equal(describe(whatsapp(DAY, 'Where to eat?', { messageType: 'poll', isFromMe: true, sender: 'me' })), 'Sent: [Poll] Where to eat?');
  // Something with nothing to say at all still says it was a message, never a blank row
  assert.equal(describe(whatsapp(DAY, null, { messageType: 'unknown' })), 'Received: [Message]');
  assert.equal(describe(whatsapp(DAY, '   ', { messageType: 'unknown', attachmentLabel: 'file.bin' })), 'Received: [file.bin]');
  // A channel's posts come from the channel itself
  assert.equal(describe(whatsapp(DAY, 'Opening hours change', { sender: 'Garden club', conversationName: 'Garden club', chatType: 'channel' })),
    'Received: Opening hours change');
});

test('whatsAppText: one line for the Timeline and search results', () => {
  const w = over => ({ text: null, isFromMe: false, sender: 'Riley Okafor', messageType: 'text', eventText: null, attachmentLabel: null,
    conversationName: 'Riley Okafor', chatId: 12, chatType: 'individual', isGroup: false, sort: 1, ...over });
  assert.equal(whatsAppText(w({ text: '  Bring the tent ' })), 'Bring the tent');
  // Words under a photo or a poll say what they were under; a link's words are the link
  assert.equal(whatsAppText(w({ text: 'At the lake', messageType: 'image', attachmentLabel: 'Photo' })), 'Photo · At the lake');
  assert.equal(whatsAppText(w({ text: 'Where to eat?', messageType: 'poll' })), 'Poll · Where to eat?');
  assert.equal(whatsAppText(w({ text: 'https://example.com/tents', messageType: 'link' })), 'https://example.com/tents');
  assert.equal(whatsAppText(w({ messageType: 'call', eventText: 'Missed voice call' })), 'Missed voice call');
  assert.equal(whatsAppText(w({ messageType: 'image', attachmentLabel: '3f2a9c.jpg' })), 'Photo');
  assert.equal(whatsAppText(w({ messageType: 'document', attachmentLabel: 'Packing list.pdf' })), 'Packing list.pdf');
  assert.equal(whatsAppText(w({ messageType: 'document' })), 'Document');
  assert.equal(whatsAppText(w({ messageType: 'unknown', attachmentLabel: 'file.bin' })), 'file.bin');
  assert.equal(whatsAppText(w({ messageType: 'unknown' })), '');
  assert.equal(whatsAppMediaLabel(w({ messageType: 'text' })), null);
  assert.equal(whatsAppMediaLabel(w({ messageType: 'live_location' })), 'Live location');
});

test('whatsAppSender: who said it, only when it adds something', () => {
  const w = over => ({ text: 'hi', isFromMe: false, sender: 'Ana', messageType: 'text', eventText: null, attachmentLabel: null,
    conversationName: 'Family', chatId: 30, chatType: 'group', isGroup: true, sort: 1, ...over });
  assert.equal(whatsAppSender(w()), 'Ana');
  assert.equal(whatsAppSender(w({ isFromMe: true, sender: 'me' })), null);
  assert.equal(whatsAppSender(w({ messageType: 'system', sender: '' })), null);
  assert.equal(whatsAppSender(w({ sender: '' })), null);
  // One-to-one: the chat is the person already
  assert.equal(whatsAppSender(w({ chatType: 'individual', isGroup: false, sender: 'Riley Okafor', conversationName: 'Riley Okafor' })), null);
  // A channel posting as itself
  assert.equal(whatsAppSender(w({ chatType: 'channel', isGroup: false, sender: 'Garden club', conversationName: 'Garden club' })), null);
});

test('who each entry is with', () => {
  const contact = entry => csvRows([entry])[1][3];
  assert.equal(contact(message(DAY, 'x', { conversationName: 'Book club 📚' })), 'Book club 📚');
  assert.equal(contact(call(DAY)), 'Dad');
  assert.equal(contact({ ...call(DAY), contactName: null }), '+15035550188');
  assert.equal(contact(voicemail(DAY)), '+14065550109');
  assert.equal(contact(photo(DAY)), '');
  assert.equal(contact(whatsapp(DAY, 'x')), 'Riley Okafor');
  assert.equal(contact(inFamily(DAY, 'x')), 'Family');
  // Never a WhatsApp address, even for a chat with no number to go by
  assert.equal(contact(whatsapp(DAY, 'x', { conversationName: '' }, { contactName: null, contactIdentifier: null })), '');
  assert.equal(contact(inFamily(DAY, 'x', { conversationName: '' })), 'Family');
});

test('WhatsApp is labelled "WhatsApp" in every format, with its own colour', () => {
  const entry = whatsapp(DAY, 'Bring the blue tent');
  const txt = formatTimeline([entry], 'txt');
  assert.ok(txt.includes(`\n${formatTime(entry.timestamp)} · WhatsApp · Riley Okafor\nReceived: Bring the blue tent\n`), txt);
  assert.ok(!txt.includes('Whatsapp'));
  const html = formatTimeline([entry], 'html');
  assert.ok(html.includes('>WhatsApp</span>'));
  assert.ok(!html.includes('Whatsapp'));
  assert.ok(html.includes('border-left:3px solid #128C7E'), 'not the grey kept for unknown kinds');
  // CSV keeps the kind as a plain word, like the others
  assert.deepEqual(csvRows([entry])[1].slice(2), ['whatsapp', 'Riley Okafor', 'Received: Bring the blue tent']);
  // The other kinds keep their labels
  assert.ok(formatTimeline([message(DAY, 'x'), visit(DAY)], 'txt').includes(' · Message · Mom\n'));
  assert.ok(formatTimeline([visit(DAY)], 'html').includes('>Browser</span>'));
});

test('HTML escapes what came from WhatsApp too', () => {
  const html = formatTimeline([inFamily(DAY, '<img src=x onerror=alert(1)>', { sender: '<b>Ana</b>', conversationName: 'Tom & "Jerry"' })], 'html');
  assert.ok(!html.includes('<img') && !html.includes('<b>Ana'));
  assert.ok(html.includes('Received from &lt;b&gt;Ana&lt;/b&gt;: &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('<strong>Tom &amp; &quot;Jerry&quot;</strong>'));
});

test('entries are grouped under their local day, through midnight and DST changes', () => {
  // Newest first, as the Timeline sorts them
  const entries = [
    message(local(2024, 3, 11, 0, 1), 'just after midnight'),
    message(local(2024, 3, 10, 23, 59, 59), 'last thing'),
    call(local(2024, 3, 10, 12)),
    photo(local(2024, 3, 10, 0, 30)),
    note(local(2024, 3, 9, 23, 59)),
    visit(local(2024, 11, 3, 23, 30)),
    visit(local(2024, 11, 3, 0, 15)),
  ].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  // In plain text each day is a line with a rule under it
  const lines = formatTimeline(entries, 'txt').split('\n');
  const headings = lines.filter((l, i) => /^-{10,}$/.test(lines[i + 1] ?? ''));
  assert.deepEqual(headings, [
    formatDate(engine(local(2024, 11, 3, 12))),
    formatDate(engine(local(2024, 3, 11, 12))),
    formatDate(engine(local(2024, 3, 10, 12))),
    formatDate(engine(local(2024, 3, 9, 12))),
  ]);
  const html = formatTimeline(entries, 'html');
  assert.equal((html.match(/<h2 /g) || []).length, 4);
  const csvDays = csvRows(entries).slice(1).map(r => r[0]);
  assert.equal(new Set(csvDays).size, 4);
});

test('entries with no time go under "Unknown date"', () => {
  const txt = formatTimeline([visit(null)], 'txt');
  assert.ok(txt.includes('\nUnknown date\n------------\n'));
  assert.ok(txt.includes('\n--:-- · Browser\n'));
  assert.ok(formatTimeline([visit(null)], 'html').includes('>Unknown date</h2>'));
  assert.deepEqual(csvRows([visit(null)])[1].slice(0, 3), ['', '', 'browser']);
});

test('plain text layout', () => {
  const entry = message(DAY, 'See you at 7\nby the gate', { conversationName: 'Mom' });
  const day = formatDate(entry.timestamp);
  const lines = formatTimeline([entry, call(DAY)], 'txt').split('\n');
  assert.equal(lines[0], 'Timeline');
  assert.match(lines[1], /^2 events · Saved .+$/);
  assert.deepEqual(lines.slice(2), [
    '', day, '-'.repeat(Math.max(10, day.length)),
    '', `${formatTime(entry.timestamp)} · Message · Mom`, 'Received: See you at 7', 'by the gate',
    '', `${formatTime(entry.timestamp)} · Call · Dad`, 'Incoming - Answered',
    '',
  ]);
  // Photos have no contact
  assert.ok(formatTimeline([photo(DAY)], 'txt').includes(`\n${formatTime(at(DAY))} · Photo\n`));
  // A title of its own, for a person's history
  assert.ok(formatTimeline([], 'txt', { title: 'Everything with Mom' }).startsWith('Everything with Mom\n0 events · Saved '));
});

test('the PDF is the web page, ready to print', () => {
  const entries = [message(DAY, 'hi'), call(DAY)];
  const pdf = formatTimeline(entries, 'pdf');
  assert.equal(pdf, formatTimeline(entries, 'html'));
  assert.ok(pdf.includes('@media print'));
  assert.ok(pdf.includes('.entry { break-inside: avoid;'), 'an event is never cut across two pages');
  assert.equal((pdf.match(/<div class="entry" /g) || []).length, 2);
  // Nothing in it runs or loads from anywhere
  assert.ok(!/<script|<img|<link|\ssrc=/i.test(pdf));
  const titled = formatTimeline(entries, 'pdf', { title: 'Everything with <Mom>' });
  assert.ok(titled.includes('<title>Everything with &lt;Mom&gt;</title>'));
  assert.ok(titled.includes('<h1>Everything with &lt;Mom&gt;</h1>'));
});

test('HTML escapes everything that came from the backup', () => {
  const evil = '<script>alert("pwned")</script> & <img src=x onerror=alert(1)>';
  const entries = [
    message(DAY, evil, { conversationName: 'Tom & Jerry <TJ> "the cat"' }),
    visit(DAY, { title: '</div><script>steal()</script>', url: 'https://x.test/?a=1&b="2"' }),
    note(DAY, { title: '<b>Bold</b>', bodyPreview: '<i>' }),
  ];
  const html = formatTimeline(entries, 'html');
  assert.ok(!/<script/i.test(html), 'no script tag gets through');
  assert.ok(!html.includes('<img'), 'no img tag gets through');
  assert.ok(!html.includes('<b>Bold'));
  assert.ok(html.includes('Received: &lt;script&gt;alert(&quot;pwned&quot;)&lt;/script&gt; &amp; &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('<strong>Tom &amp; Jerry &lt;TJ&gt; &quot;the cat&quot;</strong>'));
  assert.ok(html.includes('&lt;/div&gt;&lt;script&gt;steal()&lt;/script&gt; (https://x.test/?a=1&amp;b=&quot;2&quot;)'));
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<meta charset="UTF-8">'));
  // Every div opened is closed: the backup's text didn't change the page's structure
  assert.equal((html.match(/<div/g) || []).length, (html.match(/<\/div>/g) || []).length);
});

test('HTML keeps emoji and right-to-left text as they are', () => {
  const html = formatTimeline([message(DAY, 'مرحبا 👋 שלום', { conversationName: 'محمد' })], 'html');
  assert.ok(html.includes('Received: مرحبا 👋 שלום'));
  assert.ok(html.includes('<strong>محمد</strong>'));
});

test('empty exports are still complete documents', () => {
  assert.match(formatTimeline([], 'txt'), /^Timeline\n0 events · Saved .+\n$/);
  const html = formatTimeline([], 'html');
  assert.ok(html.includes('<h1>Timeline</h1>'));
  assert.ok(html.includes('<div class="meta">0 events · Saved '));
  assert.ok(html.trimEnd().endsWith('</html>'));
  assert.ok(formatTimeline([message(DAY, 'x')], 'html').includes('<div class="meta">1 event · Saved '));
});

test('entry counts are grouped for the locale', { skip: !enUS && 'needs an en-US locale' }, () => {
  const many = Array.from({ length: 1500 }, (_, i) => photo(local(2024, 3, 9, 10, 0, i % 60)));
  assert.ok(formatTimeline(many, 'html').includes('1,500 events · Saved'));
  assert.match(formatTimeline(many, 'txt'), /^Timeline\n1,500 events · Saved /);
});

// About 40µs per entry per format, nearly all of it toLocaleDateString/toLocaleTimeString
test('a big Timeline (5,000 entries) exports in every format', { skip: childZone ? 'not time-zone sensitive' : false }, () => {
  const entries = [];
  for (let i = 0; i < 5_000; i++) entries.push(message(new Date(Date.UTC(2024, 0, 1) + i * 3_600_000), `message ${i}, "quoted"`));
  entries.reverse();
  for (const format of ['csv', 'txt', 'html', 'pdf']) {
    const out = formatTimeline(entries, format);
    assert.ok(out.length > 5_000 * 20, format);
  }
  assert.equal(csvRows(entries).length, 5_001);
});

test('the save dialog filter matches each format', () => {
  assert.deepEqual(FORMAT_FILTERS, {
    pdf: { name: 'PDF Document', extensions: ['pdf'] },
    html: { name: 'HTML Document', extensions: ['html'] },
    csv: { name: 'CSV Spreadsheet', extensions: ['csv'] },
    txt: { name: 'Plain Text', extensions: ['txt'] },
  });
});

rerunInTimeZones(import.meta.url);
