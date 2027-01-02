// Every screen of an opened backup, on the encrypted maren backup (the only kind that holds
// calls and web history), checked against the generator's answer key: the home tile, the
// screen's own count, and something you can click on each screen. WhatsApp is checked
// against the key's "whatsapp" section when maren has one.
import { check, launch, localDay, noReactions, num, PHOTOS_HEADER, sleep, timed, timing } from '../harness.mjs';

// The screens a backup has, as ExploreLayout names its tabs. scripts/e2e-coverage.test.mjs
// fails if a tab is added there without being added here.
export const SCREENS = {
  home: 'Backup home', dashboard: 'Backup details', people: 'People', timeline: 'Timeline', year: 'Year',
  messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos', contacts: 'Address book', calls: 'Calls', notes: 'Notes',
  voicemail: 'Voicemail', podcasts: 'Podcasts', voice_memos: 'Voice Memos', calendar: 'Calendar', files: 'Files', browser_history: 'Web history',
  record_recovery: 'Recover deleted messages', export: 'Save to this computer',
};

export default {
  name: 'screens',
  about: 'every screen on a backup with everything in it, against its answer key',
  needs: ['maren-encrypted'],
  async run({ target, backups, out }) {
    const b = backups['maren-encrypted'];
    const key = b.expected;
    const app = await launch(target);
    const shot = name => app.page.screenshot({ path: `${out}/screens-${name}.png` }).catch(() => {});
    // A screen's Save buttons, left to right as Tab goes through them (SaveButtons in SaveDialog.tsx)
    const saveBar = () => app.eval(() => [...document.querySelectorAll('[data-save-buttons] button')].map(b => {
      const r = b.getBoundingClientRect();
      return { says: b.textContent.trim(), solid: b.classList.contains('hearth-primary-btn'), at: `${Math.round(r.left)} to ${Math.round(r.right)}`, right: Math.round(r.right) };
    }));
    // Save all took the place of the save for what's ticked, and people clicked it for that one
    const checkBar = (where, bar, all, shown) => check(`${where}: Save all is on the left and plain, the other at the right end and solid`,
      bar.length === 2 && all.test(bar[0].says) && !bar[0].solid && shown.test(bar[1].says) && bar[1].solid && bar[0].right < bar[1].right, bar);
    // Where the button starting with those words is, and whether several places are one place, all of it in the window
    const at = (words, within) => app.eval(([words, within]) => {
      const b = [...document.querySelectorAll(`${within} button:not([role=radio])`)].filter(x => !x.closest('.titlebar')).find(x => x.textContent.trim().startsWith(words));
      const r = b?.getBoundingClientRect();
      return r && { right: Math.round(r.right), top: Math.round(r.top), inView: r.top >= 0 && r.bottom <= innerHeight };
    }, [words, within]);
    const same = list => list.every(p => p?.inView && p.right === list[0].right && p.top === list[0].top);
    const size = async (w, h, text) => {
      await app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
      await app.eval(t => window.openextract.textSize.set(t), text);
      await sleep(400);
    };
    const windowSize = () => app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    // The Save window's own Save, with each of its choices picked in turn
    const saveSpots = async () => {
      const choices = '[role=dialog] [role=radio], [role=dialog] input[type=radio]';
      const spots = [];
      const picks = await app.eval(c => document.querySelectorAll(c).length, choices);
      for (let i = 0; i < picks; i++) {
        await app.eval(([c, i]) => document.querySelectorAll(c)[i].click(), [choices, i]);
        await sleep(80);
        spots.push(await at('Save', '[role=dialog]'));
      }
      return { picks, spots };
    };
    const WINDOWS = [[1100, 750, 'default'], [800, 600, 'default'], [800, 600, 'larger']];
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      const tiles = await app.homeTiles();
      await shot('home');
      // The Voicemail tile, the Timeline and its chip count the Voicemail and Spam lists, not Deleted
      const listedVoicemails = key.voicemails.filter(v => !v.is_deleted).length;
      // The Notes tile, the number over the notes and the Timeline leave out Recently Deleted too
      const keptNotes = key.notes.filter(n => !n.deleted).length;
      check('home tiles match the answer key', tiles.Messages === noReactions(key.messages).length && tiles.Photos === key.photos.length
        && tiles['Address book'] === key.contacts.length && tiles.Notes === keptNotes && tiles.Voicemail === listedVoicemails, { tiles });
      // WhatsApp, when the backup has it: the answer key's "whatsapp" section (none from a
      // backupgen without the WhatsApp writer, and most iPhones have none).
      const waKey = key.whatsapp ?? null;
      const waTotal = waKey ? waKey.chats.reduce((n, c) => n + c.message_count, 0) : 0;
      const waOf = chat => waKey.messages.filter(m => m.chat === chat.chat);
      const engineCalls = await app.api('call', 'list_calls', { udid: key.udid, offset: 0, limit: 100000 });
      const callList = engineCalls.value?.data?.calls ?? engineCalls.value?.data;
      check('Calls tile matches the engine', Array.isArray(callList) && tiles.Calls === callList.length, { tile: tiles.Calls, engine: Array.isArray(callList) ? callList.length : engineCalls });

      // ── Messages ──
      check('Messages opens', await timed('screen Messages', () => app.open('Messages', /\d+ conversations/)));
      const convos = num((await app.text()).match(/([\d,]+) conversations/)?.[1]);
      check(`Messages lists ${key.conversations.length} conversations`, convos === key.conversations.length, convos);
      check('a conversation opens', await app.click('Karin Lindqvist'));
      const thread = await app.waitFor(() => document.querySelectorAll('[class*=bubble], [data-message-id], .chat-bubble').length || /Karin/.test(document.body.innerText) && document.body.innerText.length, null, 15_000);
      check('the conversation shows its messages', !!thread);
      await shot('messages-thread');
      // One number of messages everywhere: the row, the header, and Karin's page on People (OE-281)
      const karins = noReactions(key.messages.filter(m => m.chat_identifier === '+14065550107')).length;
      const headerSays = await app.waitForText(new RegExp(`Karin Lindqvist\\s+${karins} messages`), 10_000);
      const rowSays = await app.eval(n => [...document.querySelectorAll('button')].some(b => b.textContent.startsWith('Karin Lindqvist') && b.textContent.endsWith(`${n} messages`)), karins);
      check(`the list and the open conversation both say ${karins} messages, without the reactions`, !!headerSays && rowSays, { headerSays, rowSays });
      // The Media view: the conversation's photos as a grid, the engine's whole list; the viewer
      // steps through them and goes back to the message a photo came with
      {
        const convs = (await app.api('call', 'list_conversations', { udid: key.udid })).value?.data?.conversations ?? [];
        const karin = convs.find(c => c.display_name === 'Karin Lindqvist');
        const listed = (await app.api('call', 'list_chat_media', { udid: key.udid, source: 'messages', chat_id: karin?.chat_id })).value?.data;
        const photos = (listed?.items ?? []).filter(i => /^image\//.test(i.attachment.mime_type ?? ''));
        check('Media switch shows the conversation\'s files', await app.click('Media', { within: '[aria-label=Show]' }));
        const tiles = await app.waitFor(n => {
          const shown = document.querySelectorAll('section button[aria-label^="Photo · "]').length;
          return shown === n ? shown : null;
        }, photos.length, 15_000);
        check(`it shows the engine's ${photos.length} photos as tiles`, photos.length > 1 && tiles === photos.length, { tiles, photos: photos.length });
        const loaded = await app.waitFor(() => [...document.querySelectorAll('section button img')].some(i => i.complete && i.naturalWidth > 0) || null, null, 20_000);
        check('the tiles load their pictures', !!loaded);
        await shot('messages-media');
        await app.eval(() => document.querySelector('section button[aria-label^="Photo · "]')?.click());
        const first = await app.waitFor(n => document.querySelector('[role=dialog]')?.innerText.match(new RegExp(`1 of ${n}`))?.[0] ?? null, photos.length, 10_000);
        await app.page.keyboard.press('ArrowRight');
        const second = await app.waitFor(n => document.querySelector('[role=dialog]')?.innerText.match(new RegExp(`2 of ${n}`))?.[0] ?? null, photos.length, 10_000);
        check('a tile opens the viewer, and the arrow key steps to the next', !!first && !!second, { first, second });
        await shot('messages-media-viewer');
        await app.click('Show in chat', { within: '[role=dialog]' });
        const back = await app.waitFor(id => !document.querySelector('[role=dialog]')
          && document.querySelector('[aria-label=Show] button[aria-pressed=true]')?.textContent === 'Messages'
          && !!document.querySelector(`[data-message-id="${id}"]`) || null, photos[1]?.message_id, 15_000);
        check('Show in chat goes back to the messages, at that photo\'s message', !!back);
      }
      const filterBox = await app.page.$('input[aria-label="Search messages"], input[placeholder="Search messages"]');
      if (check('Messages has its own search box', !!filterBox)) {
        await filterBox.fill('Theo');
        await sleep(800);
        const filtered = await app.eval(() => [...document.querySelectorAll('button')].filter(b => /messages$/.test(b.textContent.trim())).length);
        check('typing in it narrows the list', filtered >= 1 && filtered < key.conversations.length, filtered);
        // A word from an old message: its row says when that was, not when the last message was
        const said = noReactions(key.messages.filter(m => m.chat_identifier === '+14065550107'));
        const word = t => (t ?? '').toLowerCase();
        const old = said.slice(0, 40).find(m => m.text?.length > 20 && !/["|]/.test(m.text)
          && key.messages.filter(x => word(x.text).includes(word(m.text))).length === 1);
        if (check('the answer key has an old message of Karin\'s to search for', !!old)) {
          await filterBox.fill(`"${old.text}"`);
          const day = iso => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
          const row = await app.waitFor(() => [...document.querySelectorAll('button')].map(b => b.textContent).find(t => t.startsWith('Karin Lindqvist') && /1 match/.test(t)) ?? null, null, 15_000);
          check('a match\'s row has the day of the match', !!row?.includes(`1 match, ${day(old.date)}`) && !row.includes(day(said.at(-1).date)), { row, want: day(old.date) });
          await shot('messages-search-dates');
        }
        await filterBox.fill('');
        await sleep(500);
      }
      // From and to under Filter (OE-403): the list, the counts and the open conversation are
      // those days' only, on this computer's clock
      {
        const inDays = (from, to) => m => localDay(m.date) >= from && localDay(m.date) <= to;
        const of = id => key.messages.filter(m => m.chat_identifier === id);
        const KARIN = '+14065550107';
        const rows = () => app.eval(() => [...document.querySelectorAll('button')]
          .map(b => b.textContent.match(/([\d,]+) messages? from these dates/)?.[1]).filter(Boolean).map(n => Number(n.replace(/,/g, ''))));
        const header = () => app.eval(() => document.body.innerText.match(/^[\d,]+ messages? (?:from|on|up to) .*$/m)?.[0] ?? null);
        await app.click('Karin Lindqvist');
        check('Filter opens', await app.click('Filter'));
        const spring = inDays('2026-01-01', '2026-03-31');
        const want = key.conversations.map(c => noReactions(of(c.chat_identifier)).filter(spring).length).filter(n => n > 0).sort((a, z) => z - a);
        await app.pickDates('2026-01-01', '2026-03-31');
        await app.waitFor(n => [...document.querySelectorAll('button')].filter(b => /messages? from these dates/.test(b.textContent)).length === n || null, want.length, 15_000);
        const got = (await rows()).sort((a, z) => z - a);
        check(`From and to keep the ${want.length} conversations with messages from those dates, each with how many`, got.join() === want.join(), { got, want });
        const karin = noReactions(of(KARIN)).filter(spring);
        const says = await app.waitForText(new RegExp(`${karin.length} messages from Jan 1, 2026 to Mar 31, 2026`), 10_000);
        const bubbles = (await app.wholeThread(karin.length, 10_000)).length;
        check('the open conversation shows only its messages from them', !!says && bubbles === karin.length, { header: await header(), bubbles, want: karin.length });
        const bar = await app.eval(() => [...document.querySelectorAll('header button')].map(b => `${b.textContent.trim()}${b.classList.contains('hearth-primary-btn') ? ', solid' : ''}`).filter(t => /^Save/.test(t)));
        check('Messages, with dates: Save for the open conversation, and before it one for all that are listed', bar.join(' | ') === `Save ${want.length} conversations | Save ${karin.length} messages, solid`, bar);
        const total = want.reduce((n, m) => n + m, 0).toLocaleString('en-US');
        check('and how many messages they have in all stands by the heading', new RegExp(`^Messages\\s+${total} messages$`, 'm').test(await app.eval(() => document.querySelector('header').innerText)), { total, header: await app.eval(() => document.querySelector('header').innerText) });
        await shot('messages-dates');
        await app.eval(() => [...document.querySelectorAll('button')].find(b => /^Save \d+ messages$/.test(b.textContent.trim()))?.click());
        await app.saveFormats();
        await shot('messages-dates-save');
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));

        // A day without Karin's messages, then one with them again: back to Karin
        const hers = new Set(of(KARIN).map(m => localDay(m.date)));
        const without = [...new Set(key.messages.map(m => localDay(m.date)))].sort().find(d => d > '2026-01-01' && !hers.has(d));
        if (check('the answer key has a day without Karin', !!without)) {
          await app.pickDates(without, without);
          check('a day without her messages leaves her out of the list', !!(await app.waitFor(() => {
            const rows = [...document.querySelectorAll('button')].filter(b => /messages? from these dates/.test(b.textContent));
            return rows.length > 0 && !rows.some(b => b.textContent.startsWith('Karin Lindqvist')) || null;
          }, null, 10_000)), without);
        }
        // One she wrote on, on this computer's clock: which days those are isn't the same everywhere
        const one = noReactions(of(KARIN)).map(m => localDay(m.date)).sort().find(d => d >= '2026-03-30');
        const day = noReactions(of(KARIN)).filter(inDays(one, one)).length;
        const said = new Date(`${one}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        await app.pickDates(one, one);
        check('one day shows that day, in the conversation that was being read', !!(await app.waitForText(new RegExp(`Karin Lindqvist\\s+${day} messages? on ${said}`), 10_000)), { one, day, header: await header() });

        // A message far back in the longest conversation, found while an end date hides many newer ones
        const long = [...key.conversations].sort((a, z) => z.message_count - a.message_count)[0];
        const texts = of(long.chat_identifier);
        const end = localDay(texts[texts.length - 121].date);
        const words = t => (t ?? '').toLowerCase();
        const old = texts.slice(0, 10).find(m => !m.is_reaction && m.text?.length > 20 && !/["|]/.test(m.text)
          && key.messages.filter(x => words(x.text).includes(words(m.text))).length === 1);
        if (check('the answer key has an old message to find', !!old && texts.filter(inDays('2001-01-01', end)).length > 200) && filterBox) {
          await app.pickDates('', end);
          await filterBox.fill(`"${old.text}"`);
          const found = await app.waitFor(t => [...document.querySelectorAll('[data-message-id]')].some(e => e.textContent.includes(t)) || null, old.text, 15_000);
          check('a search opens the conversation at an old message with an end date set', !!found, { end, text: old.text, header: await header() });
          await filterBox.fill('');
        }
        await app.click('Any date');
        check('Any date shows every conversation again', !!(await app.waitFor(n => [...document.querySelectorAll('button')].filter(b => /\d messages?( · .*)?$/.test(b.textContent)).length >= n || null, key.conversations.length, 10_000)));
      }

      // Several conversations: the longest list of formats, and the question about files under it, in a small window too
      {
        await app.click('Select');
        await app.click('Select all');
        const before = await windowSize();
        for (const [w, h, text] of WINDOWS) {
          await size(w, h, text);
          await app.click(`Save ${key.conversations.length} conversations`);
          await app.saveFormats();
          // In the window OpenExtract opens with, people took the first for the only one while the second was under the edge
          if (w === 1100) {
            const modes = await app.eval(() => {
              const box = document.querySelector('[data-save-choices]').getBoundingClientRect();
              return [...document.querySelectorAll('[role=dialog] input[name=save-mode]')].map(i => i.closest('label')).map(l => [l.textContent, l.getBoundingClientRect().bottom <= box.bottom]);
            });
            check('saving several conversations: one file each and everything in one file are both in sight',
              JSON.stringify(modes) === JSON.stringify([['One file per conversation', true], ['Everything in one file', true]]), modes);
          }
          const { picks, spots } = await saveSpots();
          check(`saving several conversations: Save stays put and in view whatever is picked (${w}x${h}, ${text} text)`, picks === 7 && same(spots), { picks, spots });
          // And while its dates change: some, all of them, one day, none picked
          const days = key.messages.map(m => localDay(m.date)).sort();
          for (const [a, z] of [['2026-01-01', '2026-03-31'], [days[0], days.at(-1)], [days[0], days[0]], ['', '']]) {
            await app.pickDates(a, z, { within: '[role=dialog]' });
            spots.push(await at('Save', '[role=dialog]'));
            await sleep(400); // counted
            spots.push(await at('Save', '[role=dialog]'));
          }
          check(`and whichever dates (${w}x${h}, ${text} text)`, same(spots), spots);
          await app.eval(() => document.querySelector('[role=dialog] [data-date]')?.scrollIntoView({ block: 'center' }));
          check(`its dates are in reach there (${w}x${h}, ${text} text)`, await app.eval(() => {
            const box = document.querySelector('[data-save-choices]').getBoundingClientRect();
            return [...document.querySelectorAll('[role=dialog] [data-date], [data-save-count]')].every(e => {
              const r = e.getBoundingClientRect();
              return r.width > 80 && r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right;
            });
          }));
          // Photos and videos only, the last format, can be scrolled to
          await app.eval(() => { const f = document.querySelector('[role=dialog] input[value=pictures]'); f?.click(); f?.scrollIntoView({ block: 'center' }); });
          await sleep(100);
          const seen = await app.eval(() => {
            const [f, box] = [document.querySelector('[role=dialog] input[value=pictures]'), document.querySelector('[data-save-choices]')].map(e => e.getBoundingClientRect());
            return f.top >= box.top && f.bottom <= box.bottom;
          });
          check(`photos and videos only is in reach there (${w}x${h}, ${text} text)`, seen);
          await shot(`save-chats-${w}-${text}`);
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        }
        await size(...before, 'default');
        await app.click('Done');
      }

      // ── Dates: the next box stays where it was ──
      // On People and the Timeline, setting From moved To to another row, and the click meant for it missed
      for (const [screen, ready] of [['People', /Most in touch first/], ['Timeline', /event/], ['Photos', PHOTOS_HEADER]]) {
        await app.open(screen, ready);
        await app.waitFor(() => document.querySelectorAll('[data-date]').length === 2 || null);
        await sleep(800);
        const spots = () => app.eval(() => [...document.querySelectorAll('[data-date]')].map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round).join(); }).join(' '));
        const seen = [await spots()];
        for (const [a, z] of [['2026-03-01', ''], ['2026-03-01', '2026-03-31'], ['', '']]) {
          await app.pickDates(a, z);
          seen.push(await spots());
          await sleep(700);
          seen.push(await spots());
        }
        check(`${screen}: From and to stay put while dates are picked`, new Set(seen).size === 1, seen);
        // And in narrower windows, where the kinds over them on People take two lines, or one once the numbers are smaller
        const [full] = await app.app.evaluate(({ BrowserWindow }) => [BrowserWindow.getAllWindows()[0].getSize()]);
        const moved = [];
        for (const w of [840, 900, 960]) {
          await app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, full[1]]);
          await sleep(300);
          const there = [await spots()];
          for (const [a, z] of [['2026-03-01', '2026-03-31'], ['', '']]) {
            await app.pickDates(a, z);
            await sleep(500);
            there.push(await spots());
          }
          if (new Set(there).size !== 1) moved.push([w, ...there]);
        }
        check(`${screen}: nor in a narrower window`, moved.length === 0, moved);
        await app.app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setSize(...s), full);
        await sleep(300);
      }
      // Picking From goes on to To by itself, and people click To for it: that doesn't close it
      {
        const box = side => `[data-date=${side}]`, open = () => app.eval(() => document.querySelector('[data-day-picker]')?.dataset.dayPicker ?? null);
        const before = await app.eval(() => document.querySelector('[data-date=from]').dataset.day);
        await app.page.click(box('from'));
        await app.page.click('[data-pick="2026-03"]');
        await app.page.click('[data-pick="2026-03-10"]');
        await app.waitFor(() => document.querySelector('[data-day-picker=to]') ? true : null, null, 3000);
        await app.page.click(box('to'));
        await sleep(100);
        const after = await open();
        await app.page.click('[data-pick="2026-03-20"]', { timeout: 2000 }).catch(() => {});
        const got = await app.eval(() => [...document.querySelectorAll('[data-date]')].map(e => e.dataset.day).join(' '));
        check('To, clicked while its calendar has just opened by itself, leaves it open', before === '' && after === 'to' && got === '2026-03-10 2026-03-20', { before, after, got });
        await app.page.click(box('to'));
        const asked = await open();
        await app.page.click(box('to'));
        check('a second click on a box closes its calendar, as ever', asked === 'to' && await open() === null, { asked, now: await open() });
        await app.pickDates('', '');
      }
      // Beside each other when there's room, and under each other when there isn't: all of it can be reached
      {
        const was = await windowSize();
        await app.open('People', /Most in touch first/);
        await app.waitFor(() => document.querySelectorAll('[data-date]').length === 2 || null);
        for (const [w, h, text, wraps] of [...WINDOWS.map(([w, h, text]) => [w, h, text, text === 'larger']), [1100, 750, 'larger', false]]) {
          await size(w, h, text);
          const look = () => app.eval(() => {
            const any = [...document.querySelectorAll('button')].find(b => b.textContent === 'Any date'), boxes = [...document.querySelectorAll('[data-date]')].map(e => e.getBoundingClientRect());
            const all = [...boxes, ...(getComputedStyle(any).visibility === 'visible' ? [any.getBoundingClientRect()] : [])];
            // How far what holds them goes on below them
            return { right: Math.round(Math.max(...all.map(r => r.right))), width: innerWidth, rows: new Set(all.map(r => Math.round(r.top + r.height / 2))).size,
              under: Math.round(any.parentElement.getBoundingClientRect().bottom - Math.max(...boxes.map(r => r.bottom))), all: all.length };
          });
          const none = await look();
          await app.pickDates('2026-03-01', '2026-03-31');
          const some = await look();
          await app.pickDates('', '');
          check(`People: From, to and Any date are in the window (${w}x${h}, ${text} text)`, none.right <= none.width && some.right <= some.width && some.all === 3, { none, some });
          check(`People: on one row when there's room, and no empty line before there's a date (${w}x${h}, ${text} text)`, (wraps ? none.rows > 1 : none.rows === 1 && some.rows === 1) && none.under === 0, { none, some });
        }
        await size(...was, 'default');
        await app.open('Photos', PHOTOS_HEADER);
        await sleep(500);
      }
      // A whole year, and a whole month, in one click
      for (const [clicks, want] of [[['all-2025'], '2025-01-01 2025-12-31'], [['months', '2026-02', 'all-2026-02'], '2026-02-01 2026-02-28']]) {
        for (const s of ['[data-date=from]', ...clicks.map(c => `[data-pick="${c}"]`)]) {
          await app.waitFor(s => { const e = document.querySelector(s); e?.click(); return !!e || null; }, s, 3000);
          await sleep(60);
        }
        const got = await app.eval(() => [...document.querySelectorAll('[data-date]')].map(e => e.dataset.day).join(' ') + (document.querySelector('[data-day-picker]') ? ' still open' : ''));
        check(`"All of" picks ${want}`, got === want, got);
      }

      // ── WhatsApp ──
      // Checked against the answer key when the backup has it. Without it there's no tile and
      // it isn't listed as missing, since most iPhones don't have WhatsApp.
      const waList = await app.api('call', 'list_whatsapp_chats', { udid: key.udid });
      const wa = waList.value?.data;
      if (waKey) {
        check(`WhatsApp tile counts the answer key's ${waTotal} messages`, tiles.WhatsApp === waTotal, { tile: tiles.WhatsApp });
        check(`the engine lists the answer key's ${waKey.chats.length} chats`, wa?.conversations?.length === waKey.chats.length, wa ?? waList);
        check('WhatsApp opens', await timed('screen WhatsApp', () => app.open('WhatsApp', /\d+ chats?/)));
        const waChats = num((await app.text()).match(/([\d,]+) chats?/)?.[1]);
        check(`WhatsApp lists ${waKey.chats.length} chats`, waChats === waKey.chats.length, waChats);
        check('WhatsApp opens on a chat', !!(await app.waitFor(() => document.querySelectorAll('[data-message-id]').length, null, 15_000)));
        // Opens a chat by name and waits for all its messages; returns their bubbles' text by sort.
        const engineChat = c => wa.conversations.find(x => x.chat_jid === c.jid);
        const openChat = async c => {
          const clicked = await app.click(c.name);
          const ids = (await app.api('call', 'get_whatsapp_messages', { udid: key.udid, chat_id: engineChat(c)?.chat_id, offset: 0, limit: 1000 }))
            .value?.data?.messages ?? [];
          const thread = await app.wholeThread(c.message_count), by = new Map(thread.map(m => [m.id, m.text])), shown = thread.length;
          const bubbles = Object.fromEntries(ids.map(m => [m.sort, by.get(m.message_id) ?? null]));
          return { clicked, shown, bubbles, thread, ids: ids.map(m => [m.sort, m.message_id]) };
        };
        // A group: its notices, a reply, reactions, a deleted message, a photo that isn't in the backup.
        const group = waKey.chats.find(c => c.type === 'group' && waOf(c).some(m => m.quoted) && waOf(c).some(m => m.reactions.length))
          ?? waKey.chats.find(c => c.type === 'group');
        if (check('the answer key has a WhatsApp group', !!group)) {
          const g = await openChat(group);
          check(`the group "${group.name}" shows all ${group.message_count} messages`, g.clicked && g.shown === group.message_count, { clicked: g.clicked, shown: g.shown });
          const ms = waOf(group);
          const notices = ms.filter(m => m.notice && m.notice.event !== 'encrypted');
          check('its notices say who made the group and who was added', notices.every(m => (g.bubbles[m.sort] ?? '').includes(
            m.notice.event === 'created' ? `${m.notice.name} created the group` : m.notice.member === 'me' ? 'You were added' : `${m.notice.name} was added`)),
          notices.map(m => g.bubbles[m.sort]));
          const reply = ms.find(m => m.quoted && m.quoted.text);
          check('a reply shows the message it answers', !reply || ((g.bubbles[reply.sort] ?? '').includes(reply.text) && g.bubbles[reply.sort].includes(reply.quoted.text)), reply && g.bubbles[reply.sort]);
          const reacted = ms.filter(m => m.reactions.length);
          check('reactions sit under their messages', reacted.every(m => m.reactions.every(r => (g.bubbles[m.sort] ?? '').includes(r.emoji))), reacted.map(m => g.bubbles[m.sort]));
          const deleted = ms.find(m => m.kind === 'deleted');
          check('a deleted message says so', !deleted || /This message was deleted|You deleted this message/.test(g.bubbles[deleted.sort] ?? ''), deleted && g.bubbles[deleted.sort]);
          const gone = ms.find(m => m.attachment && !m.attachment.available);
          check('a photo that isn\'t in the backup is labelled so', !gone || /not in this backup/.test(g.bubbles[gone.sort] ?? ''), gone && g.bubbles[gone.sort]);
          await shot('whatsapp');
        }
        // A one-to-one chat with voice messages, calls and photos.
        const voiceChat = waKey.chats.find(c => waOf(c).some(m => m.kind === 'audio') && waOf(c).some(m => m.call));
        if (voiceChat) {
          const v = await openChat(voiceChat);
          check(`"${voiceChat.name}" shows all ${voiceChat.message_count} messages`, v.clicked && v.shown === voiceChat.message_count, { shown: v.shown });
          const voices = waOf(voiceChat).filter(m => m.kind === 'audio');
          const playButtons = v.thread.reduce((n, m) => n + m.plays, 0);
          check(`its ${voices.length} voice messages each have a Play button`, playButtons === voices.length, playButtons);
          // Play the last one: the app reads it from the backup and the window's own player must decode it
          await app.showInThread(v.thread.findLast(m => m.plays)?.id);
          await app.eval(() => [...document.querySelectorAll('[data-message-id] button')].filter(b => b.textContent.trim().startsWith('Play voice message')).at(-1)?.click());
          const played = await app.waitFor(() => {
            const a = document.querySelector('[data-message-id] audio');
            return a && Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) : null;
          }, null, 15_000);
          check('a voice message plays in the app, at its length', played === voices.at(-1).attachment.duration
            && !/can't play here/.test(await app.text()), { played, want: voices.at(-1).attachment.duration });
          const calls = waOf(voiceChat).filter(m => m.call);
          check('calls show what happened', calls.every(m => /call/i.test(v.bubbles[m.sort] ?? '') && (m.call.outcome !== 'missed' || /Missed/.test(v.bubbles[m.sort]))),
            calls.map(m => v.bubbles[m.sort]));
          // Pictures load as they scroll near: bring each photo into view and wait for it
          const photoIds = waOf(voiceChat).filter(m => m.kind === 'image' && m.attachment.available)
            .map(m => (v.ids ?? []).find(([sort]) => sort === m.sort)?.[1]);
          let loadedPhotos = 0;
          for (const id of photoIds) {
            await app.showInThread(id);
            if (await app.waitFor(id => [...(document.querySelector(`[data-message-id="${id}"]`)?.querySelectorAll('img') ?? [])]
              .some(i => i.complete && i.naturalWidth > 0) || null, id, 15_000)) loadedPhotos++;
          }
          check(`its ${photoIds.length} photos load`, photoIds.length > 0 && loadedPhotos === photoIds.length, loadedPhotos);
          await shot('whatsapp-voice');
        }
        // A shared location with WhatsApp's map preview, a document, and starred messages.
        const placeChat = waKey.chats.find(c => waOf(c).some(m => m.kind === 'shared_location'));
        if (placeChat) {
          const p = await openChat(placeChat);
          check(`"${placeChat.name}" shows all ${placeChat.message_count} messages`, p.clicked && p.shown === placeChat.message_count, { shown: p.shown });
          const place = waOf(placeChat).find(m => m.kind === 'shared_location');
          check('a shared location shows its place', (p.bubbles[place.sort] ?? '').includes(place.location.place ?? 'Location'), p.bubbles[place.sort]);
          await app.showInThread(p.ids.find(([sort]) => sort === place.sort)?.[1]);
          const map = await app.waitFor(() => [...document.querySelectorAll('[data-message-id] img')].some(i => i.complete && i.naturalWidth > 0) || null, null, 20_000);
          check('its map preview loads', !!map);
          const doc = waOf(placeChat).find(m => m.kind === 'document');
          check('a document shows its name', !doc || (p.bubbles[doc.sort] ?? '').includes(doc.attachment.name.replace(/\.pdf$/, '')), doc && p.bubbles[doc.sort]);
          const starred = p.thread.filter(m => m.starred).length;
          check('starred messages are marked', starred === waOf(placeChat).filter(m => m.starred).length, starred);
          await shot('whatsapp-location');
          // Its Media view: the document is listed under Documents, by its name
          if (doc) {
            await app.click('Media', { within: '[aria-label=Show]' });
            await app.waitFor(() => document.querySelector('[aria-label^="What to show"]') ? true : null, null, 15_000);
            await app.click('Documents', { within: '[aria-label^="What to show"]' });
            const listed = await app.waitFor(name => [...document.querySelectorAll('section li')].some(li => li.textContent.includes(name)) || null,
              doc.attachment.name.replace(/\.pdf$/, ''), 10_000);
            check('its Media view lists the document under Documents', !!listed);
            await shot('whatsapp-media-documents');
            await app.click('Messages', { within: '[aria-label=Show]' });
          }
        }
      } else if (wa?.conversations?.length) {
        check('WhatsApp opens', await timed('screen WhatsApp', () => app.open('WhatsApp', /\d+ chats?/)));
        const waChats = num((await app.text()).match(/([\d,]+) chats?/)?.[1]);
        check(`WhatsApp lists the engine's ${wa.conversations.length} chats`, waChats === wa.conversations.length, waChats);
        check('WhatsApp opens on a chat', !!(await app.waitFor(() => document.querySelectorAll('[data-message-id]').length, null, 15_000)));
        await shot('whatsapp');
      } else {
        check('the engine says calmly that WhatsApp isn\'t in this backup', waList.value?.success === true && wa?.empty_reason === 'not_in_backup' && !wa?.error && Array.isArray(wa?.conversations), wa ?? waList);
        await app.home();
        const listed = await app.eval(() => [...document.querySelectorAll('span')].some(s => s.textContent.trim() === 'WhatsApp'));
        check('no WhatsApp tile, and not listed as missing', !('WhatsApp' in tiles) && !listed, { tiles });
      }

      // ── Photos ──
      check('Photos opens', await timed('screen Photos', () => app.open('Photos', PHOTOS_HEADER)));
      const photoCount = async () => num((await app.text()).match(PHOTOS_HEADER)?.[1]);
      const photoHeader = await photoCount();
      check(`Photos says ${key.photos.length} photos`, photoHeader === key.photos.length, photoHeader);
      const albums = {};
      for (const p of key.photos) for (const a of p.albums) albums[a] = (albums[a] || 0) + 1;
      // An album button reads "<name><count>", e.g. "Portland20".
      const buttons = await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()));
      const albumMismatch = Object.entries(albums).filter(([a, n]) => !buttons.includes(`${a}${n}`));
      check('every album is listed with its photo count', albumMismatch.length === 0 && buttons.includes(`All Photos${key.photos.length}`), { albumMismatch });
      // Favorites: the favorites All Photos lists (nothing in the made-up backups is hidden).
      const favorites = key.photos.filter(p => p.favorite && !p.trashed).length;
      check(`Favorites is listed with its ${favorites} photos`, buttons.includes(`Favorites${favorites}`), buttons.find(b => b.startsWith('Favorites')));
      const grid = await timed('photos grid paged to the end', () => app.walkPhotos());
      const unique = new Set(grid.photos.map(p => p.key)).size;
      const counts = {};
      for (const p of grid.photos) counts[p.shows] = (counts[p.shows] || 0) + 1;
      const { photos: seen, ...way } = grid;
      check(`photo grid pages to all ${key.photos.length}, no duplicates, no errors`, seen.length === key.photos.length && unique === seen.length
        && grid.order.length === 0 && !grid.error, { seen: seen.length, unique, ...way });
      check('every thumbnail loads', !counts.failed && !counts.spinner && grid.blank === 0, counts);
      const hearts = seen.filter(p => p.favorite).length;
      check(`a heart on each of the ${favorites} favorites, as on the iPhone`, hearts === favorites, hearts);
      await app.eval(() => window.__photos.go(0));
      await shot('photos');
      // The Show menu: the title line and Save count what's left, not the whole backup
      const kinds = (await app.api('call', 'list_photos', { udid: key.udid, offset: 0, limit: 1 })).value?.data?.kinds ?? {};
      const videos = kinds.video ?? 0;
      const stills = (kinds.photo ?? 0) + (kinds.live_photo ?? 0) + (kinds.screenshot ?? 0);
      check('the engine says how many of each kind there are', stills + videos === key.photos.length, kinds);
      for (const [kind, want] of [['video', videos], ['photo', stills]]) {
        await app.page.selectOption('select[aria-label=Show]', kind);
        await sleep(400);
        const label = await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => /^Save(?! all)/.test(t)));
        check(`Show ${kind}: the title line and Save say ${want}`, (await photoCount()) === want
          && (want === 0 ? label === 'Save' : label === `Save ${want.toLocaleString('en-US')} ${kind}${want === 1 ? '' : 's'}`), { count: await photoCount(), label });
      }
      await app.page.selectOption('select[aria-label=Show]', 'all');
      await sleep(400);
      // Tick twelve, one by one: what's ticked is saved from the right end, and nothing moves as the count grows
      {
        const bars = [];
        for (let i = 0; i < 12; i++) {
          await app.eval(place => document.querySelector(`[data-photo][aria-posinset="${place}"] button`).click(), i + 1);
          await app.waitFor(l => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === l) || null, `Save ${i + 1} selected`, 5000);
          bars.push(await saveBar());
        }
        check('Photos, with some ticked: one button, solid, for those', bars.at(-1).map(b => b.says).join() === 'Save 12 selected' && bars.at(-1)[0].solid, bars.at(-1));
        check("Photos: Save doesn't move as more are ticked", bars.every(b => b.map(x => x.at).join() === bars[0].map(x => x.at).join()), bars.map(b => b.map(x => x.at)));
        await shot('photos-picked');
        await app.click('Cancel');
      }
      // Open one photo full size.
      await app.eval(() => document.querySelector('[data-photo]')?.click());
      const big = await app.waitFor(() => [...document.querySelectorAll('img')].some(i => i.naturalWidth >= 800), null, 20_000);
      check('a photo opens full size', !!big);
      await shot('photo-viewer');
      await app.page.keyboard.press('Escape');
      await sleep(300);

      // ── People ──
      check('People opens', await timed('screen People', () => app.open('People', /Most in touch first/)));
      const people = await app.text();
      check('People lists the most-messaged person first', /Most in touch first[\s\S]*Theo Navarro/.test(people));
      check(`Karin's page says the same ${karins} messages`, await app.click('Karin Lindqvist')
        && !!(await app.waitForText(new RegExp(`\\b${karins} messages?\\b`), 15_000)), (await app.text()).slice(0, 600));
      check('a person opens with their history', await app.click('Theo Navarro') && !!(await app.waitForText(/Open conversation/, 10_000)));
      check("a person's history is one scrolling list, no pages", !!(await app.waitForText(/That's all [\d,]+ (messages|calls)/, 10_000))
        && !/page \d+ of \d+|Older →/.test(await app.text()));
      // Whoever is picked and whatever is shown, Save is in the same place; so are Save and Cancel in
      // its window whatever is picked there, in the smallest window and with the largest text too.
      {
        const before = await windowSize();
        for (const [w, h, text] of WINDOWS) {
          await size(w, h, text);
          const people = [];
          for (const name of ['Karin Lindqvist', 'Lucía Navarro', 'Theo Navarro']) { await app.click(name); await sleep(300); people.push(await at('Save', 'body')); }
          const kinds = [];
          for (let i = 0; i < 3; i++) {
            await app.eval(i => document.querySelectorAll('[aria-label=Show] button')[i]?.click(), i);
            await sleep(200);
            kinds.push(await at('Save', 'body'));
          }
          await app.eval(() => document.querySelector('[aria-label=Show] button')?.click());
          await sleep(200);
          check(`People: Save stays put whoever and whatever is picked (${w}x${h}, ${text} text)`, same([...people, ...kinds]), { people, kinds });
          // The list was squeezed to nothing there, and the dates lay below the edge with nothing to scroll
          const half = () => app.eval(() => {
            const list = document.querySelector('[data-scroll-root]'), pane = list.parentElement, [p, l] = [pane, list].map(e => e.getBoundingClientRect());
            const seen = e => { const r = e.getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= Math.min(p.bottom, innerHeight) + 1; };
            return { spare: pane.scrollHeight - pane.clientHeight, at: Math.round(pane.scrollTop), dates: [...pane.querySelectorAll('[data-date]')].every(seen), list: Math.round(Math.min(l.bottom, innerHeight) - Math.max(l.top, p.top)) };
          });
          const top = await half();
          if (text === 'default') check(`a person's page has room for it all, and only its list scrolls (${w}x${h})`, top.spare <= 0 && top.dates && top.list >= 120, top);
          else {
            await app.page.mouse.move(460, 220);
            await app.page.mouse.wheel(0, 900);
            const down = await app.waitFor(() => { const p = document.querySelector('[data-scroll-root]').parentElement; return p.scrollTop > 0 && p.scrollTop >= p.scrollHeight - p.clientHeight - 1 ? true : null; }, null, 5_000);
            await sleep(300);
            const low = await half();
            await shot('people-large-text-scrolled');
            check(`with no room for it all, a turn of the wheel brings the dates and the list into view (${w}x${h}, ${text} text)`, !!down && low.dates && low.list >= 119, { top, low });
            await app.click('Karin Lindqvist');
            await sleep(300);
            check('and the next person starts at the top', (await half()).at === 0, await half());
            await app.click('Theo Navarro');
            await sleep(300);
          }
          await app.click('Save everything');
          await app.saveFormats();
          const { picks, spots } = await saveSpots();
          check(`the Save window's Save stays put whatever is picked (${w}x${h}, ${text} text)`, picks > 5 && same(spots), { picks, spots });
          if (w === 800) await shot(`save-window-${text}`);
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        }
        await size(...before, 'default');
        await app.eval(() => document.querySelector('[aria-label=Show] button')?.click());
      }
      // Someone there are only messages with: nothing to choose in the Save window, whose title says what it is
      {
        const only = await app.eval(async () => {
          for (const row of [...document.querySelectorAll('button')].filter(b => b.querySelector('[data-initials]') && /^[\d,]+ messages$/.test(b.innerText.split('\n').at(-1)))) {
            row.click();
            await new Promise(r => setTimeout(r, 400));
            const chips = [...document.querySelectorAll('[aria-label=Show] button')].map(b => b.innerText.trim());
            if (chips.length > 1 && chips.slice(1).every(c => /messages?$|photos?$/.test(c))) return { name: row.innerText.split('\n').at(-2), many: chips[1], chips };
          }
          return null;
        });
        if (check('someone in People has only messages', !!only)) {
          await app.click(`Save ${only.many}`);
          await app.saveFormats();
          const dialog = await app.eval(() => {
            const d = document.querySelector('[role=dialog]');
            return { title: d?.querySelector('h2').innerText.trim(), choices: d?.querySelectorAll('[aria-label="What to save"]').length, text: d?.innerText };
          });
          check(`with only messages between you, the Save window has nothing to choose and says "Save ${only.many}"`, dialog.choices === 0
            && dialog.title === `Save ${only.many} with ${only.name}` && /Only your messages/.test(dialog.text) && !/Everything/.test(dialog.text), { only, ...dialog });
          await shot('people-only-messages');
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        }
        await app.click('Theo Navarro');
        await app.waitForText(/Save everything/, 10_000);
      }
      check('"Open conversation" goes to the thread', await app.click('Open conversation') && !!(await app.waitForText(/Theo Navarro/, 10_000)));
      if (waKey) {
        // Someone who writes on both: their texts and WhatsApp chat on one page, matched by number.
        const both = waKey.chats.find(c => c.type === 'individual' && c.contact && key.conversations.some(t => t.chat_identifier === c.handle));
        if (both) {
          await app.open('People', /Most in touch first/);
          const wants = `${both.message_count} WhatsApp message`;
          check(`${both.name}'s page has their texts and their WhatsApp`, await app.click(both.name)
            && !!(await app.waitFor(w => document.body.innerText.includes(w) && /\d+ messages?/.test(document.body.innerText), wants, 10_000)), wants);
          check('"Open WhatsApp chat" goes to the chat', await app.click('Open WhatsApp chat') && !!(await app.waitForText(/\d+ chats?/, 10_000)));
        }
        // Someone only on WhatsApp is a person too.
        const outsider = waKey.chats.find(c => c.type === 'individual' && !c.contact);
        if (outsider) {
          await app.open('People', /Most in touch first/);
          check(`${outsider.name}, only on WhatsApp, is in People`, (await app.text()).includes(outsider.name));
        }
      }

      // A saved card of someone you were never in touch with is found there too, and opens in the address book
      const everyoneThere = JSON.stringify([key.conversations, key.calls, key.voicemails, key.whatsapp?.chats]), digits = s => s.replace(/\D/g, '').slice(-10);
      const onlyACard = key.contacts.find(c => c.first && c.last && !c.phones.some(p => everyoneThere.includes(digits(p))) && !c.emails.some(e => everyoneThere.includes(e)));
      if (check('the answer key has a card of someone you were never in touch with', !!onlyACard)) {
        const name = `${onlyACard.first} ${onlyACard.last}`;
        await app.open('People', /Most in touch first/);
        await app.page.fill('.titlebar input[type=search]', name);
        const found = await app.waitFor(n => [...document.querySelectorAll('[data-list-row]')].find(b => b.innerText.startsWith(n))?.innerText ?? null, name, 10_000);
        check(`People: a search for ${name} finds the saved card`, !!found && !/No one matches/.test(await app.text()), found);
        check('and a click opens it in the address book', await app.click(name) && !!(await app.waitFor(n => document.querySelector('.hearth-card[class*="!bg-accent-wash"]')?.innerText.includes(n) || null, name, 10_000)));
      }

      // ── Address book ──
      check('Address book opens', await timed('screen Address book', () => app.open('Address book', /\d+ cards?/)));
      const cards = num((await app.text()).match(/([\d,]+) cards?/)?.[1]);
      check(`Address book has ${key.contacts.length} cards`, cards === key.contacts.length, cards);
      // Drawn a part at a time as you scroll, so tens of thousands of cards can't crash the window (OE-319)
      const drawn = await app.eval(() => document.querySelectorAll('.grid > .hearth-card').length);
      check('the address book draws its first cards only, more as you scroll', drawn === Math.min(key.contacts.length, 150), { drawn, cards: key.contacts.length });
      const firstWithHistory = await app.eval(() => {
        const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim().startsWith('See history'));
        let el = b; for (let i = 0; i < 6 && el && !/\+\d/.test(el.innerText); i++) el = el.parentElement;
        return el?.innerText.split('\n').find(l => l.trim() && !/^[A-Z]$/.test(l.trim()))?.trim();
      });
      check('"See history" opens that person in People', await app.click('See history') && !!(await app.waitFor(n => /Most in touch first/.test(document.body.innerText) && /Open conversation|Save everything/.test(document.body.innerText) && document.body.innerText.includes(n), firstWithHistory, 10_000)), firstWithHistory);

      // ── Calls ──
      check('Calls opens', await timed('screen Calls', () => app.open('Calls', /\d+ calls?/)));
      const calls = num((await app.text()).match(/([\d,]+) calls?/)?.[1]);
      check('Calls count matches its home tile', calls === tiles.Calls, { calls, tile: tiles.Calls });
      // Drawn a part at a time as you scroll, like the address book's cards: with thousands, each letter typed froze the window
      const rows = await app.eval(() => document.querySelectorAll('table tbody tr').length);
      check('the call list draws its first rows only', rows === Math.min(calls, 150), { rows, calls });
      const atEnd = await app.waitFor(n => {
        const pane = document.querySelector('table').parentElement;
        pane.scrollTop = pane.scrollHeight;
        return document.querySelectorAll('table tbody tr').length === n ? Math.round(pane.scrollTop) : null;
      }, calls, 15_000);
      check('and the rest as you scroll down', atEnd !== null, await app.eval(() => document.querySelectorAll('table tbody tr').length));
      // Only a call that came in is "Missed"
      const went = await app.eval(() => { const n = {}; for (const r of document.querySelectorAll('table tbody tr')) { const k = r.children[3].innerText.trim(); n[k] = (n[k] ?? 0) + 1; } return n; });
      const of = (outgoing, answered) => key.calls.filter(c => c.outgoing === outgoing && !!c.answered === answered).length || undefined;
      if (key.calls.length) check('each call is called what it was', went.Incoming === of(false, true) && went.Missed === of(false, false) && went.Outgoing === of(true, true) && went['Outgoing, not answered'] === of(true, false), went);
      if (atEnd) {
        // A search leaves the list at its top, where its first matches are
        const box = '.titlebar input[type=search]', top = () => app.eval(() => Math.round(document.querySelector('table').parentElement.scrollTop));
        await app.page.fill(box, 'incoming');
        await app.waitForText(/[\d,]+ of [\d,]+ calls/, 10_000);
        check('a search starts from the top of the call list', (await top()) === 0, { top: await top(), before: atEnd });
        await app.page.fill(box, '');
        await app.waitFor(() => !/ of [\d,]+ calls/.test(document.body.innerText) || null, null, 10_000);
      }
      // A click on a heading sorts by it, a second the other way
      const firsts = () => app.eval(() => [...document.querySelectorAll('table tbody tr')].map(r => r.children[0].innerText.split('\n')[0].trim()));
      await app.click('Who');
      const byWho = await firsts(), noName = byWho.findIndex(n => !/\p{L}/u.test(n));
      check('Calls: Who sorts them by name, each one\'s together, and the numbers without a name after them',
        byWho.filter((n, i) => n !== byWho[i - 1]).length === new Set(byWho).size && (noName === -1 || byWho.slice(noName).every(n => !/\p{L}/u.test(n))), byWho.slice(0, 20));
      await app.click('Who');
      const other = await firsts();
      check('and a second click the other way', other[0] !== byWho[0] && await app.eval(() => document.querySelector('th[aria-sort]').getAttribute('aria-sort')) === 'descending', { byWho: byWho[0], other: other[0] });
      await shot('calls');

      // ── Notes ──
      check('Notes opens', await timed('screen Notes', () => app.open('Notes', /\d+ notes?/)));
      const notes = num((await app.text()).match(/([\d,]+) notes?/)?.[1]);
      check(`Notes counts ${keptNotes} notes`, notes === keptNotes, notes);
      const tagged = await app.eval(() => { const list = [...document.querySelectorAll('button')].filter(b => b.querySelector('.line-clamp-2')); return [list.length, list.filter(b => /Recently Deleted/.test(b.innerText)).length]; });
      check('and lists the deleted ones too, tagged', tagged[0] === key.notes.length && tagged[1] === key.notes.length - keptNotes, tagged);
      const sample = [...key.notes].sort((a, z) => z.modified.localeCompare(a.modified))[1];
      check('a note opens', await app.click(sample.title));
      // The iPhone's folder follows the date, but not the standard one or Recently Deleted
      const folders = await app.eval(() => Object.fromEntries([...document.querySelectorAll('button[data-list-row]')].map(b => b.innerText.split('\n')).map(([title, day]) => [title.trim(), day.split(' · ')[1] ?? null])));
      const inFolders = Object.fromEntries(key.notes.map(n => [n.title, ['Notes', 'Recently Deleted'].includes(n.folder) ? null : n.folder]));
      check('each note says the folder it is in', Object.entries(inFolders).every(([title, folder]) => folders[title] === folder), { folders, inFolders });
      const [created, edited] = [sample.created, sample.modified].map(iso => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
      const dated = `Created ${created}${edited === created ? '' : ` · Edited ${edited}`}`;
      check('the open note says when it was created and edited', (await app.text()).includes(dated), dated);
      const wasSize = await windowSize(), corners = [];
      for (const [w, h, text] of WINDOWS) {
        await size(w, h, text);
        const spot = await app.eval(() => {
          const box = [...document.querySelectorAll('h2')].at(-1).parentElement.getBoundingClientRect(), dates = [...document.querySelectorAll('span')].filter(e => /^(· )?(Created|Edited) /.test(e.textContent) && !e.children.length).map(e => e.getBoundingClientRect());
          return { pane: [Math.round(box.left), Math.round(box.right)], dates: dates.map(r => [Math.round(r.left), Math.round(r.right)]) };
        });
        corners.push({ w, text, ...spot });
      }
      await size(...wasSize, 'default');
      check('and its dates fit, in a small window with large text too', corners.every(c => c.dates.length > 0 && c.dates.every(([left, right]) => left >= c.pane[0] && right <= c.pane[1])), corners);
      const body = sample.text.split('\n').filter(Boolean).slice(-1)[0];
      check('the note shows its text', !!(await app.waitFor(t => document.body.innerText.includes(t), body, 10_000)), body);

      // ── Voicemail ──
      check('Voicemail opens', await timed('screen Voicemail', () => app.open('Voicemail', /\d+ voicemails?/)));
      // The screen opens on the Voicemail list (Spam and Deleted have tabs of their own)
      const inVoicemailList = key.voicemails.filter(v => (v.folder ?? 'voicemail') === 'voicemail').length;
      const vms = num((await app.text()).match(/([\d,]+) voicemails?/)?.[1]);
      check(`Voicemail has ${inVoicemailList}`, vms === inVoicemailList, vms);
      // (The answer key has transcripts, but backupgen doesn't write them into the backup.)
      const vm = [...key.voicemails].sort((a, z) => z.date.localeCompare(a.date)).find(v => v.contact);
      await app.click(vm.contact);
      const mmss = `0:${String(vm.duration).padStart(2, '0')}`;
      check('a voicemail opens with its length', !!(await app.waitFor(t => document.body.innerText.split(t).length > 2, mmss, 10_000)), mmss);
      const play = await app.waitFor(() => !!document.querySelector('button[aria-label=Play]'), null, 20_000);
      check('a voicemail\'s audio loads and can play', !!play && !/Couldn't read the voicemail/.test(await app.text()));
      await shot('voicemail');
      // The lowest one still whole in the list, opened: all of it shows without scrolling
      const lowest = await app.eval(() => {
        document.querySelector('[data-list-item] button[aria-expanded=true]')?.click();
        return new Promise(done => setTimeout(() => {
          const pane = document.querySelector('[data-list-item] button[aria-expanded]').closest('.overflow-y-auto');
          pane.scrollTop = 0;
          const edge = pane.getBoundingClientRect().bottom;
          const row = [...pane.querySelectorAll('[data-list-item] button[aria-expanded]')].filter(b => b.getBoundingClientRect().bottom <= edge).at(-1);
          row.click();
          done(Math.round(edge - row.getBoundingClientRect().bottom));
        }, 300));
      });
      const whole = await app.waitFor(() => {
        const row = document.querySelector('[data-list-item=open]'), pane = row.closest('.overflow-y-auto').getBoundingClientRect();
        const r = row.getBoundingClientRect(), play = !!row.querySelector('button[aria-label=Play]');
        return play && r.top >= pane.top - 1 && r.bottom <= pane.bottom + 1 ? { under: Math.round(pane.bottom - r.bottom) } : null;
      }, null, 10_000);
      check('a voicemail opened low in the window shows its player and its words', !!whole, { lowest, whole });
      if (inVoicemailList > 1) {
        const opening = await saveBar(), voicemails = `${inVoicemailList} voicemail${inVoicemailList === 1 ? '' : 's'}`;
        if (key.voicemails.length > inVoicemailList) checkBar('Voicemail, as it opens', opening, /^Save all$/, new RegExp(`^Save ${voicemails}$`));
        check('Voicemail: no Select, as the circles are there from the start', !await app.eval(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Select')));
        // The first one's circle, and with Shift the last one's: every one in between is picked
        const circles = await app.eval(() => {
          const all = [...document.querySelectorAll('[data-pick]')];
          all[0].click();
          all.at(-1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
          return all.length;
        });
        check('voicemails can be picked to save, a range with Shift', circles === inVoicemailList
          && !!(await app.waitFor(l => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === l), `Save ${inVoicemailList} selected`, 5000)), circles);
        const ticked = await saveBar();
        check('Voicemail, with some ticked: one button, solid, in Save\'s place', ticked.length === 1 && /^Save \d+ selected$/.test(ticked[0].says)
          && ticked[0].solid && ticked[0].right === opening.at(-1).right, { opening, ticked });
        await shot('voicemail-picked');
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        check('Escape lets go of them', !!await app.waitFor(() => !document.querySelector('[data-pick][aria-pressed=true]') || null, null, 5_000));
      }

      // ── The Save that says its number, in the smallest window with the largest text ──
      {
        const before = await windowSize();
        /** Every button in the screen's header is in the window, and none is over another or over the title. */
        const fits = async where => {
          await app.waitFor(() => [...document.querySelectorAll('[data-save-buttons] button')].some(b => /^Save [\d,]+ /.test(b.textContent.trim())), null, 20_000);
          const seen = await app.eval(() => {
            const bar = document.querySelector('[data-save-buttons]').closest('.border-b');
            const all = [...bar.querySelectorAll('h1, button')].map(e => ({ says: e.textContent.trim(), ...e.getBoundingClientRect().toJSON() }));
            const over = (a, z) => a.left < z.right - 1 && z.left < a.right - 1 && a.top < z.bottom - 1 && z.top < a.bottom - 1;
            return { width: innerWidth, out: all.filter(e => e.left < 0 || e.right > innerWidth).map(e => e.says), over: all.flatMap((a, i) => all.slice(i + 1).filter(z => over(a, z)).map(z => `${a.says} / ${z.says}`)), says: all.map(e => e.says) };
          });
          check(`${where}: the buttons fit`, seen.out.length === 0 && seen.over.length === 0, seen);
        };
        await size(...WINDOWS.at(-1));
        await app.open('Web history', /Most Visited Sites|Browsing Activity/);
        await app.click('View Full History');
        await fits('Web history, every visit');
        await app.open('Timeline', /[\d,]+ events/);
        while (await app.eval(() => { const b = [...document.querySelectorAll('button[aria-pressed=true]')].find(b => !/^WhatsApp/.test(b.textContent.trim())); b?.click(); return !!b; })) await sleep(200);
        await fits('Timeline, only WhatsApp');
        // Ticked: nothing in the lists runs out at the side either, nor is a circle over its item's words
        for (const [tile, ready, open] of [
          ['Address book', /\d+ cards?/], ['Voicemail', /\d+ voicemails?/], ['Voice Memos', /\d+ recordings?/],
          ['Messages', /\d+ conversations/, 'Photos'], ['Messages', /\d+ conversations/, 'Documents'], ['Messages', /\d+ conversations/, 'Voice messages'],
        ].filter(([tile]) => tile in tiles)) {
          await app.open(tile, ready);
          if (open) {
            await app.click('Media', { within: '[aria-label=Show]' });
            await app.waitFor(() => document.querySelector('[aria-label^="What to show from"]') || null, null, 15_000);
            if (!await app.eval(k => { const b = [...document.querySelectorAll('[aria-label^="What to show from"] button')].find(b => b.textContent.startsWith(k)); b?.click(); return !!b; }, open)) continue;
            await sleep(300);
          }
          const ticked = await app.eval(() => { const all = [...document.querySelectorAll('[data-pick]')].slice(0, 2); all.forEach(c => c.click()); return all.length; });
          if (open && !ticked) continue; // the chat has none of these
          const where = open ? `${tile}, a chat's ${open.toLowerCase()}` : tile;
          await fits(`${where}, ${ticked} ticked`);
          const lists = await app.eval(() => {
            const pane = document.querySelector('[data-list-item]').closest('.overflow-y-auto'), edge = pane.getBoundingClientRect();
            const beside = [...pane.querySelectorAll('li [data-pick], .border-b [data-pick]')].filter(c => c.getBoundingClientRect().right > c.nextElementSibling.getBoundingClientRect().left + 9);
            return { wide: pane.scrollWidth - pane.clientWidth, out: [...pane.querySelectorAll('[data-list-item]')].filter(i => i.getBoundingClientRect().right > edge.right + 1).length, over: beside.length };
          });
          check(`${where}: the list fits too, with its circles`, ticked > 0 && lists.wide <= 0 && lists.out === 0 && lists.over === 0, { ticked, ...lists });
        }
        await size(...before, 'default');
      }

      // ── Podcasts ──
      // Like WhatsApp: shown only when the backup has a Podcasts library (the engine's list
      // decides which way to check). maren has none, so no tile and not listed as missing.
      const podList = await app.api('call', 'list_podcasts', { udid: key.udid });
      const pods = podList.value?.data;
      if (pods?.podcasts?.length) {
        check('Podcasts opens', await timed('screen Podcasts', () => app.open('Podcasts', /\d+ podcasts?/)));
        const shows = num((await app.text()).match(/([\d,]+) podcasts?/)?.[1]);
        check(`Podcasts lists the engine's ${pods.podcasts.length} shows`, shows === pods.podcasts.length, shows);
        check('Podcasts opens on the listening history or a show', !!(await app.waitForText(/Listening history/, 10_000)));
        check('Podcasts says once, calmly, that episode audio isn\'t in backups',
          (await app.text()).split("Episode audio isn't kept in iPhone backups").length === 2);
        const followed = pods.podcasts.find(p => p.followed && p.title);
        if (followed) {
          check('a followed show opens with its episodes', await app.click(followed.title)
            && !!(await app.waitForText(/All episodes/, 10_000)));
        }
        check('no podcast artwork or feed is fetched', !(await app.eval(() => [...document.images].some(i => /^https?:/.test(i.src)))));
        await shot('podcasts');
      } else {
        check('the engine says calmly that Podcasts isn\'t in this backup', podList.value?.success === true && pods?.empty_reason === 'not_in_backup' && !pods?.error && Array.isArray(pods?.podcasts), pods ?? podList);
        await app.home();
        const listed = await app.eval(() => [...document.querySelectorAll('span')].some(s => s.textContent.trim() === 'Podcasts'));
        check('no Podcasts tile, and not listed as missing', !('Podcasts' in tiles) && !listed, { tiles });
      }

      // ── Voice Memos ──
      // Like Podcasts: shown only when the backup has recordings, Recently Deleted ones too (the
      // engine's list decides which way to check), and never listed as missing, since many iPhones
      // never record one.
      const vmList = await app.api('call', 'list_voice_memos', { udid: key.udid });
      const vmData = vmList.value?.data;
      const memos = vmData?.voice_memos ?? [];
      const kept = memos.filter(m => !m.is_deleted);
      if (memos.length) {
        check('Voice Memos opens', await timed('screen Voice Memos', () => app.open('Voice Memos', /\d+ recordings?/)));
        // It opens on All Recordings, or on Recently Deleted when every recording is there
        const opensOn = kept.length || memos.length;
        const shownMemos = num((await app.text()).match(/([\d,]+) recordings?/)?.[1]);
        check(`Voice Memos lists the engine's ${opensOn} recordings`, shownMemos === opensOn, shownMemos);
        // The tile counts those not in Recently Deleted, with no number when every one is
        check('the Voice Memos tile counts them', tiles['Voice Memos'] === (kept.length || null), { tile: tiles['Voice Memos'] });
        if (Array.isArray(key.voice_memos)) {
          const keyKept = key.voice_memos.filter(m => !m.is_deleted).length;
          check(`the engine has the answer key's ${keyKept} recordings`, keyKept === kept.length, { key: keyKept, engine: kept.length });
        }
        // A recording whose audio is in the backup plays in the window's own player, at its length
        const playable = kept.find(m => m.audio_available && m.title);
        if (playable) {
          await app.click(playable.title);
          const played = await app.waitFor(() => {
            const a = document.querySelector('section audio');
            return a && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null;
          }, null, 15_000);
          check('a recording plays in the app, at its length', !!played && Math.abs(played - (playable.duration_seconds ?? 0)) < 1.5
            && !/can't play here/.test(await app.text()), { played, want: playable.duration_seconds });
        }
        // The lowest one still whole in the window, opened: its player and its button show without scrolling
        const low = await app.eval(() => {
          document.querySelector('section button[aria-expanded=true]')?.click();
          return new Promise(done => setTimeout(() => {
            const pane = document.querySelector('section[aria-label]');
            pane.scrollTop = 0;
            const edge = pane.getBoundingClientRect().bottom;
            const row = [...pane.querySelectorAll('li button[aria-expanded]')].filter(b => b.getBoundingClientRect().bottom <= edge && !/Kept in iCloud only|Audio not in/.test(b.innerText)).at(-1);
            row?.click();
            done(row ? Math.round(edge - row.getBoundingClientRect().bottom) : null);
          }, 300));
        });
        const room = low === null ? null : await app.waitFor(() => {
          const pane = document.querySelector('section[aria-label]'), li = pane.querySelector('[data-list-item=open]');
          const ends = [li?.querySelector('audio'), li?.querySelector('button[aria-label^="Open "]')].map(e => e && Math.round(pane.getBoundingClientRect().bottom - e.getBoundingClientRect().bottom));
          return ends.every(e => e != null && e >= 0) ? ends : null;
        }, null, 10_000);
        check('a recording opened low in the window shows its player and its button', low === null || !!room, { low, room });
        const circles = await app.eval(() => document.querySelectorAll('section [data-pick]').length);
        check('every recording whose sound is in the backup has a circle, and no other', circles === kept.filter(m => m.audio_available).length, circles);
        // One kept in iCloud only says so, calmly, without a player
        const cloud = kept.find(m => !m.audio_available && m.audio_missing_reason === 'in_icloud_only' && m.title);
        if (cloud) {
          await app.click(cloud.title);
          check('a recording kept in iCloud only says so', !!(await app.waitForText(/kept in iCloud only, so it isn't in the backup/, 10_000)));
        }
        const transcribed = kept.find(m => m.has_transcript && m.audio_available && m.title);
        if (transcribed) {
          await app.click(transcribed.title);
          check('a transcribed recording shows its transcript', !!(await app.waitFor(() => /Transcript/.test(document.body.innerText)
            && !/Reading the transcript/.test(document.body.innerText), null, 10_000)));
        }
        if (memos.length > kept.length) {
          check('Recently Deleted lists the deleted recordings', await app.click('Recently Deleted')
            && !!(await app.waitForText(/deleted on the iPhone that are still in this backup/, 10_000)));
        }
        check('no image is fetched from the web', !(await app.eval(() => [...document.images].some(i => /^https?:/.test(i.src)))));
        await shot('voice-memos');
      } else {
        check('the engine says calmly that there are no voice memos', vmList.value?.success === true && ['not_in_backup', 'no_records'].includes(vmData?.empty_reason)
          && !vmData?.error && Array.isArray(vmData?.voice_memos), vmData ?? vmList);
        await app.home();
        const listed = await app.eval(() => [...document.querySelectorAll('span')].some(s => s.textContent.trim() === 'Voice Memos'));
        check('no Voice Memos tile, and not listed as missing', !('Voice Memos' in tiles) && !listed, { tiles });
      }

      // ── Calendar ──
      // Shown when any calendar has events. The person's own calendars make All calendars and
      // the tile's count; holidays, birthdays and subscriptions are listed apart.
      const calList = await app.api('call', 'list_calendars', { udid: key.udid });
      const cals = calList.value?.data?.calendars ?? [];
      const evList = await app.api('call', 'list_calendar_events', { udid: key.udid });
      const evs = evList.value?.data?.events ?? [];
      if (evs.length) {
        const own = new Set(cals.filter(c => c.kind === 'normal').map(c => c.id));
        const ownEvents = evs.filter(e => own.has(e.calendar_id));
        const miscounted = cals.filter(c => c.event_count !== evs.filter(e => e.calendar_id === c.id).length).map(c => c.id);
        check('each calendar\'s count agrees with the events listed for it', miscounted.length === 0, { miscounted });
        if (ownEvents.length) check('the Calendar tile counts the events in the person\'s own calendars', tiles.Calendar === ownEvents.length, { tile: tiles.Calendar, engine: ownEvents.length });
        // With no events of their own, the screen opens on the first other calendar that has some
        const opensOn = ownEvents.length ? ownEvents : evs.filter(e => e.calendar_id === cals.find(c => c.kind !== 'normal' && c.event_count > 0)?.id);
        check('Calendar opens', await timed('screen Calendar', () => app.open('Calendar', /\d+ events?/)));
        const shownEvents = num((await app.text()).match(/([\d,]+) events?/)?.[1]);
        check(`Calendar counts the ${opensOn.length} events it opens on`, shownEvents === opensOn.length, shownEvents);
        const calendarText = await app.text();
        const others = evs.length > ownEvents.length;
        if (others) check('other calendars are listed apart', /Other calendars/i.test(calendarText));
        // One list, newest first
        const days = await app.eval(() => [...document.querySelectorAll('section ul')].map(ul => ul.previousElementSibling?.textContent.trim()));
        const times = days.map(d => Date.parse(d)).filter(n => !Number.isNaN(n));
        check('the calendar is one list, newest day first', times.length > 1 && times.every((d, i) => i === 0 || d < times[i - 1]), days.slice(0, 6));
        const saves = () => app.eval(() => [...document.querySelectorAll('[data-save-buttons] button')].map(b => b.textContent.trim()).join());
        if (ownEvents.length && others) {
          check('Save says how many it saves, beside Save all', await saves() === `Save all,Save ${ownEvents.length} events`, await saves());
          // A word only another calendar has is found from All calendars
          const words = list => list.map(e => JSON.stringify(e).toLowerCase()).join(' ');
          const mine = words(ownEvents);
          const other = evs.find(e => !own.has(e.calendar_id) && e.title && !mine.includes(e.title.toLowerCase()));
          if (other) {
            const search = app.page.locator('.titlebar input[type=search]');
            await search.fill(other.title);
            const row = await app.waitFor(t => [...document.querySelectorAll('section button[aria-expanded]')].some(b => b.textContent.includes(t)), other.title, 10_000);
            check('a search in All calendars finds an event from another calendar', !!row, other.title);
            check('and leaves one Save, with its number', /^Save [\d,]+ events?$/.test(await saves() ?? ''), await saves());
            await search.fill('');
            await app.waitFor(() => /Save all/.test(document.querySelector('[data-save-buttons]')?.textContent ?? ''), null, 10_000);
          }
        }
        // The list is drawn a part at a time: in a small window these can be further down than the first
        const allOfIt = await app.eval(async () => {
          const rows = () => [...document.querySelectorAll('section button[aria-expanded]')];
          for (let n = -1; rows().length !== n;) {
            n = rows().length;
            rows().at(-1)?.scrollIntoView();
            await new Promise(r => setTimeout(r, 300));
          }
          const text = document.body.innerText;
          rows()[0]?.scrollIntoView({ block: 'center' });
          return text;
        });
        const series = opensOn.find(e => e.repeats);
        if (series) check('a repeating event says how it repeats', allOfIt.includes('Repeats '), series.repeats);
        if (opensOn.some(e => e.all_day && (e.days ?? 1) <= 1)) check('all-day events say so', /All day/.test(allOfIt));
        const sample = opensOn.find(e => e.title && /^https?:/.test(e.url ?? '') && calendarText.includes(e.title)) ?? opensOn.find(e => e.title && calendarText.includes(e.title));
        if (sample) {
          // An event's row starts with its time, so it's found by the title inside it
          const opened = await app.eval(t => {
            const row = [...document.querySelectorAll('button[aria-expanded="false"]')].find(b => b.textContent.includes(t));
            row?.click();
            return !!row;
          }, sample.title);
          check('an event opens with its details', opened && !!(await app.waitForText(/When[\s\S]*Calendar/, 10_000)), sample.title);
          if (/^https?:/.test(sample.url ?? '')) {
            const link = await app.click(sample.url, { within: 'section' });
            const went = (await app.opened()).at(-1)?.[1];
            check('its web address is there to read, and is the link', link && went === new URL(sample.url).href, { url: sample.url, went });
          }
        }
        check('no image is fetched from the web', !(await app.eval(() => [...document.images].some(i => /^https?:/.test(i.src)))));
        await shot('calendar');
      } else {
        const data = calList.value?.data;
        check('the engine says calmly that there are no calendar events', calList.value?.success === true && evList.value?.success === true
          && !data?.error && !evList.value?.data?.error && Array.isArray(data?.calendars), { calendars: data, events: evList.value?.data });
        check('no Calendar tile', !('Calendar' in tiles), { tiles });
      }

      // ── Web history ──
      check('Web history opens', await timed('screen Web history', () => app.open('Web history', /Web history/)));
      const web = await app.waitForText(/Most Visited Sites|Browsing Activity/, 30_000);
      check('Web history shows its overview', !!web, (await app.text()).slice(0, 400));
      const visitsShown = num((await app.text()).match(/([\d,]+) page visits/)?.[1]);
      check(`Web history counts the ${key.browser_history.length} visits`, visitsShown === key.browser_history.length, visitsShown);
      await shot('web-history');

      // ── Timeline ──
      check('Timeline opens', await timed('screen Timeline', () => app.open('Timeline', /[\d,]+ events/)));
      const tl = await app.text();
      const events = num(tl.match(/([\d,]+) events/)?.[1]);
      const chips = await app.eval(() => Object.fromEntries([...document.querySelectorAll('button')]
        .map(b => b.textContent.trim().match(/^(Messages|WhatsApp|Calls|Photos|Voicemail|Notes|Web)([\d,]+)$/)).filter(Boolean).map(m => [m[1], Number(m[2].replace(/,/g, ''))])));
      const chipTotal = Object.values(chips).reduce((a, n) => a + n, 0);
      check('timeline total is the sum of its type chips', events === chipTotal, { events, chips });
      check('timeline photos, notes, voicemail and web visits match the answer key', chips.Photos === key.photos.length && chips.Notes === keptNotes
        && chips.Voicemail === listedVoicemails && chips.Web === key.browser_history.length && chips.Calls === tiles.Calls, chips);
      check(`timeline has the answer key's ${waTotal} WhatsApp messages`, (chips.WhatsApp ?? 0) === waTotal, chips);
      await app.click(`Photos${chips.Photos}`);
      await sleep(800);
      const afterChip = num((await app.text()).match(/([\d,]+) events/)?.[1]);
      check('turning off a type removes its events', afterChip === events - chips.Photos, { events, afterChip });
      await app.click(`Photos${chips.Photos}`);
      // A text in a group says who wrote it, as a WhatsApp group's do
      const nameOf = handle => { const c = key.contacts.find(c => c.phones.includes(handle) || c.emails.includes(handle)); return c && [c.first, c.last].filter(Boolean).join(' '); };
      const groups = new Map(key.conversations.filter(c => c.is_group && c.name).map(c => [c.chat_identifier, c.name]));
      const inGroup = key.messages.find(m => groups.has(m.chat_identifier) && !m.is_from_me && !m.is_reaction && nameOf(m.sender_handle) && /^[\w ,.'!?-]{40,}$/.test(m.text ?? ''));
      if (check('the answer key has a text in a group', !!inGroup)) {
        const box = app.page.locator('.titlebar input[type=search]').first(), from = `${nameOf(inGroup.sender_handle)} → ${groups.get(inGroup.chat_identifier)}`;
        await box.fill(`"${inGroup.text.slice(0, 40)}"`);
        const card = await app.waitFor(([from, said]) => [...document.querySelectorAll('[data-entry-id^="message:"]')].some(e => e.innerText.includes(from) && e.innerText.includes(said)), [from, inGroup.text.slice(0, 40)], 10_000);
        check(`a text in a group says who wrote it ("${from}")`, !!card, await app.eval(() => document.querySelector('[data-entry-id]')?.innerText));
        await box.fill('');
        await sleep(600);
      }
      // One stream with no pages (scrolled from end to end in the stream suite)
      await app.eval(() => { const pane = document.querySelector('[data-scroll-root]'); if (pane) pane.scrollTop = pane.scrollHeight; });
      const oldest = await app.waitFor(() => {
        const row = [...document.querySelectorAll('[data-scroll-root] [role=listitem]')].at(-1);
        return !!row && row.ariaPosInSet === row.ariaSetSize && row.getBoundingClientRect().top < innerHeight;
      }, null, 10_000);
      check('scrolling to the end shows the oldest event, with no pages', !!oldest && !/Older →|← Newer/.test(await app.text()), { events });

      // ── Year ──
      check('Year opens', await timed('screen Year', () => app.open('Year', /\d{4} · [\d,]+ events/)));
      const years = await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^20\d\d$/.test(t)));
      const keyYears = [...new Set(key.messages.map(m => m.date.slice(0, 4)))].sort();
      check('Year lists every year the backup covers', keyYears.every(y => years.includes(y)), { years, keyYears });
      // It opens the Timeline, so it counts what that has: WhatsApp was left out, and a day clicked here came up without it
      let inYears = 0;
      for (const y of years) {
        await app.click(y);
        inYears += num(await app.waitFor(y => document.body.innerText.match(new RegExp(`${y} · ([\\d,]+) events?`))?.[1], y, 10_000));
      }
      check("the years add up to the Timeline's events", inYears === events, { inYears, events });
      await app.click(years[0]);
      await sleep(800);
      const yearTitle = (await app.text()).match(/(\d{4}) · ([\d,]+) events/);
      check('switching year updates the grid', yearTitle?.[1] === years[0], yearTitle?.[0]);
      const day = await app.eval(() => {
        const cell = [...document.querySelectorAll('button[aria-label]')].find(b => /: \d+ messages?/.test(b.getAttribute('aria-label')));
        if (!cell) return null;
        const label = cell.getAttribute('aria-label');
        cell.click();
        return label;
      });
      check('clicking a day opens it in the Timeline', !!day && !!(await app.waitForText(/events/, 10_000)), day);
      const dayCount = Number(day?.match(/: (\d+) messages?/)?.[1]);
      const dayText = await app.text();
      check('the day shows its messages', /Message/.test(dayText) && dayCount > 0, { day, sample: dayText.slice(0, 200) });
      if (waTotal > 0) {
        await app.open('Year', /\d{4} · [\d,]+ events/);
        const latest = (key.whatsapp.messages.map(m => m.date).filter(Boolean).sort().at(-1) ?? '').slice(0, 4);
        await app.click(latest);
        const waDay = await app.waitFor(() => {
          const cell = [...document.querySelectorAll('[data-day]')].find(b => /\d WhatsApp message/.test(b.getAttribute('aria-label')));
          cell?.click();
          return cell?.getAttribute('aria-label');
        }, null, 10_000);
        const sent = Number(waDay?.match(/(\d+) WhatsApp message/)?.[1]);
        const on = await app.waitFor(n => [...document.querySelectorAll('button[aria-pressed=true]')].some(b => b.textContent.trim() === `WhatsApp${n}`), sent, 15_000);
        check('a day opened from Year has its WhatsApp messages', sent > 0 && !!on, { waDay, sample: (await app.text()).slice(0, 300) });
      }

      // ── Recover deleted messages ──
      check('Recover deleted opens', await app.open('Recover deleted messages', /Look for deleted messages/));
      await app.click('Look for deleted messages');
      const recovered = await timed('recover deleted messages scan', () => app.waitForText(/Nothing to recover|Pick a conversation|recovered|found/, 120_000));
      check('the scan finishes with an answer', !!recovered && !/Couldn't|error/i.test(await app.text()), (await app.text()).slice(0, 300));

      // ── Backup details ──
      check('Backup details opens', await timed('screen Backup details', () => app.open('Backup details', /Top conversations/)));
      // The big numbers count up from 0; wait for them to land.
      await app.waitFor(n => document.body.innerText.includes(n), tiles.Messages.toLocaleString('en-US'), 10_000);
      const details = await app.text();
      check('details agree with the home tiles', details.includes(tiles.Messages.toLocaleString('en-US')) && details.includes(String(tiles.Photos)), details.slice(0, 300));
      check('"Open Messages" from details goes to Messages', await app.click('Open Messages') && !!(await app.waitForText(/\d+ conversations/, 10_000)));

      // ── Save to this computer (exports are checked in the exports suite) ──
      check('Save to this computer opens', await app.open('Save to this computer', /Copy what's in this backup/));

      timing('backup home after visiting every screen', await (async () => { const t0 = performance.now(); await app.home(); return performance.now() - t0; })());
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
