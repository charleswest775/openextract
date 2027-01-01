// Saving with a search on, in Messages and WhatsApp: Save takes the messages that match in the open chat, the button
// beside it those in every chat, and button, window and notice say how many. A chat found by its name is saved whole.
// The open chat still shows every message, so the line over the list says it's the chats that are narrowed.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch, localDay, noReactions, sleep } from '../harness.mjs';

const fold = s => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const has = word => m => fold(m.text).includes(word);
const count = n => n.toLocaleString('en-US');
const messages = n => `${count(n)} message${n === 1 ? '' : 's'}`;
const unescape = s => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** A saved spreadsheet's rows, each by its headings. */
const rows = file => {
  const all = [[]];
  for (const [, quoted, plain, end] of fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '').matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    all.at(-1).push(quoted?.replace(/""/g, '"') ?? plain);
    if (end !== ',') all.push([]);
  }
  const [heads, ...rest] = all.filter(r => r.length > 1);
  return rest.map(r => Object.fromEntries(heads.map((h, i) => [h, r[i]])));
};
/** What the messages in a saved file say; null for a PDF. */
const texts = file => (file.endsWith('.csv') ? rows(file).map(r => r.Text)
  : file.endsWith('.txt') ? fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.startsWith('[')).map(l => l.replace(/^\[[^\]]*\] .*?: /, ''))
  : file.endsWith('.html') ? [...fs.readFileSync(file, 'utf-8').matchAll(/<div class="msg [^"]*">(.*?)<\/div>/g)].map(m => unescape(m[1]))
  : null);

