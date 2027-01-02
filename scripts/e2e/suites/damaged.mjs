// A backup whose databases are damaged (python/tests/damaged_backup.py): what couldn't be read is never called "not in
// this backup", nothing unknown is shown as 0, each screen says why with a way to report it, and Save everything saves
// the rest and names what it couldn't read.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch } from '../harness.mjs';

const WINDOW = '[role=dialog][aria-labelledby=save-everything-title]';
const WHY = /could not be read[^.]*\. The backup may be incomplete or damaged\./;
const SQLITE = /malformed|not a database|DatabaseError|disk image/i;

// The tile, and what its screen says it couldn't read
const GONE = {
  Messages: /Couldn't read the conversations/, 'Address book': /Couldn't read the address book/, Notes: /Couldn't read the notes/, 'Web history': /Couldn't read the web history/,
};

export default {
  name: 'damaged',
  about: 'a backup with damaged databases: what could not be read is said, and the rest is shown and saved',
  needs: ['damaged'],
  async run({ target, backups, out, scratch }) {
    const b = backups.damaged;
    const app = await launch(target);
    const text = async () => (await app.text()).replace(/\s+/g, ' ');
    const shot = name => app.page.screenshot({ path: path.join(out, `damaged-${name}.png`) }).catch(() => {});
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('a damaged backup opens', r.opened, r)) return;
      // Not homeTiles(), which waits for the number of messages
      await app.waitForText("Couldn't be read: open it to see why", 60_000);
      const tile = name => app.eval(n => [...document.querySelectorAll('button[aria-label], .border-dashed')].find(x => x.innerText.split('\n').includes(n))?.innerText.replace(/\s+/g, ' '), name);
      // Each says so as its own reading ends: on a busy machine not all at once
      const said = async (name, want) => { let now; for (let n = 0; n < 100 && (now = await tile(name)) !== want; n++) await new Promise(r => setTimeout(r, 200)); return now; };
      for (const name of Object.keys(GONE)) { const want = `${name} Couldn't be read: open it to see why`, now = await said(name, want); check(`main page: ${name} couldn't be read, with no number`, now === want, now); }
      check('main page: the calls that are known, and that they are not all', /^\d+ Calls Some couldn't be read$/.test(await tile('Calls')), await tile('Calls'));
      check('main page: the photos, and that their dates and albums are not', /^\d+ Photos Dates and albums couldn't be read$/.test(await tile('Photos')), await tile('Photos'));
      check('main page: nothing is called "not in this backup"', !/Not in this backup/.test(await text()), (await text()).slice(0, 900));
      await shot('home');

      for (const [name, says] of Object.entries(GONE)) {
        await app.home();
        await app.open(name);
        const said = await app.waitFor(src => (new RegExp(src).test(document.body.innerText) ? document.body.innerText.replace(/\s+/g, ' ') : null), says.source, 20_000);
        check(`${name}: its screen says it couldn't be read, why, and how to report it`, WHY.test(said ?? '') && /Report this problem/.test(said) && !/No notes|No saved contacts|No conversations/.test(said), said ?? await text());
        await shot(name.toLowerCase().replace(' ', '-'));
      }
      for (const [name, says] of Object.entries({ Calls: WHY, Photos: WHY, People: /Not everything could be read: Messages, Calls, Notes, Address book\./ })) {
        await app.home();
        await app.open(name);
        const said = await app.waitFor(src => { const t = document.body.innerText.replace(/\s+/g, ' '); return new RegExp(src).test(t) ? t : null; }, says.source, 20_000);
        check(`${name}: what could be read is listed, under a line that says it isn't all`, !!said, await text());
        await shot(name.toLowerCase());
      }

      await app.home();
      await app.open('Save to this computer');
      const panel = await app.waitFor(() => document.querySelector('[data-unreadable]')?.innerText.replace(/\s+/g, ' ') ?? null, null, 10_000);
      check('Save to this computer names what it has nothing of to save', /^Couldn't be read: Messages, Address book, Notes and Web history\./.test(panel ?? ''), panel);
      await shot('save');

      await app.click('Save everything');
      const window = await app.waitFor(w => {
        const section = document.querySelector(`${w} [data-unreadable]`);
        return section && { unread: [...section.querySelectorAll('li')].map(li => li.dataset.missing), calls: document.querySelector(`${w} input[value=calls]`)?.closest('label').innerText };
      }, WINDOW, 60_000);
      check('Save everything: they are in its list, apart from what the backup does not have', window?.unread.join() === 'messages,contacts,notes,browser_history' && /\d+ calls\. Some couldn't be read/.test(window.calls), window);
      await app.eval(w => document.querySelector(`${w} [data-unreadable]`).scrollIntoView(), WINDOW);
      await shot('everything');

      const dir = path.join(scratch, 'damaged');
      fs.mkdirSync(dir, { recursive: true });
      await app.stubDialogs(dir);
      await app.clearNotices();
      await app.trackNotices();
      await app.click('Save everything', { within: WINDOW });
      const next = await app.waitFor(() => (document.querySelector('[data-price-step]') ? 'price' : window.__seenNotices?.length ? 'over' : null), null, 60_000);
      if (next === 'price') await app.passPriceStep();
      const { notice } = await app.waitNotice(180_000);
      const rows = await app.eval(() => Object.fromEntries([...document.querySelectorAll('[data-save-checklist] li')].map(li => [li.querySelector('.font-medium').textContent, { state: li.dataset.state, text: li.innerText.replace(/\s+/g, ' ') }])));
      check('after it: not everything could be read, and the list names each', /Saved, but not everything could be read/.test(notice?.text ?? '')
        && ['Messages', 'Contacts', 'Notes', 'Web history'].every(k => rows[k]?.state === 'not_saved' && WHY.test(rows[k].text)) && rows.Calls?.state === 'partly' && rows.Voicemail?.state === 'saved', { notice, rows });
      await shot('everything-after');
      const folder = path.join(dir, fs.readdirSync(dir)[0] ?? '');
      const page = fs.readFileSync(path.join(folder, 'Start here.html'), 'utf-8');
      check('its page says it too, in words for people', ['Messages are', 'Contacts are', 'Notes are', 'Web history is'].every(k => page.includes(`${k} in this backup but could not be read.`)) && !SQLITE.test(page), page.slice(0, 1500));
      check('the photos, recordings and voicemails are saved', fs.readdirSync(path.join(folder, 'Photos and videos')).length > 0 && fs.existsSync(path.join(folder, 'Voicemail')) && !fs.existsSync(path.join(folder, 'Messages')), fs.readdirSync(folder));
      check("no screen says SQLite's own words", !SQLITE.test(await text()), await text());
    } finally {
      await app.close();
    }
  },
};
