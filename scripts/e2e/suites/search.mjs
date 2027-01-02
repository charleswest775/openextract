// The one search box: finding a message by its words and opening it in its conversation,
// people with accents typed without them, calendar entries, albums, grouped results, nothing found, "Go to" a screen the
// words name, answers for what it can't do, and the boxes that search just one screen.
import { check, launch, num, sleep, timing } from '../harness.mjs';

/**
 * Searches `b` for `words` while it's still being read, as on a phone with years in it: the chats and photos come a
 * quarter of a second apart. Nothing listed may move, whatever comes in: a click would land on another row.
 */
async function searchWhileReading(target, b, words) {
  const app = await launch(target);
  try {
    await app.app.evaluate(({ ipcMain }) => {
      const handlers = ipcMain._invokeHandlers, real = handlers.get('sidecar:call'), waiting = [];
      handlers.set('sidecar:call', async (e, method, params) => {
        if (['get_messages', 'get_whatsapp_messages', 'list_photos'].includes(method)) await new Promise(go => waiting.push(go));
        return real(e, method, params);
      });
      setInterval(() => waiting.shift()?.(), 250);
    });
    if (!check('backup opens, and is read slowly', (await app.openBackup(b.dir, b.password)).opened)) return;
    await app.page.locator('.titlebar input[type=search]').first().fill(words);
    await app.eval(() => {
      const seen = window.__seen = { at: new Map(), moved: [], kinds: [], numbers: [], loader: false, done: false };
      const look = () => {
        seen.timer = setTimeout(look, 30);
        const chips = [...document.querySelectorAll('button[aria-pressed]')].map(c => c.textContent);
        if (!chips.some(c => /^All/.test(c))) return; // still on the main page
        const reading = /Still reading the backup/.test(document.body.innerText);
        for (const row of document.querySelectorAll('[id^="result-"], [data-go-to] button, section button')) {
          const { left, top } = row.getBoundingClientRect(), which = row.id || row.textContent, was = seen.at.get(which);
          if (was && (was.left !== left || was.top !== top)) seen.moved.push([row.textContent.slice(0, 40), was, { left, top }]);
          if (!/^Show all/.test(which)) seen.at.set(which, { left, top });
        }
        const kinds = [...document.querySelectorAll('section h2')].map(h => h.textContent);
        if (kinds.length > (seen.kinds.at(-1)?.length ?? 0)) seen.kinds.push(kinds);
        if (reading) seen.numbers.push(...chips.filter(c => /^All\d/.test(c)));
        if (reading && document.querySelector('section ~ [data-more-coming]')) seen.loader = true;
        seen.done = !reading;
      };
      look();
    });
    const done = await app.waitFor(() => window.__seen.done, null, 90_000);
    await sleep(300);
    const seen = await app.eval(() => { clearTimeout(window.__seen.timer); return { ...window.__seen, at: window.__seen.at.size }; });
    check(`"${words}", searched while the backup is read: what comes in later moves nothing`, !!done && seen.kinds.length > 2 && seen.moved.length === 0,
      { done, kinds: seen.kinds, moved: seen.moved.slice(0, 4), rows: seen.at });
    check('and it says more is coming, with no number until all of it is there', seen.loader && seen.numbers.length === 0, { loader: seen.loader, numbers: seen.numbers.slice(0, 4) });
  } finally {
    await app.close();
  }
}