export default {
  name: 'search-save',
  about: 'Save with a search on, in Messages and WhatsApp: what matches in the open chat or in all of them, in every format',
  needs: ['maren-plain'],
  async run({ target, backups, out, scratch }) {
    const b = backups['maren-plain'], key = b.expected;
    const root = path.join(scratch, 'search-save');
    const app = await launch(target);
    const box = () => app.page.locator('.titlebar input[type=search]').first();
    const buttons = () => app.eval(() => [...document.querySelectorAll('header button')].map(e => e.textContent.trim()).filter(t => /^Save/.test(t)));
    /** Searches the screen that's open, and waits until the Save buttons are these. */
    const search = async (text, want) => {
      await box().fill(text);
      await app.waitFor(w => [...document.querySelectorAll('button')].filter(e => w.includes(e.textContent.trim()) && !e.disabled).length >= w.length || null, want, 15_000);
      await sleep(300);
      return buttons();
    };
    const press = label => () => app.eval(l => { const e = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === l && !x.disabled); e?.click(); return !!e; }, label);
    /** What the Save window says after this button: its title, its count, and whether its Save is on. */
    const inWindow = async (label, { dates, format } = {}) => {
      await press(label)();
      if (!(await app.saveFormats())) return null;
      if (dates) await app.pickDates(...dates, { within: '[role=dialog]' });
      if (format) await app.eval(f => document.querySelector(`[role=dialog] input[value=${f}]`).click(), format);
      await sleep(600);
      const says = await app.eval(() => ({
        title: document.querySelector('#save-dialog-title')?.innerText, count: document.querySelector('[data-save-count]')?.innerText,
        on: [...document.querySelectorAll('[role=dialog] button')].some(e => e.textContent.trim() === 'Save' && !e.disabled),
      }));
      await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      return says;
    };
    const save = async (name, label, format, opts) => { const dir = path.join(root, name); return { dir, ...(await app.exportTo(dir, press(label), format, opts)) }; };
    const notice = res => res.notice?.text?.replace(/\s+/g, ' ') ?? '';
    const held = res => res.files.filter(f => !f.includes('/')).map(f => texts(path.join(res.dir, f)));
    const same = (res, list) => { const all = held(res); return all.length > 0 && (all.includes(null) || JSON.stringify(all.flat().sort()) === JSON.stringify(list.map(m => m.text).sort())); };
    const detail = res => ({ notice: notice(res), files: res.files.slice(0, 6), held: held(res).map(h => h?.length) });
    try {
      const r = await app.openBackup(b.dir, null);
      if (!check('backup opens', r.opened, r)) return;
      const chats = (await app.api('call', 'list_conversations', { udid: key.udid })).value.data.conversations;
      const nameOf = id => chats.find(c => c.chat_identifier === id).display_name;
      const all = noReactions(key.messages), found = all.filter(has('http'));
      const byChat = new Map();
      for (const m of found) byChat.set(m.chat_identifier, [...(byChat.get(m.chat_identifier) ?? []), m]);
      const [group, hits] = [...byChat].sort((a, z) => z[1].length - a[1].length)[0];
      const name = nameOf(group), whole = all.filter(m => m.chat_identifier === group);
      if (!check('several conversations have a link, one of them more than one', byChat.size > 2 && hits.length > 2, [...byChat].map(([c, m]) => [c, m.length]))) return;

      // ── What's on screen ──
      await app.open('Messages', /\d+ conversations/);
      await app.click(name);
      const [these, every] = [`Save ${messages(hits.length)}`, `Save ${messages(found.length)} from ${byChat.size} conversations`];
      const shown = await search('http', [these, every]);
      const screen = await app.text();
      check('the list is narrowed to the conversations with a match, and the line over it says so',
        screen.includes(`${byChat.size} of ${chats.length} conversations`) && /Showing only conversations that match “http”/.test(screen), screen.slice(0, 300));
      check('the open conversation still shows all its messages', screen.includes(`${messages(whole.length)} · Group`) && screen.includes(`of ${hits.length}`), screen.slice(0, 900));
      check('Save says how many match in it, beside how many in all of them', shown.join() === `${every},${these}`, shown);
      await app.page.screenshot({ path: path.join(out, 'search-save-messages.png') }).catch(() => {});
      // The smallest window with the largest text: the buttons leave the heading its room
      const size = async (w, h, text) => {
        await app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
        await app.eval(t => window.openextract.textSize.set(t), text);
        await sleep(400);
      };
      await size(800, 600, 'larger');
      const room = await app.eval(() => {
        const [h, ...b] = [...document.querySelectorAll('h1, header button')].map(e => e.getBoundingClientRect());
        return { wide: innerWidth, media: Math.round(document.querySelector('[aria-label=Show]').getBoundingClientRect().right), heading: Math.round(h.right), buttons: b.map(r => [Math.round(r.left), Math.round(r.right)]) };
      });
      check('in the smallest window with the largest text, both are there beside the heading', room.buttons.length === 2 && room.heading + 40 < room.buttons[0][0] && room.buttons[0][1] < room.buttons[1][0] && room.buttons[1][1] <= room.wide, room);
      check('and so is Media, over the conversation', room.media < room.wide, room);
      await size(1100, 750, 'default');

      // ── The Save window ──
      const says = await inWindow(these);
      check('the Save window says the same, and out of how many', says?.on && says.count === `${hits.length} of ${messages(whole.length)}` && says.title === `Save messages with ${name} that match “http”`, says);
      const inThem = all.filter(m => byChat.has(m.chat_identifier)).length;
      const allSays = await inWindow(every);
      check('and for all of them', allSays?.count === `${found.length} of ${messages(inThem)}` && allSays.title === `Save messages from ${byChat.size} conversations that match “http”`, allSays);
      const days = [...new Set(hits.map(m => localDay(m.date)))].sort();
      const some = hits.filter(m => localDay(m.date) <= days[1]), dated = await inWindow(these, { dates: [days[0], days[1]] });
      check('dates picked in the window narrow what matches', dated?.on && dated.count.startsWith(`${some.length} of ${messages(whole.length)}, `), dated);
      const none = [...new Set(whole.map(m => localDay(m.date)))].sort().find(d => !days.includes(d));
      const empty = await inWindow(these, { dates: [none, none] });
      check('dates with messages but no match: it says so, and Save is off', empty?.count === 'No matches from these dates, so nothing to save' && !empty.on, empty);
      const photos = await inWindow(these, { format: 'pictures' });
      check('no pictures were sent with them: it says so, and Save is off', photos?.count === 'No photos or videos in them, so nothing to save' && !photos.on, photos);

      // ── What's written ──
      for (const format of ['pdf', 'html', 'csv', 'txt']) {
        const res = await save(`one-${format}`, these, format);
        check(`exactly the ${hits.length} that match, as ${format}; the notice and the file's name say so`, same(res, hits)
          && notice(res).includes(`Saved ${messages(hits.length)} with ${name}`) && notice(res).includes('Only those that match “http”')
          && res.files.some(f => f.includes(', messages matching http, ')), detail(res));
      }

      // ── Several ──
      for (const [format, mode, files] of [['csv', 'separate', byChat.size], ['txt', 'merged', 1], ['html', 'merged', 1], ['pdf', 'separate', byChat.size]]) {
        const res = await save(`many-${format}-${mode}`, every, format, { mode });
        check(`exactly the ${found.length} that match in ${byChat.size} conversations, as ${format}, ${mode}`, same(res, found) && res.files.length === files
          && notice(res).includes(`Saved ${messages(found.length)}`) && notice(res).includes(`Only those that match “http”, from ${byChat.size} conversations`), detail(res));
      }
      // Ticked: the ones with the most matches, and one button
      const [next] = [...byChat].filter(([c]) => c !== group).sort((a, z) => z[1].length - a[1].length)[0];
      await app.click('Select');
      await app.click(name);
      await app.click(nameOf(next));
      await sleep(300);
      const both = hits.length + byChat.get(next).length;
      check('two ticked: one button, for what matches in those', (await buttons()).join() === `Save ${messages(both)} from 2 conversations`, await buttons());
      await app.page.screenshot({ path: path.join(out, 'search-save-select.png') }).catch(() => {});
      const ticked = await inWindow((await buttons())[0]);
      check('and its window', ticked?.title === 'Save messages from 2 conversations that match “http”' && ticked.count.startsWith(`${both} of `), ticked);
      await search('', ['Save 2 conversations']);
      check('the search cleared: the two of them, whole', (await buttons()).join() === 'Save 2 conversations', await buttons());
      await search('http', [`Save ${messages(both)} from 2 conversations`]);
      await app.click('Done');

      // ── "Save from all conversations", over a chat's Media, means all of them, whatever the search ──
      await app.click('Media');
      const fromAll = await inWindow('Save from all conversations');
      check('Save from all conversations is every one', fromAll?.title === `Save ${chats.length} conversations` && /^All [\d,]+ photos in \d+ conversations$/.test(fromAll.count), fromAll);
      await app.click('Messages', { within: '[aria-label=Show]' });

      // ── The dates under Filter with it ──
      await app.click('Filter');
      await app.pickDates(days[0], days[1]);
      const narrower = await search('http', [`Save ${messages(some.length)}`]);
      const inDays = found.filter(m => localDay(m.date) >= days[0] && localDay(m.date) <= days[1]), ofChats = new Set(inDays.map(m => m.chat_identifier)).size;
      check('with dates under Filter, Save takes what matches from them, in the open one and in all', narrower.join()
        === `${ofChats > 1 ? `Save ${messages(inDays.length)} from ${ofChats} conversations,` : ''}Save ${messages(some.length)}`, { narrower, want: [inDays.length, ofChats] });
      await app.click('Any date');
      await app.click('Filter');

      // ── A conversation looked for by its name ──
      const person = chats.find(c => !c.is_group && /^\w+ \w+$/.test(c.display_name) && all.some(m => m.chat_identifier !== c.chat_identifier && has(fold(c.display_name.split(' ')[0]))(m)));
      const first = person.display_name.split(' ')[0];
      await box().fill('');
      await app.click(person.display_name);
      const byName = await search(first, ['Save conversation']);
      check(`found by its name ("${first}"): Save is the whole conversation`, byName.join() === 'Save conversation' && (await inWindow('Save conversation'))?.count === `All ${messages(person.message_count)}`, byName);
      // Ticked one after the other, each looked for by name: both whole, whatever the search says now
      const other = chats.find(c => c !== person && !c.is_group && /^\w+ \w+$/.test(c.display_name) && !fold(c.display_name).includes(fold(first)));
      await app.click('Select');
      await app.click(person.display_name);
      await search(other.display_name, []);
      await app.click(other.display_name);
      await sleep(300);
      check('two ticked, each looked for by name: both conversations whole', (await buttons()).join() === 'Save 2 conversations', await buttons());
      await app.click('Done');

      // ── WhatsApp, with the picture sent in a message that matches ──
      const wa = key.whatsapp, lakes = wa.messages.filter(has('lake')), photo = lakes.find(m => m.kind === 'image' && m.attachment.available);
      if (!check('a WhatsApp photo has "lake" under it', !!photo)) return;
      const chat = wa.chats.find(c => c.chat === photo.chat), mine = lakes.filter(m => m.chat === chat.chat), total = wa.messages.filter(m => m.chat === chat.chat).length;
      await app.open('WhatsApp', /\d+ chats?/);
      await app.click(chat.name);
      const wanted = `Save ${messages(mine.length)}`;
      const inChats = new Set(lakes.map(m => m.chat)).size, inAll = `Save ${messages(lakes.length)}${inChats > 1 ? ` from ${inChats} chats` : ''}`;
      const waShown = await search('lake', [...new Set([inAll, wanted])]);
      check('WhatsApp: the same two buttons, and the line over the list', waShown.join() === [...new Set([inAll, wanted])].join() && /Showing only WhatsApp chats that match “lake”/.test(await app.text()), waShown);
      const waSays = await inWindow(wanted);
      check('WhatsApp: the window', waSays?.count === `${mine.length} of ${messages(total)}` && waSays.title === `Save WhatsApp messages with ${chat.name} that match “lake”`, waSays);
      for (const format of ['pdf', 'html', 'csv', 'txt']) {
        const res = await save(`wa-${format}`, wanted, format);
        const file = res.files.find(f => f.endsWith(`.${format}`));
        const body = format === 'pdf' ? null : file ? fs.readFileSync(path.join(res.dir, file), 'utf-8') : '';
        check(`WhatsApp: only what matches, as ${format}`, notice(res).includes(`Saved ${mine.length} WhatsApp message${mine.length === 1 ? '' : 's'} with ${chat.name}`)
          && (body === null || (mine.every(m => unescape(body).includes(m.text)) && !wa.messages.some(m => m.chat === chat.chat && m.text && !mine.includes(m) && unescape(body).includes(m.text))))
          && (format !== 'html' || res.files.some(f => f.includes('_attachments/'))), detail(res));
      }
      const picture = await save('wa-pictures', wanted, 'pictures');
      check('WhatsApp: only the photo sent with what matches', picture.files.length === mine.filter(m => m.attachment?.available).length && notice(picture).includes('From messages that match “lake”'), detail(picture));
      await app.click('Select');
      await app.click('Select all');
      await sleep(300);
      check('WhatsApp: ticked chats, the same', (await buttons()).join() === inAll, { buttons: await buttons(), want: inAll });
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
