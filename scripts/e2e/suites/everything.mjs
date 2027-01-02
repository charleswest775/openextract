// Save everything (src/lib/saveEverything.ts), from a backup's main page and from Save to computer:
// both made-up phones saved whole and every kind compared with the answer key, the page to start
// from, unticked photos, a second save the same day, a kind that fails, stopping partway, and a
// drive with too little room.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, csvRows, launch, listFiles, looksValid, noReactions, num, sleep, timing } from '../harness.mjs';

const WINDOW = '[role=dialog][aria-labelledby=save-everything-title]';
const NO_ROOM = "There isn't enough space to save here. Free up some space or choose another folder.";
const count = (text, re) => (text.match(re) || []).length;

/** Opens the window and waits for its counts: { messages: "12,192 messages in 97 conversations", … }. */
async function openWindow(app) {
  if (!(await app.click('Save everything'))) return null;
  return app.waitFor(w => {
    const boxes = [...document.querySelectorAll(`${w} input[type=checkbox]`)];
    return boxes.length ? Object.fromEntries(boxes.map(b => [b.value, b.closest('label').innerText])) : null;
  }, WINDOW, 60_000);
}

/** Clicks the window's main button into `dir` and waits for how it went: { kind, title, rows, text }. */
async function saveInto(app, dir, button = 'Save everything') {
  fs.mkdirSync(dir, { recursive: true });
  await app.stubDialogs(dir);
  await app.clearNotices();
  await app.trackNotices();
  const t0 = performance.now();
  if (!(await app.click(button, { within: WINDOW }))) return null;
  const next = await app.waitFor(w => document.querySelector('[data-price-step]') ? 'price'
    : document.querySelector(`${w} [role=alert]`) ? 'too small' : window.__seenNotices?.length ? 'over' : null, WINDOW, 60_000);
  if (next === 'price') await app.passPriceStep();
  return next === 'too small' ? { small: true } : over(app, t0);
}

async function over(app, t0 = performance.now()) {
  const { notice } = await app.waitNotice(180_000);
  const rows = await app.eval(() => Object.fromEntries([...document.querySelectorAll('[data-save-checklist] li')]
    .map(li => [li.querySelector('.font-medium').textContent, { state: li.dataset.state, text: li.innerText.replace(/\s+/g, ' ') }])));
  return { ms: performance.now() - t0, kind: notice?.kind, text: notice?.text ?? '', title: notice?.text.split('\n').find(line => line !== '!'), rows };
}

/** The engine answers `method` with this error from now on; with none, as itself again. */
function failEngine(app, method, error) {
  return app.app.evaluate(({ ipcMain }, [method, error]) => {
    const handlers = ipcMain._invokeHandlers;
    globalThis.__realCall ??= handlers.get('sidecar:call');
    handlers.set('sidecar:call', (event, called, params) => (error && called === method
      ? { success: false, error } : globalThis.__realCall(event, called, params)));
  }, [method, error ?? null]);
}