export default {
  name: 'search',
  about: 'global search, opening a result, accents, no results, Go to a screen, per-screen search',
  needs: ['maren-encrypted'],
  async run({ target, backups }) {
    const b = backups['maren-encrypted'];
    const key = b.expected;
    const app = await launch(target);
    const box = () => app.page.locator('.titlebar input[type=search]').first();
    const search = async text => {
      await box().fill('');
      const t0 = performance.now();
      await box().fill(text);
      const settled = await app.waitFor(() => !/Still reading the backup/.test(document.body.innerText)
        && (/Nothing (else )?matches/.test(document.body.innerText) || document.querySelector('[id^="result-"]') || /People · \d/i.test(document.body.innerText)), null, 60_000);
      return { settled: !!settled, ms: performance.now() - t0 };
    };
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      await sleep(1500);

      // A message, found by a phrase from its text.
      const msg = key.messages.find(m => !m.is_reaction && m.text && m.text.split(' ').length >= 8 && /^[\w\s,.'!?-]+$/.test(m.text));
      const phrase = msg.text.split(' ').slice(1, 5).join(' ');
      const s1 = await search(phrase);
      timing('search the whole backup', s1.ms);
      const chips = await app.eval(() => Object.fromEntries([...document.querySelectorAll('button[aria-pressed]')]
        .map(c => c.textContent.trim().match(/^(.+?)([\d,]+)$/)).filter(Boolean).map(m => [m[1], Number(m[2].replace(/,/g, ''))])));
      check(`"${phrase}" finds its message`, s1.settled && chips.Messages >= 1, chips);
      // Arrow down to the first result and press Enter: it opens in its conversation.
      await box().focus();
      await app.page.keyboard.press('ArrowDown');
      await app.page.keyboard.press('Enter');
      const opened = await app.waitFor(t => !document.querySelector('[id^="result-"]') && document.body.innerText.includes(t), msg.text.slice(0, 60), 15_000);
      check('Enter opens the message in its conversation', !!opened, (await app.text()).slice(0, 300));

      // A word two or more conversations have: each one picked in the list shows its newest match, the first
      // time too. One whose match was among its last 200 messages, but not near the end, stayed at its end
      // with "1 of 1" over it. WhatsApp's chats are the same screen; Maren's are too short to show it.
      const said = t => new Set((t ?? '').toLowerCase().match(/[a-z]{6,}/g));
      const after = new Map(), length = {}; // word -> chat -> its newest match there: when, and how many of the chat's messages are up to it
      for (const m of key.messages.filter(m => !m.is_reaction)) {
        length[m.chat_identifier] = (length[m.chat_identifier] ?? 0) + 1;
        for (const w of said(m.text)) after.set(w, (after.get(w) ?? new Map()).set(m.chat_identifier, { chat: m.chat_identifier, upTo: length[m.chat_identifier], date: m.date }));
      }
      const later = m => length[m.chat] - m.upTo;
      const notInMessages = said([...key.notes.flatMap(n => [n.title, n.text]), ...(key.whatsapp?.messages ?? []).map(m => m.text),
        ...key.browser_history.flatMap(v => [v.title, v.url]), ...(key.calendar?.events ?? []).map(e => JSON.stringify(e))].join(' '));
      const shared = [...after].find(([w, by]) => by.size === 2 && !notInMessages.has(w)
        && [...by.values()].every(m => later(m) < 180) && later([...by.values()].sort((a, z) => (a.date < z.date ? -1 : 1))[0]) > 40)?.[0];
      if (check('two conversations share a word to look for', !!shared)) {
        await app.home();
        await search(shared);
        await box().focus();
        await app.page.keyboard.press('ArrowDown');
        await app.page.keyboard.press('Enter');
        const onMatch = () => app.waitFor(() => {
          const e = document.querySelector('[data-thread-scroll] .outline')?.getBoundingClientRect(), p = document.querySelector('[data-thread-scroll]')?.getBoundingClientRect();
          return e && e.bottom > p.top && e.top < p.bottom || null;
        }, null, 5_000);
        const seen = [!!(await onMatch())];
        const rows = await app.eval(() => [...document.querySelectorAll('button:has([data-initials])')].map(b => b.getAttribute('aria-current')));
        for (const i of rows.keys()) {
          if (rows[i]) continue; // the one it opened in
          await app.eval(i => document.querySelectorAll('button:has([data-initials])')[i].click(), i);
          await sleep(300);
          seen.push(!!(await onMatch()));
        }
        check(`"${shared}", from the main page: every conversation with it shows its match when picked`, seen.length === 2 && seen.every(Boolean), { seen, rows });
      }

      // A WhatsApp message (when the backup has WhatsApp), by words found nowhere else in the
      // backup, opens in its WhatsApp chat.
      const plain = /^[\w\s,.'!?-]+$/;
      const elsewhere = [...key.messages.map(m => m.text), ...key.notes.map(n => `${n.title} ${n.text}`),
        ...key.browser_history.map(v => `${v.title} ${v.url}`), ...key.contacts.map(c => `${c.first} ${c.last} ${c.organization}`)]
        .map(t => (t || '').toLowerCase());
      const waPick = (key.whatsapp?.messages ?? []).filter(m => m.kind === 'text' && plain.test(m.text) && m.text.split(' ').length >= 6)
        .map(m => ({ m, phrase: m.text.split(' ').slice(1, 5).join(' ') }))
        .find(({ m, phrase }) => {
          const words = phrase.toLowerCase().split(/\s+/);
          return !elsewhere.some(t => words.every(w => t.includes(w)))
            && key.whatsapp.messages.filter(o => o !== m && words.every(w => (o.text || '').toLowerCase().includes(w))).length === 0;
        });
      if (key.whatsapp) {
        await app.home();
        if (check('the answer key has a WhatsApp message to look for', !!waPick)) {
          const s5 = await search(waPick.phrase);
          const waChips = await app.eval(() => Object.fromEntries([...document.querySelectorAll('button[aria-pressed]')]
            .map(c => c.textContent.trim().match(/^(.+?)([\d,]+)$/)).filter(Boolean).map(m => [m[1], Number(m[2].replace(/,/g, ''))])));
          check(`"${waPick.phrase}" finds its WhatsApp message`, s5.settled && waChips.WhatsApp === 1, waChips);
          await box().focus();
          await app.page.keyboard.press('ArrowDown');
          await app.page.keyboard.press('Enter');
          const inChat = await app.waitFor(t => !document.querySelector('[id^="result-"]') && document.body.innerText.includes(t)
            && /\d+ chats?/.test(document.body.innerText), waPick.m.text.slice(0, 60), 15_000);
          check('Enter opens it in its WhatsApp chat', !!inChat, (await app.text()).slice(0, 300));
        }
      }

      // "wifi" finds what was written as "Wi-Fi", and all of it is marked.
      const wifi = [...key.notes.map(n => n.text), ...(key.whatsapp?.messages ?? []).map(m => m.text)].filter(t => /\bwi-fi/i.test(t ?? ''));
      if (check('the answer key has a "Wi-Fi" to look for', wifi.length > 0)) {
        await app.home();
        const s6 = await search('wifi');
        const marks = await app.eval(() => [...document.querySelectorAll('[id^="result-"]')].map(r => r.querySelector('mark')?.textContent));
        check('"wifi" finds and marks each "Wi-Fi"', s6.settled && marks.filter(m => m === 'Wi-Fi').length === wifi.length, { marks, wanted: wifi.length });
      }

      // A calendar entry, by a word only its notes or its web address have, in a calendar All calendars leaves out too.
      const longWords = t => (t ?? '').match(/[A-Za-z0-9-]{6,}/g) ?? [];
      const others = JSON.stringify([key.messages.map(m => m.text), key.notes, key.browser_history, key.whatsapp?.messages.map(m => m.text), key.voicemails.map(v => v.transcript)]).toLowerCase();
      const events = key.calendar?.events ?? [];
      const alone = text => longWords(text).find(w => !others.includes(w.toLowerCase()) && events.filter(e => JSON.stringify(e).toLowerCase().includes(w.toLowerCase())).length === 1);
      for (const [what, e, word] of [
        ['its notes, in Found in Mail', ...(events.map(e => [e, e.calendar === 'Found in Mail' && alone(e.notes)]).find(([, w]) => w) ?? [])],
        ['its web address', ...(events.map(e => [e, alone(e.url ?? e.conference_url)]).find(([, w]) => w) ?? [])],
      ]) {
        if (!check(`the answer key has a calendar entry to look for by ${what}`, !!word)) continue;
        await app.home();
        await search(word);
        const listed = await app.eval(() => [...document.querySelectorAll('[id^="result-"]')].map(r => r.id));
        const pane = (await app.text()).replace(/\s+/g, ' ');
        check(`"${word}" finds "${e.title}" by ${what}, with when it is beside it`, listed.length === 1 && listed[0].startsWith('result-calendar:') && pane.includes(e.title) && /When/.test(pane), { listed, pane: pane.slice(0, 500) });
        await app.click('Open in Calendar');
        const inCalendar = await app.waitFor(() => {
          const row = document.querySelector('li button[aria-expanded=true]'), at = row?.getBoundingClientRect();
          return at && at.top > 0 && at.bottom < innerHeight && row.textContent || null;
        }, null, 15_000);
        check('and opens it in Calendar', !!inCalendar?.includes(e.title), { inCalendar, text: (await app.text()).slice(0, 400) });
      }

      // An album, by whole words of its name.
      const albums = (await app.api('call', 'list_albums', { udid: key.udid })).value.data.albums.filter(a => a.kind === 'user');
      const album = albums.sort((a, z) => z.title.split(' ').length - a.title.split(' ').length)[0];
      if (check('the backup has an album', !!album)) {
        await app.home();
        await search(album.title.toUpperCase());
        const row = () => app.eval(() => [...document.querySelectorAll('[data-albums] button')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
        const rows = await row();
        check(`"${album.title}" brings up its album, with how many photos it has`, rows.length === 1 && rows[0] === `${album.title} Album · ${album.in_backup} photos`, { rows, album });
        await app.click(album.title, { within: '[data-albums]' });
        const inPhotos = await app.waitFor(t => document.querySelector('nav[aria-label=Albums] button[aria-current=true]')?.title === t && document.body.innerText.includes(`${t}: `) || null, album.title, 20_000);
        check('and opens Photos on it', !!inPhotos, (await app.text()).slice(0, 400));
        await app.home();
        await search(album.title.slice(0, -2));
        check('part of a word of it does not', (await row()).length === 0, await row());
      }

      // "starred" finds the starred WhatsApp messages, here and on WhatsApp's own screen.
      const stars = (key.whatsapp?.messages ?? []).filter(m => m.starred);
      if (check('the answer key has starred WhatsApp messages', stars.length > 0)) {
        await app.home();
        await search('starred');
        const byStar = await app.eval(() => document.querySelectorAll('[id^="result-whatsapp"]').length);
        check(`"starred" finds the ${stars.length}`, byStar === stars.length, byStar);
        await app.open('WhatsApp', /\d+ chats/);
        await box().fill('starred');
        const chats = new Set(stars.map(m => m.chat)).size;
        check('and their chats in WhatsApp', !!(await app.waitForText(new RegExp(`${chats} of \\d+ chats`), 15_000)), (await app.text()).slice(0, 400));
      }

      // Where a word starts with what was typed comes first.
      await app.home();
      await search('cat');
      const order = await app.eval(() => [...document.querySelectorAll('[id^="result-message"]')].map(r => [...r.querySelectorAll('mark')].some(m => !/[\p{L}\p{N}]$/u.test(m.previousSibling?.textContent ?? ''))));
      check('"cat": messages with a word that starts with it come before those that have it inside one', order.length > 1 && order[0] && !order.some((starts, i) => starts && !order[i - 1] && i > 0), order);

      // The found message stands between those around it in its chat, once.
      const thread = key.messages.filter(m => !m.is_reaction && m.chat_identifier === msg.chat_identifier).sort((a, z) => (a.date < z.date ? -1 : 1));
      await app.home();
      await search(msg.text);
      const near = thread[thread.indexOf(msg) - 1] ?? thread[thread.indexOf(msg) + 1];
      const around = await app.eval(() => document.querySelector('[data-around]')?.innerText ?? '');
      check('a found message is shown once, with what was said around it', around.split(msg.text).length === 2 && (!near.text || around.includes(near.text.slice(0, 30))), { around: around.slice(0, 600), near: near.text });

      // A click into the box marks the old words, so typing replaces them; a second places the cursor.
      await app.page.locator('[id^="result-"]').first().click();
      await box().click({ position: { x: 30, y: 10 } });
      await app.page.keyboard.type('kayak');
      check('a click into the box and a new word: the new word is all there is', (await box().inputValue()) === 'kayak', await box().inputValue());
      await box().click({ position: { x: 2, y: 10 } });
      await app.page.keyboard.type('a');
      check('a click once it has the keyboard places the cursor', (await box().inputValue()) === 'akayak', await box().inputValue());
      await app.home();
      await app.open('Notes', /\d+ notes?/);
      await box().fill('bread');
      await app.click('Search the whole backup instead');
      await app.page.keyboard.type('kayak');
      check('so does the x on "in Notes"', (await box().inputValue()) === 'kayak', await box().inputValue());

      // Accents: "Lucia" finds Lucía.
      await app.home();
      const s2 = await search('lucia navarro');
      check('typing without accents finds "Lucía Navarro"', s2.settled && /People · \d/i.test(await app.text()) && (await app.text()).includes('Lucía Navarro'));
      // A person result opens their page.
      const person = await app.eval(() => {
        const el = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Lucía Navarro') && !b.id);
        el?.click();
        return !!el;
      });
      check('a person result opens them', person && !!(await app.waitForText(/Lucía Navarro/, 10_000)));

      // A note, by its title.
      await app.home();
      const note = key.notes.find(n => n.title.split(' ').length >= 2 && /^[\w\s,'-]+$/.test(n.title));
      const s3 = await search(note.title);
      const noteChip = num(await app.eval(() => [...document.querySelectorAll('button[aria-pressed]')].map(c => c.textContent.trim()).find(t => /^Notes[\d,]+$/.test(t))?.slice(5)));
      check(`a note's title ("${note.title}") finds it`, s3.settled && noteChip >= 1, noteChip);

      // Nothing found says so.
      await app.home();
      const s4 = await search('qzxvbnm wkpfj');
      check('a search that finds nothing says so', s4.settled && /Nothing matches[\s\S]*Try fewer words/.test(await app.text()));
      await search('screen time');
      check('one for what OpenExtract can\'t read says that, and where to look', /Nothing matches[\s\S]*can't read Screen Time\. Look on the iPhone itself/.test(await app.text()) && !/fewer words/.test(await app.text()), (await app.text()).slice(0, 400));
      await box().fill('');
      await app.page.keyboard.press('Escape');

      // Words that name a screen, or something the app does: "Go to", above whatever the backup has.
      const places = () => app.eval(() => [...document.querySelectorAll('[data-go-to] button')].map(b => b.querySelector('.font-medium')?.textContent));
      const go = async (words, label) => {
        await app.home();
        await search(words);
        const listed = await places();
        const clicked = await app.click(label, { within: '[data-go-to]' });
        return { listed, clicked };
      };
      const videos = await go('videos', 'Videos');
      // (Maren's generated photos have no videos among them: then none of the photos shows)
      const wanted = key.photos.filter(p => /\.(mov|mp4|m4v)$/i.test(p.filename) && !p.trashed).length;
      const onlyVideos = await app.waitFor(() => document.querySelector('select[aria-label=Show]')?.value === 'video'
        && /^[\d,]+ videos?$/.test(document.querySelector('header h1')?.nextSibling?.textContent ?? '') || null, null, 30_000);
      const shown = onlyVideos && (await app.walkPhotos()).photos.length;
      check('"videos" goes to Photos, showing only videos', videos.listed.join() === 'Videos' && videos.clicked && shown === wanted, { ...videos, wanted, shown });
      const favorites = await go('favorite photos', 'Favorites');
      check('"favorite photos" goes to Favorites', favorites.clicked && !!(await app.waitFor(() =>
        document.querySelector('nav[aria-label=Albums] button[aria-pressed=true]')?.title === 'Favorites' || null, null, 20_000)), favorites);
      const book = await go('address book', 'Address book');
      check('"address book" goes to the address book', book.clicked && !!(await app.waitForText(/\d+ cards?/, 15_000)), book);
      const print = await go('how do i print my texts', 'Messages');
      check('"how do i print my texts" offers Messages and Save to computer', print.listed.join() === 'Messages,Save to computer'
        && !!(await app.waitForText(/\d+ conversations/, 15_000)), print);
      await app.home();
      await search('pdf');
      check('"pdf" doesn\'t just say nothing matches', (await places()).join() === 'Save to computer', (await app.text()).slice(0, 300));
      // Enter opens nothing by itself; with nothing in the backup to go to, ↓ goes to the screen's row
      const stays = async () => { await box().focus(); await app.page.keyboard.press('Enter'); await sleep(500); return app.eval(() => !!document.querySelector('[data-go-to]')); };
      if (!(await app.eval(() => document.querySelector('[id^="result-"]')))) {
        check('Enter leaves the results where they are', await stays());
        await app.page.keyboard.press('ArrowDown');
        await app.page.keyboard.press('Enter');
        check('↓ and then Enter goes there when nothing else matches', !!(await app.waitForText(/Copy what's in this backup/, 10_000)));
      }
      // The backup's own results stay first for the keyboard
      await app.home();
      await search('notes');
      const both = await app.eval(() => ({ places: document.querySelectorAll('[data-go-to] button').length, records: document.querySelectorAll('[id^="result-"]').length }));
      check('with results as well, Enter still opens nothing', both.places === 1 && await stays(), both);
      if (both.records > 0) {
        await app.page.keyboard.press('ArrowDown');
        // Another word typed since: what the arrow went to is no longer what's listed
        await box().fill('lucia navarro');
        await app.page.keyboard.press('Enter');
        await sleep(600);
        check('nor when another word is typed right before it', /People · \d/i.test(await app.text()));
        await search('notes');
        await box().focus();
        await app.page.keyboard.press('ArrowDown');
        await app.page.keyboard.press('Enter');
        check('↓ goes to the first of them, and Enter opens it',
          !!(await app.waitFor(() => !document.querySelector('[data-go-to]') && !!document.querySelector('input[aria-label^="Search "]') || null, null, 10_000)), both);
      }
      // What it can't do: a plain answer, with a link when a screen helps
      const answer = async words => {
        await app.home();
        await search(words);
        return app.eval(() => ({
          says: document.querySelector('[data-answer]')?.innerText ?? null,
          links: [...document.querySelectorAll('[data-go-to] button')].map(b => b.textContent.trim()),
          records: document.querySelectorAll('[id^="result-"]').length,
        }));
      };
      const del = await answer('delete');
      check('"delete" says OpenExtract can\'t, and where to do it', /can't delete anything from your backup[\s\S]*use the Messages app on the iPhone/.test(del.says ?? '') && del.links.length === 0, del);
      const messenger = await answer('facebook messenger');
      check('"facebook messenger" says it isn\'t read', /doesn't read Messenger chats/.test(messenger.says ?? ''), messenger);
      const android = await answer('transfer contacts to android');
      check('"transfer contacts to android" leads to the address book', /Contacts can go to an Android phone/.test(android.says ?? '')
        && await app.click('Open Address book', { within: '[data-answer]' }) && !!(await app.waitForText(/\d+ cards?/, 15_000)), android);
      for (const words of ['karin lindqvist', 'dinner', phrase]) {
        await app.home();
        await search(words);
        check(`"${words}" offers no screen`, (await places()).length === 0, await places());
      }

      // A screen's own search box narrows just that screen.
      await app.open('Notes', /\d+ notes?/);
      const notesBox = app.page.locator('input[aria-label="Search notes"]').first();
      if (check('Notes has its own search box', (await notesBox.count()) > 0)) {
        await notesBox.fill(note.title);
        await sleep(800);
        const shown = num((await app.text()).match(/([\d,]+) (?:of [\d,]+ )?notes?/)?.[1]);
        const titles = await app.eval(t => [...document.querySelectorAll('button')].filter(b => b.textContent.startsWith(t)).length, note.title);
        check('the Notes search narrows the list to matching notes', titles >= 1 && (shown === null || shown < key.notes.length), { shown, titles });
      }
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
    await searchWhileReading(target, b, 'photo');
  },
};