/** Links in the page that lead nowhere, and anything in it that isn't in the folder. */
function pageProblems(folder) {
  const html = fs.readFileSync(path.join(folder, 'Start here.html'), 'utf-8');
  const links = [...html.matchAll(/href="([^"]*)"/g)].map(m => m[1]);
  return {
    html, links: links.length,
    dead: links.filter(l => !l || !fs.existsSync(path.join(folder, ...l.replace(/&amp;/g, '&').split('/').map(decodeURIComponent)))),
    outside: html.match(/<script|<img|<link|https?:\/\//g),
  };
}

const only = dir => { const all = fs.readdirSync(dir); return all.length === 1 ? path.join(dir, all[0]) : null; };

export default {
  name: 'everything',
  about: 'Save everything: both made-up phones against their answer keys, and what happens when part of it fails',
  needs: ['maren-plain', 'maren-encrypted'],
  async run({ target, backups, out, scratch }) {
    for (const which of ['maren-encrypted', 'maren-plain']) {
      const b = backups[which];
      const key = b.expected;
      const app = await launch(target);
      const named = name => `${b.password ? 'encrypted' : 'plain'}: ${name}`;
      try {
        const r = await app.openBackup(b.dir, b.password);
        if (!check(named('backup opens'), r.opened, r)) return;
        await app.homeTiles();
        const tile = name => app.eval(n => [...document.querySelectorAll('button[aria-label], .border-dashed')].find(x => x.innerText.split('\n').includes(n))?.innerText.replace(/\s+/g, ' '), name);
        check(named('the main page says which calls they are, and why there is no web history'), b.password
          ? /of talking$/.test(await tile('Calls')) && /Pages visited/.test(await tile('Web history'))
          : /Calls Ones that left a voicemail$/.test(await tile('Calls')) && /Not in this backup Only in encrypted backups$/.test(await tile('Web history')), [await tile('Calls'), await tile('Web history')]);
        const engine = async (method, params = {}) => (await app.api('call', method, { udid: key.udid, ...params })).value?.data;
        const calls = (await engine('list_calls', { limit: 999999 })).calls.length;

        // ── All of it, from the backup's main page ──
        const window = await openWindow(app);
        if (which === 'maren-encrypted') await app.page.screenshot({ path: path.join(out, 'save-everything-window.png') });
        // Where a count is bigger than the main page's, it says by how many and why. (The recording only in
        // iCloud is on the main page and not among the ones saved.)
        const tiles = { messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos', contacts: 'Address book', calls: 'Calls', voicemail: 'Voicemail', voice_memos: 'Voice Memos', calendar: 'Calendar', notes: 'Notes' };
        const main = await app.tiles();
        const other = key.calendar.calendars.filter(c => c.kind !== 'normal').reduce((n, c) => n + c.event_count, 0);
        const more = { calendar: `, with ${other} from subscribed calendars`, voice_memos: ', with 1 from Recently Deleted', notes: `, with ${key.notes.filter(n => n.deleted).length} from Recently Deleted` };
        const saidOf = (id, text) => num((text ?? '').match(/[\d,]+/)?.[0]) - num((text ?? '').match(/, with ([\d,]+)/)?.[1] ?? 0) + (id === 'voice_memos' ? 1 : 0);
        const apart = Object.entries(tiles).filter(([id, name]) => saidOf(id, window?.[id]) !== main[name]);
        check(named('each number is the main page\'s, or says what it has more of'), apart.length === 0
          && Object.entries(more).every(([id, words]) => window[id].includes(words)), { apart, window, main });

        // What isn't there is said before the save: under what is, grayed, nothing to tick
        const absent = await app.eval(w => {
          const section = document.querySelector(`${w} [data-not-in-backup]`);
          const rows = [...document.querySelectorAll(`${w} [data-not-in-backup] li`)];
          const list = document.querySelector(`${w} input[type=checkbox]`)?.closest('ul');
          return { kinds: rows.map(r => r.dataset.missing), text: section?.innerText ?? '', top: document.querySelector(`${w} [data-left-out]`)?.innerText ?? null,
            boxes: section?.querySelectorAll('input').length ?? 0, after: !!section && !!list && !!(list.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING) };
        }, WINDOW);
        // (WhatsApp: a photo that was never downloaded; Voice Memos: a recording only in iCloud)
        check(named('before the save, the list ends with what is not in the backup, with nothing to tick'),
          absent.kinds.join() === (b.password ? '' : 'calls,browser_history,') + 'whatsapp,voice_memos' && absent.boxes === 0 && absent.after, absent);
        check(named('call history and web history are there only when the backup lacks them, with why and how to get them'), b.password
          ? !absent.top && !/encrypted/.test(absent.text)
          : /^Call history and web history aren't in this backup/.test(absent.top) && absent.text.includes(`The ${calls} calls above are the ones that left a voicemail. Only an encrypted backup has the rest.`)
            && /To get these, make a new backup with Back up my iPhone and choose Encrypt backup\./.test(absent.text.replace(/\s+/g, ' ')), absent);
        if (!b.password) {
          await app.eval(w => document.querySelector(`${w} [data-not-in-backup]`).scrollIntoView(), WINDOW);
          await app.page.screenshot({ path: path.join(out, 'save-everything-missing.png') });
          const steps = await app.click('How to get it', { within: `${WINDOW} [data-not-in-backup]` })
            && await app.waitFor(w => document.querySelector(`${w} [data-how-to]`)?.innerText ?? null, WINDOW, 5_000);
          check('how to get a file WhatsApp never downloaded opens under it', /tap the file to download it/.test(steps ?? ''), steps);
        }

        const dir = path.join(scratch, which);
        const res = await saveInto(app, dir);
        timing(b.password ? 'save everything encrypted' : 'save everything plain', res.ms);
        await sleep(300);
        if (which === 'maren-encrypted') await app.page.screenshot({ path: path.join(out, 'save-everything-done.png') });
        check(named('it says it saved everything'), res.kind === 'status' && res.title === 'Saved everything in this backup', res);
        const cards = await app.eval(() => [...document.querySelectorAll('.save-notices > *, .notice-stack > *')].filter(x => x.getClientRects().length).length);
        check(named('one card on screen after it'), cards === 1, cards);

        const folder = only(dir);
        if (!check(named('it makes one new folder, named for the iPhone and the day'),
          /^Maren's iPhone, saved \w{3} \d{1,2}, \d{4}$/.test(path.basename(folder ?? '')), fs.readdirSync(dir))) return;
        const files = listFiles(folder);
        const inside = name => files.filter(f => f.startsWith(`${name}/`));
        const read = name => { const f = path.join(folder, name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : ''; };
        const bad = files.filter(f => !looksValid(path.join(folder, f)));
        check(named('every file is whole'), bad.length === 0 && !files.some(f => f.endsWith('.partial')), bad.slice(0, 5));

        // Each kind, against the answer key
        const pages = (name, re) => inside(name).filter(f => f.split('/').length === 2 && f.endsWith('.html')).reduce((n, f) => n + count(read(f), re), 0);
        const chatPages = name => inside(name).filter(f => f.split('/').length === 2 && f.endsWith('.html')).length;
        const photos = key.photos.filter(p => !p.trashed).length;
        const recordings = key.voice_memos.filter(m => m.audio_available).length;
        const ics = inside('Calendar').map(read).join('');
        const got = {
          messages: [pages('Messages', /<div class="msg /g), key.messages.length],
          conversations: [chatPages('Messages'), key.conversations.length],
          whatsapp: [chatPages('WhatsApp'), key.whatsapp.chats.length],
          photos: [inside('Photos and videos').length, photos],
          cards: [count(read('Contacts/Contacts.vcf'), /BEGIN:VCARD/g), key.contacts.length],
          contacts: [csvRows(path.join(folder, 'Contacts/Contacts.csv')), key.contacts.length],
          // An unencrypted backup's calls are the ones that left a voicemail: the engine's own list
          calls: [csvRows(path.join(folder, 'Calls/call_history.csv')), key.calls.length || calls],
          'call page': [count(read('Calls/call_history.html'), /<tr>/g) - 1, key.calls.length || calls],
          voicemails: [csvRows(path.join(folder, 'Voicemail/Voicemails.csv')), key.voicemails.length],
          mp3s: [inside('Voicemail').filter(f => f.endsWith('.mp3')).length, key.voicemails.length],
          originals: [inside('Voicemail').filter(f => f.endsWith('.amr')).length, key.voicemails.length],
          recordings: [inside('Voice Memos').filter(f => !/\.(csv|txt)$/.test(f)).length, recordings],
          'recordings listed': [csvRows(path.join(folder, 'Voice Memos/Voice Memos.csv')), key.voice_memos.length],
          events: [count(ics, /BEGIN:VEVENT/g), key.calendar.events.length],
          notes: [count(read('Notes/Notes.html'), /<h2>/g), key.notes.length],
          'web history': [Math.max(0, count(read('Web history/browser_history_export.html'), /<tr>/g) - 1), key.browser_history.length],
        };
        for (const [what, [have, want]] of Object.entries(got)) check(named(`${what}: ${want}, as in the answer key`), have === want, { have, want });

        // What the window promised is what was saved, and the checklist has a line for each kind
        const kinds = { messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos and videos', contacts: 'Contacts', calls: 'Calls', voicemail: 'Voicemail',
          voice_memos: 'Voice Memos', calendar: 'Calendar', notes: 'Notes', ...(key.browser_history.length ? { browser_history: 'Web history' } : {}) };
        check(named('the window lists every kind the backup has'), JSON.stringify(Object.keys(window ?? {})) === JSON.stringify(Object.keys(kinds)), window);
        const first = words => words?.match(/\d+(,\d{3})*/)?.[0];
        const differ = Object.entries(kinds).filter(([id, label]) => first(window?.[id]) !== first(res.rows[label]?.text) || res.rows[label]?.state !== 'saved'
          || !res.rows[label].text.includes(more[id] ?? ''));
        check(named('the checklist has the counts the window gave'), differ.length === 0, { differ, rows: res.rows });
        check(named('the main page says what is only in an encrypted backup'), /isn't encrypted/.test(res.text) === !b.password, res.text);

        const page = pageProblems(folder);
        check(named('Start here.html links to everything, and to nothing outside the folder'),
          page.dead.length === 0 && !page.outside && page.links > key.conversations.length, { ...page, html: undefined });
        check(named('Start here.html says whose it is, when it was backed up, and each count'),
          page.html.includes("<h1>Maren's iPhone</h1>") && page.html.includes('2026') && page.html.includes(`${noReactions(key.messages).length.toLocaleString('en-US')} messages in ${key.conversations.length} conversations`)
          && Object.values(more).every(words => page.html.includes(`${words}</strong>`)) && Object.values(kinds).every(k => page.html.includes(`<h3>${k}</h3>`)) && !/class="warn"/.test(page.html), page.html.slice(0, 200));
        check(named('Start here.html says what the backup has no copy of'), /1 recording isn't in this backup/.test(page.html) && /1 photo or file sent in them isn't in this backup/.test(page.html)
          && /call history and web history/.test(page.html) === !b.password);
        if (b.password) check('no errors in the window', app.seriousErrors().length === 0, app.seriousErrors());
        if (!b.password) await partOfIt(app, { dir, folder, files, scratch, out });
      } finally {
        await app.close();
      }
    }
  },
};

/** The same phone again, with part of it unticked, failing, stopped or not fitting. */
async function partOfIt(app, { dir, folder, files, scratch }) {
  // ── A second save the same day, from Save to computer, without the photos ──
  await app.eval(() => document.querySelectorAll('.fixed button[aria-label=Dismiss]').forEach(b => b.click()));
  await app.open('Save to this computer', /Or save one kind/);
  const primary = await app.eval(() => [...document.querySelectorAll('.hearth-primary-btn')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()));
  check('Save to computer has one main button, Save everything', primary.length === 1 && primary[0] === 'Save everything', primary);
  check('the data files are closed, and under For other programs', await app.eval(() => {
    const d = [...document.querySelectorAll('details')].find(x => /For other programs/.test(x.querySelector('summary')?.textContent));
    return !!d && !d.open && /Data files for programs \(JSON\)/.test(d.textContent);
  }));
  const rows = () => app.eval(() => [...document.querySelectorAll('li')].map(li => li.innerText));
  await app.waitFor(() => /\d voicemails?/.test(document.body.innerText) || null, null, 10_000); // counted once the panel is up
  const said = await rows();
  check('Save to computer says what its bigger numbers have more of', ['events, with \\d+ from subscribed calendars', 'voice memos, with 1 from Recently Deleted', '\\d+ voicemails, as MP3s']
    .every(re => said.some(text => new RegExp(re).test(text))), said);
  const callsRow = await app.eval(() => [...document.querySelectorAll('li')].find(li => li.innerText.startsWith('Call history'))?.innerText ?? '');
  check('Save to computer says which calls they are too', /The \d+ calls that left a voicemail\. Only an encrypted backup has the rest/.test(callsRow), callsRow);
  await openWindow(app);
  await app.eval(w => document.querySelector(`${w} input[value=photos]`).click(), WINDOW);
  const again = await saveInto(app, dir, 'Save 8 of 9');
  const second = `${folder} (2)`;
  check('photos unticked: it says how many kinds it saved', again.kind === 'status' && again.title === 'Saved 8 kinds of data' && !again.rows['Photos and videos'], again);
  check('a second save the same day gets a folder of its own', fs.existsSync(second) && fs.readdirSync(dir).length === 2, fs.readdirSync(dir));
  check('the first is as it was', JSON.stringify(listFiles(folder)) === JSON.stringify(files));
  check('no photos in the second, and its page says they were left out', !fs.existsSync(path.join(second, 'Photos and videos'))
    && /unticked/.test(pageProblems(second).html) && pageProblems(second).dead.length === 0);

  // ── One kind fails: the rest are saved, and it says which and why ──
  await failEngine(app, 'export_calendar', 'The calendar database is damaged.');
  await openWindow(app);
  const failing = await saveInto(app, path.join(scratch, 'failing'));
  const partly = only(path.join(scratch, 'failing'));
  check('a kind that fails is said, with why, and the rest are saved', failing.kind === 'alert' && failing.title === 'Saved 8 of 9 kinds of data'
    && failing.rows.Calendar?.state === 'not_saved' && /damaged/.test(failing.rows.Calendar.text)
    && Object.values(failing.rows).filter(x => x.state === 'saved').length === 8, failing);
  check('the page says so too', /What isn't here[\s\S]*Calendar[\s\S]*damaged/.test(pageProblems(partly).html) && fs.existsSync(path.join(partly, 'Photos and videos')));
  await failEngine(app);

  // ── The drive fills up: it stops, and says what it had saved ──
  await failEngine(app, 'export_voicemails', NO_ROOM);
  await openWindow(app);
  const full = await saveInto(app, path.join(scratch, 'full'));
  const stopped = only(path.join(scratch, 'full'));
  check('no room stops it, and it says what was saved and what was not', full.kind === 'alert' && /^Stopped early: saved 4 of 9/.test(full.title)
    && /enough space/.test(full.text) && full.rows.Notes?.state === 'saved' && full.rows['Photos and videos']?.state === 'not_saved', full);
  check('nothing is tried after that', !fs.existsSync(path.join(stopped, 'Messages')) && !fs.existsSync(path.join(stopped, 'Photos and videos')), fs.readdirSync(stopped));
  check('its page says it stopped', /class="warn"/.test(pageProblems(stopped).html) && pageProblems(stopped).dead.length === 0);
  await failEngine(app);

  if (process.platform === 'darwin') await smallDrive(app, scratch);
}

/** A real drive too small for the photos (macOS can make one in a file). */
async function smallDrive(app, scratch) {
  const image = path.join(scratch, 'small.dmg');
  const drive = path.join(scratch, 'small-drive');
  execFileSync('hdiutil', ['create', '-size', '80m', '-fs', 'HFS+', '-volname', 'Small', image], { stdio: 'ignore' });
  execFileSync('hdiutil', ['attach', image, '-nobrowse', '-mountpoint', drive], { stdio: 'ignore' });
  try {
    await openWindow(app);
    const asked = await saveInto(app, drive);
    const said = await app.eval(w => document.querySelector(`${w} [role=alert]`)?.innerText, WINDOW);
    check('a drive without the room is said before anything is written', asked?.small && /needs about \d+ MB, and\s+\d+ MB is free/.test(said ?? '')
      && !fs.readdirSync(drive).some(f => /iPhone/.test(f)), { said, there: fs.readdirSync(drive) });
    // Unticking the photos is enough: then it saves there, without asking for the folder again
    await app.eval(w => document.querySelector(`${w} input[value=photos]`).click(), WINDOW);
    const without = await app.waitFor(w => [...document.querySelectorAll(`${w} button`)].some(b => b.textContent.trim() === 'Save 8 of 9'), WINDOW, 5_000);
    check('without the photos there is room', !!without && await app.eval(w => !document.querySelector(`${w} [role=alert]`), WINDOW));
    await app.eval(w => document.querySelector(`${w} input[value=photos]`).click(), WINDOW);
    await app.trackNotices();
    await app.click('Save here anyway', { within: WINDOW });
    const res = await over(app);
    const folder = path.join(drive, fs.readdirSync(drive).find(f => /iPhone/.test(f)) ?? '');
    const photos = listFiles(path.join(folder, 'Photos and videos'));
    check('saved anyway, it stops when the drive is full and keeps the rest', res.kind === 'alert' && res.rows.Messages?.state === 'saved'
      && res.rows['Photos and videos']?.state === 'not_saved' && new RegExp(`The ${photos.length} photos saved before that are complete`).test(res.text), { res, photos: photos.length });
    check('no file is cut short', !listFiles(folder).some(f => f.endsWith('.partial')) && photos.every(f => looksValid(path.join(folder, 'Photos and videos', f))));
  } finally {
    execFileSync('hdiutil', ['detach', drive, '-force'], { stdio: 'ignore' });
  }
}
