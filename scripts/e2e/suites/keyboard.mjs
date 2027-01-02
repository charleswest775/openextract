// The app with no mouse, and what a screen reader goes by, which is where the focus is. Every window that
// opens on top of the screen is opened with Enter, gone round with Tab and back with Shift+Tab, and closed:
// the focus has to go into it, stay in it and come back to what opened it. A new screen's heading gets the
// focus. A photo, a message and a note open. A list of chats, people, notes or albums is one stop for Tab, and
// so are the photos and the calendar's months, and the arrows go along them; Calls and the address book can be
// scrolled, and any list from its screen's heading. What opens, what's picked in Photos and how many a search
// leaves is said, and every message says who wrote it. And the outline round what has the focus is whole, and not
// there at all for someone with a mouse.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch, sleep } from '../harness.mjs';

/** Runs in the page: window.__keys, which says where the focus is. It knows nothing of src/lib/focus.ts. */
function installKeys() {
  if (window.__keys) return;
  const ids = new Map();
  const id = e => { if (!ids.has(e)) ids.set(e, ids.size + 1); return ids.get(e); };
  const seen = e => e.checkVisibility({ visibilityProperty: true }) && e.getClientRects().length > 0;
  // The payment step comes over a picture that's open, though it's earlier on the page
  const top = () => document.querySelector('[data-price-step]')?.closest('[role=dialog]') ?? [...document.querySelectorAll('[role=dialog]')].filter(seen).at(-1) ?? null;
  const name = e => (e.getAttribute('aria-label') ?? (e.textContent.trim() || e.value || e.type || '')).slice(0, 40);
  window.__keys = {
    at() {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      return { id: id(e), name: name(e), tag: e.tagName.toLowerCase(), inside: !!top()?.contains(e), window: e === top(),
        outline: getComputedStyle(e).outlineStyle !== 'none', corner: getComputedStyle(e).borderTopLeftRadius };
    },
    /** What can be used in the window on top: of radio buttons, the one that's picked. */
    usable() {
      const all = [...(top()?.querySelectorAll('button, a[href], input, textarea, select') ?? [])].filter(e => seen(e) && !e.disabled && e.tabIndex >= 0);
      return all.filter(e => e.type !== 'radio' || e.checked || !all.some(o => o.type === 'radio' && o.name === e.name && o.checked)).map(e => ({ id: id(e), name: name(e) }));
    },
    /** The sides of the outline that something cuts off. */
    cut() {
      const e = document.activeElement, s = getComputedStyle(e);
      if (e === document.body || s.outlineStyle === 'none') return [];
      const out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth), r = e.getBoundingClientRect(), sides = new Set();
      for (let p = e.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const q = p.getBoundingClientRect(), left = q.left + p.clientLeft, over = q.top + p.clientTop;
        if (r.left - out < left - 0.5) sides.add('left');
        if (r.right + out > left + p.clientWidth + 0.5) sides.add('right');
        if (r.top - out < over - 0.5) sides.add('top');
        if (r.bottom + out > over + p.clientHeight + 0.5) sides.add('bottom');
      }
      return [...sides];
    },
    focus(within, words) {
      const e = [...document.querySelectorAll(within)].filter(seen).find(e => !e.disabled && (!words || (e.getAttribute('aria-label') ?? '').startsWith(words) || e.textContent.trim().startsWith(words)));
      e?.focus();
      return !!e && document.activeElement === e;
    },
    spot(within, words) {
      const e = [...document.querySelectorAll(within)].filter(seen).find(e => !words || (e.getAttribute('aria-label') ?? '').startsWith(words) || e.textContent.trim().startsWith(words));
      const r = e?.getBoundingClientRect();
      return r && [r.left + r.width / 2, r.top + r.height / 2];
    },
  };
}

export default {
  name: 'keyboard',
  about: 'the app with no mouse: windows hold the focus and give it back, new screens take it, photos open, the outline is whole',
  needs: ['maren-encrypted', 'einstein'],
  async run({ target, backups, scratch }) {
    const b = backups['maren-encrypted'];
    const app = await launch(target);
    const page = app.page;
    const at = async () => { await app.eval(installKeys); return app.eval(() => __keys.at()); };
    const press = async (key, times = 1) => { for (let i = 0; i < times; i++) { await page.keyboard.press(key); await sleep(40); } return at(); };
    const focus = async (within, words) => { await app.eval(installKeys); return app.eval(([w, t]) => __keys.focus(w, t), [within, words ?? null]); };
    const shows = (selector, ms = 15_000) => app.waitFor(s => !!document.querySelector(s), selector, ms);
    const gone = (selector, ms = 10_000) => app.waitFor(s => !document.querySelector(s), selector, ms);
    const WINDOW = '[role=dialog]';
    /** Presses what starts with those words, with Enter. Returns what it was. */
    const enter = async (within, words) => {
      if (!await focus(within, words)) return null;
      const was = await at();
      await page.keyboard.press('Enter');
      return was;
    };

    /**
     * Opens a window with Enter on what starts with those words, goes round it and back, and closes it.
     * `settled`: what's there once all of it is (it's read from the backup); `after`: left open, or what
     * should have the focus once it's closed.
     */
    const around = async (name, [within, words], { settled, close = () => press('Escape'), after } = {}) => {
      const opener = await enter(within, words);
      if (!check(`${name}: opens with Enter`, !!opener && !!(await shows(WINDOW)), { opener })) return false;
      await sleep(60);
      const start = await at();
      check(`${name}: the focus goes into it as it opens`, !!start?.inside, start);
      if (settled) await app.waitFor(settled, null, 30_000);
      await tour(name);
      if (after === 'open') return true;
      await close();
      await gone(WINDOW);
      await sleep(80);
      const back = await at();
      check(`${name}: what opened it has the focus again once it's closed`, after ? back?.name.startsWith(after) : back?.id === opener.id, { opener, back });
      return true;
    };
    /** Tab through everything in the window on top and round again, and Shift+Tab as far back. */
    const tour = async name => {
      await app.eval(installKeys);
      const usable = await app.eval(() => __keys.usable()), seen = [];
      let out = null, round = false;
      for (let i = 0; i < usable.length + 5 && !round && !out; i++) {
        const now = await press('Tab');
        if (!now?.inside) out = now ?? 'nothing';
        else if (seen.some(s => s.id === now.id)) round = now.id === seen[0].id;
        else seen.push(now);
      }
      const missed = usable.filter(u => !seen.some(s => s.id === u.id)).map(u => u.name);
      check(`${name}: Tab goes through everything in it and round again, never to the screen behind`, !out && round && missed.length === 0 && seen.length > 0,
        { out, missed, seen: seen.map(s => s.name) });
      let left = null;
      for (let i = 0; i < seen.length + 2 && !left; i++) { const now = await press('Shift+Tab'); if (!now?.inside) left = now ?? 'nothing'; }
      check(`${name}: so does Shift+Tab`, !left, left);
    };
    const heading = (name, words) => app.waitFor(words => { const e = document.activeElement; return e?.tagName === 'H1' && e.textContent.trim() === words ? true : null; }, words, 15_000)
      .then(async ok => check(name, !!ok, { want: words, has: await at(), heading: await app.eval(() => document.querySelector('h1')?.textContent) }));
    /** To a screen by its tile, from the main page. */
    const go = async (tile, title = tile) => {
      await enter('.titlebar button', 'OpenExtract');
      await shows('button[aria-label^="Messages"]');
      await enter('button[aria-label]', tile);
      await app.waitFor(t => document.querySelector('h1')?.textContent.trim() === t, title, 20_000);
      await sleep(700);
    };

    try {
      // ── The list of backups ──
      const first = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', first.opened, first)) return;
      await app.closeBackup();
      await press('Tab');
      await around('Settings', ['.titlebar button', 'Settings']);
      await around('Help', ['.titlebar button', 'Help']);

      const menu = await enter('button', 'More for');
      await shows('[role=menu]');
      const item = await at();
      check('a backup\'s ⋯ menu: the focus is on its first choice', item?.name.startsWith('Nickname'), { menu, item });
      check('the arrow goes on to the next', (await press('ArrowDown'))?.id !== item?.id && await app.eval(() => document.activeElement.matches('[role=menuitem]')), await at());
      check('Escape closes it, and its button has the focus', (await press('Escape'))?.id === menu?.id && !!(await gone('[role=menu]')), await at());
      await enter('button', 'More for');
      await shows('[role=menu]');
      for (let i = 0; i < 6 && await app.eval(() => !!document.querySelector('[role=menu]')); i++) await press('Tab');
      check('Tab past its end closes it', await app.eval(() => !document.querySelector('[role=menu]')));
      await enter('button', 'More for');
      await shows('[role=menu]');
      await around('Nickname', ['[role=menuitem]', 'Nickname'], { after: 'More for' });

      const two = path.join(scratch, 'two-backups');
      fs.mkdirSync(two, { recursive: true });
      for (const one of [b, backups.einstein]) fs.cpSync(one.dir, path.join(two, path.basename(one.dir)), { recursive: true });
      await app.stubDialogs(two);
      const cancel = async () => { await focus(`${WINDOW} button`, 'Cancel'); return press('Enter'); };
      const folder = ['button', await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => t.startsWith('Open a backup')))];
      await around('Choose a backup', folder, { close: cancel });

      await app.app.evaluate(({ ipcMain }) => {
        const real = globalThis.__call = ipcMain._invokeHandlers.get('sidecar:call');
        ipcMain._invokeHandlers.set('sidecar:call', async (e, method, params) => (method === 'list_backups'
          ? { success: false, error: 'FULL_DISK_ACCESS_REQUIRED:macOS is keeping OpenExtract from reading /Users/maren/Backup. Open System Settings' } : real(e, method, params)));
      });
      await around('Allow Full Disk Access', folder, { close: async () => { await focus(`${WINDOW} button`, 'Not now'); return press('Enter'); } });
      await app.app.evaluate(({ ipcMain }) => { ipcMain._invokeHandlers.set('sidecar:call', globalThis.__call); });

      await app.stubDialogs(b.dir);
      if (!await around('The password', folder, { close: cancel })) return;
      await enter(...folder);
      await shows('input[type=password]');
      await page.keyboard.type(b.password);
      await page.keyboard.press('Enter');
      await shows('.titlebar input[type=search]', 60_000);
      const device = await app.waitFor(() => document.querySelector('h1')?.textContent.trim() || null);
      await heading('unlocking a backup: its name has the focus', device);

      // ── Every screen ──
      await app.homeTiles();
      const tiles = await app.eval(() => [...document.querySelectorAll('button[aria-label]')].filter(b => !b.closest('.titlebar')).map(b => b.getAttribute('aria-label').split(', ')[0]));
      check('the main page has its tiles', tiles.length > 8, tiles);
      for (const tile of tiles) {
        await enter('button[aria-label]', tile);
        const title = await app.waitFor(was => { const h = document.querySelector('h1')?.textContent.trim(); return h && h !== was ? h : null; }, device, 15_000);
        await heading(`${tile}: its heading has the focus`, title);
        await enter('.titlebar button', 'Home');
        await heading(`Home, from ${tile}: the backup's name has the focus`, device);
      }
      const task = await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => t.startsWith('Save a conversation as a PDF')));
      await enter('button', task);
      await heading(`"${task?.slice(0, 28)}…": the heading of the screen it opens has the focus`, 'Messages');
      await enter('.titlebar button', 'OpenExtract');
      await heading('the logo, which stays: the backup\'s name has the focus', device);
      await focus('.titlebar input[type=search]');
      await page.keyboard.type('coffee');
      await app.waitFor(() => document.querySelector('.titlebar')?.innerText.includes('Search results'), null, 10_000);
      check('typing in the search box goes on, whatever comes up under it', (await at())?.tag === 'input', await at());
      await page.keyboard.press('Escape');

      // ── Every Save window ──
      const canSave = () => [...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Save' && !b.disabled);
      const SAVE = 'button:not(.titlebar *, [role=dialog] *)';
      await around('Save everything', [SAVE, 'Save everything'], { settled: () => !!document.querySelector('[role=dialog] input[type=checkbox]') });
      for (const [tile, title] of [['Messages'], ['WhatsApp'], ['People'], ['Address book'], ['Calls'], ['Notes'], ['Voice Memos'], ['Calendar'], ['Web history'], ['Timeline']]) {
        if (!tiles.includes(tile)) continue;
        await go(tile, title);
        await app.waitFor(s => [...document.querySelectorAll(s)].some(b => b.textContent.trim().startsWith('Save') && !b.disabled), SAVE, 20_000);
        await around(`${tile}: Save`, [SAVE, 'Save'], { settled: canSave });
        if (tile === 'Messages') {
          await enter('button', 'Media');
          await sleep(1000);
          await around('Messages: Save from all conversations', [SAVE, 'Save from all'], { settled: canSave });
        }
        if (tile === 'Web history') {
          await enter('button', 'View Full History');
          await app.waitFor(() => /Back|Overview/.test(document.querySelector('h1')?.parentElement?.textContent ?? '') || document.querySelector('h1'), null, 10_000);
          await heading('Web history, every visit: the heading has the focus', 'Web history');
        }
      }

      // ── "What's this worth to you?", over the Save window and by itself ──
      const ask = () => app.app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('support:status');
        ipcMain.handle('support:status', () => ({ paid: false, thanksSent: false, snoozed: false }));
      });
      await ask();
      await go('Messages');
      await app.stubDialogs(scratch);
      await app.opened();
      await enter(SAVE, 'Save');
      await app.saveReady();
      await focus(`${WINDOW} button`, 'Save');
      await press('Enter');
      await shows('[data-price-step]');
      await sleep(60);
      const asked = await at();
      check('the payment step has the focus, on no button of it', asked?.window === true, asked);
      await press('Enter');
      check('so Enter pressed twice pays for nothing and saves nothing', (await app.opened()).length === 0 && await app.eval(() => !!document.querySelector('[data-price-step]')));
      await tour('the payment step');
      await press('Escape');

      await go('Photos');
      await shows('[data-photo] img');
      await focus('[data-photo] button');
      await press('Space');
      await around('the payment step by itself', [SAVE, 'Save 1']);
      check('Escape there is for it alone: the photo is still picked', await app.eval(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Save 1 selected')));
      await press('Escape');

      // ── A photo ──
      await focus('h1');
      let photo = null, albums = [];
      const inPhotos = () => app.eval(() => !!document.activeElement.closest('[data-photo]'));
      const place = () => app.eval(() => Number(document.activeElement.closest('[data-photo]')?.getAttribute('aria-posinset') ?? 0));
      for (let i = 0; i < 60 && !photo; i++) {
        const now = await press('Tab');
        if (await app.eval(() => !!document.activeElement.closest('nav[aria-label=Albums]'))) albums.push(now?.name);
        if (await inPhotos()) photo = now;
      }
      check('the albums are one stop, at the one that\'s open', albums.length === 1 && albums[0].startsWith('All Photos'), albums);
      check('Tab gets to a photo before its tick', photo && !photo.name.startsWith('Select'), photo);
      check('the outline is round the photo, whole', photo?.outline && (await app.eval(() => __keys.cut())).length === 0);
      await page.keyboard.press('Enter');
      check('Enter opens it large, with the focus on Close', !!(await shows(WINDOW)) && (await at())?.name === 'Close', await at());
      await tour('a photo');
      check('Escape closes it, and it has the focus again', (await press('Escape'))?.id === photo?.id, await at());
      check('then comes its tick', (await press('Tab'))?.name === `Select ${photo?.name}`, await at());
      await press('Space');
      const picked = () => app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => /^Save [\d,]+ selected$/.test(t)) ?? null);
      check('which picks it', await picked() === 'Save 1 selected', await picked());
      const next = await press('ArrowRight');
      check('the arrow goes on to the next photo', next && !next.name.startsWith('Select') && await place() === 2 && next.outline, next);
      await press('Space');
      check('and Space on a photo picks it too', await picked() === 'Save 2 selected' && await app.eval(() => !document.querySelector('[role=dialog]')), await picked());
      await press('Escape');
      const went = [];
      for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'PageDown', 'End', 'Home']) {
        await press(key);
        went.push({ key, place: await place(), seen: await app.eval(() => { const [r, p] = [document.activeElement, document.querySelector('div.grid[role=list]').parentElement].map(e => e.getBoundingClientRect()); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1; }), cut: await app.eval(() => __keys.cut()) });
      }
      const [down, up, left, page1, end, top] = went.map(w => w.place);
      check('the arrows, the page keys, Home and End go over the photos', down > 2 && up === 2 && left === 1 && page1 > 1 && end > page1 && top === 1, went);
      check('and the one they get to is all on screen, with its outline', went.every(w => w.seen && w.cut.length === 0), went);
      await press('Tab', 2);
      check('two presses from a photo, past its tick, are past them all', !await inPhotos(), await at());
      await press('Shift+Tab', 3);
      const nav = await app.eval(() => { const rows = [...document.querySelectorAll('nav[aria-label=Albums] button')]; return { at: rows.indexOf(document.activeElement), of: rows.length, stops: rows.filter(r => r.tabIndex === 0).length }; });
      check('and three back are at the albums, not at every photo and album on the way', nav.at === 0 && nav.of > 5 && nav.stops === 1, nav);

      // ── What came up in Photos, for a screen reader ──
      await go('Photos');
      await app.eval(() => {
        const live = document.querySelector('h1').closest('header').parentElement.querySelector('.sr-only[role=status]');
        window.__said = [];
        if (!live) return;
        window.__said.push(...(live.textContent ? [live.textContent] : []));
        new MutationObserver(() => { if (live.textContent) window.__said.push(live.textContent); }).observe(live, { childList: true, characterData: true, subtree: true });
      });
      /** What was said since the last time, and the line on the screen that it's from. */
      const heard = async () => { await sleep(900); return app.eval(() => { const out = window.__said; window.__said = []; return { out, line: document.querySelector('h1').nextElementSibling?.textContent }; }); };
      const quietly = await heard();
      check('Photos opens with its name, and says nothing more by itself', quietly.out.length === 0, quietly);
      await focus('nav[aria-label=Albums] button');
      const album = await press('ArrowDown', 3);
      await press('Enter');
      const opened = await heard();
      check('an album says its name and how many photos, once', opened.out.length === 1 && opened.out[0] === opened.line && /^.+: [\d,]+ (photo|video)/.test(opened.out[0]), { album, opened });
      await press('Enter');
      const again = await heard();
      check('and once more when it\'s opened again', again.out.length === 1 && again.out[0] === opened.out[0], again);
      await press('Home');
      await press('Enter');
      await heard();
      await app.page.selectOption('select[aria-label="Show"]', 'video');
      const videos = await heard();
      check('another type says how many', videos.out.length === 1 && /^[\d,]+ videos?$/.test(videos.out[0]), videos);
      await app.page.selectOption('select[aria-label="Show"]', 'all');
      await heard();
      await focus('[data-date=from]');
      await press('Enter');
      await shows('[data-day-picker=from]');

      // ── The calendar's months ──
      await sleep(100);
      const month = () => app.eval(() => {
        const e = document.activeElement, r = e.getBoundingClientRect(), all = [...document.querySelectorAll('[data-months] .grid button')];
        // All of it to be seen: not under the year's heading, which stays at the top
        const seen = [[r.left + 4, r.top + 3], [r.right - 4, r.bottom - 3]].every(([x, y]) => document.elementFromPoint(x, y) === e);
        return { month: e.matches('[data-months] .grid *') ? e.dataset.pick : null, seen, stops: all.filter(b => b.tabIndex === 0).length, of: all.length };
      });
      const start = await month();
      check('the months are one stop for Tab', !!start.month && start.of >= 24 && start.stops === 1, start);
      const monthsBack = (m, n) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 - n)); return d.toISOString().slice(0, 7); };
      const back = [];
      for (let i = 1; i <= 15; i++) { await press('ArrowLeft'); back.push(await month()); }
      check('Left goes to the month before, from January to December too', back.every((b, i) => b.month === monthsBack(start.month, i + 1) && b.seen && b.stops === 1), { start, back });
      const on = [];
      for (let i = 14; i >= 0; i--) { await press('ArrowRight'); on.push(await month()); }
      check('and Right to the month after', on.every((b, i) => b.month === monthsBack(start.month, 14 - i) && b.seen), on);
      await press('ArrowLeft');
      await press('Enter');
      await press('Enter');
      await shows('[data-day-picker=to]');
      await press('Enter');
      const day = await heard();
      check('dates say how many photos are from them', day.out.length > 0 && day.out.at(-1) === day.line && /from these dates$/.test(day.line), day);
      await focus('button', 'Any date');
      await press('Enter');
      await heard();
      await enter('button', 'Select');
      await focus('[data-photo] [data-pressable]');
      await press('Space');
      await press('End');
      await press('Escape');
      const nothing = await heard();
      check('nothing is said there when nothing else was picked to show', nothing.out.length === 0, nothing);

      // ── A conversation's pictures, and the Timeline's cards ──
      await go('Messages');
      await enter('button', 'Media');
      await shows('button[aria-label*="photo" i] img, button[aria-label*="show" i]', 10_000);
      await app.eval(installKeys);
      const picture = await app.eval(() => { const e = [...document.querySelectorAll('button')].find(b => b.querySelector('img') && !b.closest('.titlebar')); return e?.getAttribute('aria-label') ?? null; });
      if (check('a conversation\'s Media has pictures', !!picture)) await around('a picture from a conversation', ['button', picture]);
      // Save on it: the payment step comes over it, can be answered there, and Escape in it isn't for the picture
      if (picture) {
        await enter('button', picture);
        await shows(`${WINDOW} img`);
        await focus(`${WINDOW} button`, 'Save');
        await press('Enter');
        await shows('[data-price-step]');
        await sleep(100);
        const over = await app.eval(() => {
          const step = document.querySelector('[data-price-step]'), box = step.closest('[role=dialog]');
          return { focus: box.contains(document.activeElement), buttons: [...step.querySelectorAll('button')].filter(b => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }).map(b => b.textContent.trim()) };
        });
        check('the payment step over an opened picture has the focus, and every button of it can be pressed', over.focus && over.buttons.length === 0, over);
        await tour('the payment step over a picture');
        await press('Escape');
        check('Escape there leaves the picture open, with Save in focus', !!await gone('[data-price-step]') && !!await app.waitFor(() => (document.querySelector('[role=dialog] img') && document.activeElement.textContent.trim() === 'Save') || null, null, 5_000), await at());
        await press('Escape');
        check('and then it closes the picture', !!await gone(WINDOW));
      }

      // ── The circles that pick single things: one stop for Tab, and the arrows get to every one ──
      for (const [tile, across] of [['Address book', true], ['Voicemail', false], ['Voice Memos', false], ['Messages', true]].filter(([tile]) => tiles.includes(tile))) {
        const name = tile === 'Messages' ? "A chat's Media" : tile;
        await go(tile);
        if (tile === 'Messages') { await enter('button', 'Media'); await shows('[data-pick]'); }
        const on = () => app.eval(() => {
          const e = document.activeElement, item = e?.closest('[data-list-item]');
          if (!item) return null;
          const all = [...document.querySelectorAll('[data-pick]')], list = item.closest('.overflow-y-auto').getBoundingClientRect(), r = e.getBoundingClientRect();
          return { circle: all.indexOf(e), of: all.length, item: [...document.querySelectorAll('[data-list-item]')].indexOf(item), stops: new Set([...document.querySelectorAll('[data-list-item] button')].filter(b => b.tabIndex === 0).map(b => b.closest('[data-list-item]'))).size, seen: r.top > list.top - 1 && r.bottom < list.bottom + 1 };
        });
        await focus('h1');
        let first = null;
        for (let i = 0; i < 30 && !first; i++) { await press('Tab'); first = await on(); }
        if (tile === 'Messages') { await press('Tab'); first = await on(); } // a picture, and then its circle, as in Photos
        if (!check(`${name}: Tab stops at the first circle, in one item of them all`, first?.circle === 0 && first.stops === 1 && first.of > 1, first)) continue;
        const says = await at();
        check(`${name}: and it says what it picks`, /^Select .{3}/.test(says.name) && says.outline, says);
        await press('Space');
        const next = across ? 'ArrowRight' : 'ArrowDown';
        // As many as there are, up to fifty: no circle is passed over
        const reached = [0], seen = [];
        for (let i = 1; i < Math.min(first.of, 50); i++) {
          let now = null;
          for (let j = 0; j < 4 && !(now?.circle >= 0); j++) { await page.keyboard.press(next); now = await on(); } // past recordings without one
          reached.push(now?.circle);
          seen.push(now?.seen);
        }
        check(`${name}: the arrow gets to every circle, and each can be seen`, reached.every((c, i) => c === i) && seen.every(Boolean), reached);
        await press('Space');
        check(`${name}: Space picks them`, await picked() === 'Save 2 selected' && await app.eval(() => document.activeElement.getAttribute('aria-pressed')) === 'true', await picked());
        let past = 0;
        while (past < 6 && await on()) { await press('Tab'); past++; }
        check(`${name}: and Tab is soon past them all`, past < 6, past);
        await press('Escape');
        check(`${name}: Escape lets go of them`, await picked() === null, await picked());
      }
      await go('Timeline');
      for (const [what, type] of [['a message', 'message'], ['a note', 'note'], ['a photo', 'photo']]) {
        // Only this kind, so that there's one on screen
        const there = await app.waitFor(t => !!document.querySelector(`[data-entry-id^="${t}:"] [role=button]`), type, 3_000)
          || await (async () => { await app.eval(async t => { const pane = document.querySelector('[data-scroll-root]'); for (let i = 0; i < 400 && !document.querySelector(`[data-entry-id^="${t}:"] [role=button]`); i++) { pane.scrollTop += pane.clientHeight; await new Promise(r => setTimeout(r, 20)); } }, type); return app.eval(t => !!document.querySelector(`[data-entry-id^="${t}:"] [role=button]`), type); })();
        if (check(`the Timeline: ${what} can be reached with Tab`, !!there)) await around(`the Timeline: ${what}`, [`[data-entry-id^="${type}:"] [role=button]`]);
      }

      // ── The people picker ──
      await go('Year');
      const everyone = await enter('button', 'Everyone');
      await shows('input[placeholder="Search contacts…"]');
      check('Year: Escape closes the list of people, and its button has the focus', (await press('Escape'))?.id === everyone?.id && !!(await gone('input[placeholder="Search contacts…"]')), await at());

      // ── A list is one stop: the arrows go along it, and Tab goes on to the page ──
      /** The row with the focus: which, of how many, whether it's the open one, and all of it on screen. */
      const row = () => app.eval(() => {
        const e = document.activeElement;
        if (!e?.matches('[data-list-row]')) return null;
        const rows = [...document.querySelectorAll('[data-list-row]')], [r, p] = [e, e.parentElement].map(x => x.getBoundingClientRect());
        return { n: rows.indexOf(e), of: rows.length, stops: rows.filter(x => x.tabIndex === 0).length, open: e.getAttribute('aria-current') === 'true', seen: r.top > p.top - 1 && r.bottom < p.bottom + 1 };
      });
      const toList = async () => { for (let i = 0; i < 20; i++) { await press('Tab'); const on = await row(); if (on) return on; } return null; };
      for (const tile of ['Messages', 'WhatsApp', 'People', 'Notes'].filter(t => tiles.includes(t))) {
        await go(tile);
        await focus('h1');
        const on = await toList();
        if (!check(`${tile}: Tab stops once in the list, at the one that's open`, on?.open && on.stops === 1 && on.of > 3, on)) continue;
        const past = await press('Tab');
        check(`${tile}: the next Tab is on the page beside it, not at ${on.of - 1} more rows`, !!past && !await row(), past);
        await press('Shift+Tab');
        check(`${tile}: Shift+Tab is back at the open one`, (await row())?.n === on.n, await row());
        const went = [];
        for (const key of ['Home', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'PageUp', 'Home', 'PageDown']) { const now = await press(key); went.push({ key, ...await row(), outline: now?.outline }); }
        const n = went.map(w => w.n), last = on.of - 1;
        check(`${tile}: the arrows, Home and End and the page keys go along it`, n.slice(0, 5).join() === [0, 1, 2, 1, last].join() && n[5] < last && n[6] === 0 && n[7] > 1, n);
        check(`${tile}: and the row they get to can be seen, with its outline`, went.every(w => w.seen && w.outline && w.stops === 1), went);
        await press('Enter');
        const opened = await app.waitFor(n => { const e = document.activeElement; return e?.matches('[data-list-row][aria-current=true]') && [...document.querySelectorAll('[data-list-row]')].indexOf(e) === n ? true : null; }, n[7], 10_000);
        check(`${tile}: Enter opens it, and it has the focus still`, !!opened, await row());
      }
      await go('Messages');
      await focus('.titlebar input[type=search]');
      const all = await app.eval(() => document.querySelectorAll('[data-list-row]').length);
      await page.keyboard.type('coffee');
      await app.waitFor(all => { const n = document.querySelectorAll('[data-list-row]').length; return n > 0 && n < all ? true : null; }, all, 20_000);
      await sleep(500);
      check('a search leaves fewer chats, and the typing where it is', (await at())?.tag === 'input', await at());
      const found = await toList();
      check('Tab gets to the one that\'s open among them', found?.open && found.of < all && found.stops === 1, { found, all });
      await focus('.titlebar input[type=search]');
      await press('Escape');
      await enter('button', 'Select');
      await toList();
      await press('Space');
      await press('ArrowDown');
      await press('Space');
      check('Select: Space ticks a row, and the one the arrow goes to', await app.eval(() => document.querySelectorAll('[data-list-row][aria-pressed=true]').length) === 2);
      await enter('button', 'Done');

      // ── What a screen reader says by itself: what opened, what a search left, and who wrote each message ──
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Accessibility.enable');
      for (const tile of ['Messages', 'WhatsApp'].filter(t => tiles.includes(t))) {
        await go(tile);
        const listen = () => app.eval(() => {
          const now = () => [...document.querySelectorAll('[role=status].sr-only')].map(e => e.textContent).join('|');
          let last = now();
          window.__heard = [];
          window.__ears?.disconnect();
          window.__ears = new MutationObserver(() => { const is = now(); if (is !== last && is) window.__heard.push(is.replace(/^\||\|$/g, '')); last = is; });
          window.__ears.observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        const heard = async () => { await sleep(1_500); return app.eval(() => window.__heard.splice(0)); };
        await sleep(600);
        await listen();
        await focus('[data-list-row]');
        await press('ArrowDown');
        await press('Enter');
        const over = await heard(), says = await app.eval(() => { const c = document.querySelector('[data-chat-count]'); return `${c.previousElementSibling.textContent}, ${c.textContent.split(' · ')[0]}`; });
        check(`${tile}: Enter on a chat says its name and how many messages, once`, over.length === 1 && over[0] === says && / messages?$/.test(says), { over, says });
        await press('Enter');
        check(`${tile}: Enter on it again says nothing, as nothing changed`, (await heard()).length === 0);
        // Who wrote each message, as Chromium gives it to a screen reader, and what a copy of the messages has
        const names = await app.eval(() => {
          const pane = document.querySelector('[data-thread-scroll]'), rows = [...pane.querySelectorAll('[data-message-id]')].filter(r => !r.querySelector('.bg-sand'));
          getSelection().selectAllChildren(pane);
          const copied = getSelection().toString().split('\n').filter(l => l.trim() === 'You').length;
          getSelection().removeAllRanges();
          return { rows: rows.length, without: rows.filter(r => !r.querySelector('[data-who]') && !r.querySelector('.relative > .text-xs:first-child')?.textContent).length, mine: rows.filter(r => r.querySelector('[data-who=You]')).length, copied, wide: document.documentElement.scrollHeight - innerHeight };
        });
        const tree = (await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n => !n.ignored && n.role?.value === 'StaticText').map(n => n.name?.value.trim());
        check(`${tile}: every message says who wrote it`, names.rows > 5 && names.without === 0 && names.mine > 0 && tree.filter(t => t === 'You').length === names.mine, { ...names, heard: tree.filter(t => t === 'You').length });
        check(`${tile}: which isn't copied with the messages, and takes no room`, names.copied === 0 && names.wide <= 0, names);
        await listen();
        await focus('.titlebar input[type=search]');
        await page.keyboard.type('coffee', { delay: 60 });
        const left = await heard();
        check(`${tile}: a search says how many it left, once it's typed`, left.length === 1 && /^(\d+ of [\d,]+ (conversations|chats) that match “coffee”|No messages match)/.test(left[0]), left);
        await app.eval(() => window.__ears.disconnect());
        await press('Escape');
      }
      await cdp.send('Accessibility.disable');
      await cdp.detach();

      // ── Nothing to press in them, but more than a screenful ──
      for (const [tile, name] of [['Calls', 'Calls, newest first'], ['Address book', 'Cards']]) {
        await go(tile);
        await focus('h1');
        let on = null;
        for (let i = 0; i < 8 && on?.name !== name; i++) on = await press('Tab');
        const cut = await app.eval(() => __keys.cut());
        check(`${tile}: Tab stops at the list, with a whole outline`, on?.name === name && on.outline && cut.length === 0, { on, cut });
        const scrolled = (to, ms = 5_000) => app.waitFor(to => { const e = document.activeElement, most = e.scrollHeight - e.clientHeight; return most > 0 && (to === 'end' ? e.scrollTop > most - 2 : to === 'top' ? e.scrollTop === 0 : e.scrollTop > 0) ? true : null; }, to, ms);
        await press('PageDown');
        check(`${tile}: Page Down scrolls it`, !!await scrolled('on'));
        // A long one is drawn a part at a time, so the first End is at the end of what's there by then
        let ends = 0, end = null;
        while (!end && ends < 8) { ends++; await press('End'); end = await scrolled('end', 1_500); }
        check(`${tile}: End gets to its end`, !!end, { ends });
        await press('Home');
        check(`${tile}: Home is back at the top`, !!await scrolled('top'));
      }

      // ── A new screen's heading has the focus: the page keys scroll its list from there ──
      for (const tile of ['Address book', 'Calls', 'Messages', 'People', 'Notes', 'Timeline', 'Photos'].filter(t => tiles.includes(t))) {
        await go(tile);
        const on = await at();
        /** What scrolls on the screen, and how far down each is. */
        const panes = () => app.eval(() => [...document.querySelector('h1').closest('.overflow-hidden').querySelectorAll('.overflow-y-auto')].filter(p => p.scrollHeight > p.clientHeight + 1)
          .map(p => ({ menu: !!p.closest('nav'), at: Math.round(p.scrollTop), most: p.scrollHeight - p.clientHeight, page: p.clientHeight })));
        const before = (await panes()).findIndex(p => !p.menu);
        if (!check(`${tile}: its heading has the focus, and it has a list to scroll`, on?.tag === 'h1' && before >= 0, { on, panes: await panes() })) continue;
        const list = async key => { await press(key); await sleep(150); return (await panes())[before]; };
        const down = await list('PageDown'), more = await list('PageDown'), up = await list('PageUp');
        check(`${tile}: Page Down and Page Up there scroll the list`, down.at > 0 && down.at <= down.page && (more.at > down.at || more.at >= more.most - 2) && up.at < more.at, { down, more, up });
        let end = null;
        for (let i = 0; i < 8 && !end; i++) { const now = await list('End'); if (now.at >= now.most - 2) end = now; }
        check(`${tile}: End and Home go to its ends, and the heading has the focus still`, !!end && (await list('Home')).at === 0 && (await at())?.id === on.id, { end, now: await at() });
      }

      // ── What opened, and how many, for a screen reader ──
      const said = async act => {
        await app.eval(() => {
          window.__said = [];
          window.__hears?.disconnect();
          window.__hears = new MutationObserver(all => { for (const m of all) { const e = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[role=status], [aria-live=polite]'); if (e?.textContent.trim()) window.__said.push(e.textContent.trim()); } });
          window.__hears.observe(document.querySelector('h1').closest('.overflow-hidden'), { childList: true, characterData: true, subtree: true });
        });
        await act();
        await sleep(1500);
        return app.eval(() => window.__said);
      };
      for (const [tile, opened] of [['People', /^.+, [\d,]+ .+/], ['Notes', /^.+ is open$/]]) {
        if (!tiles.includes(tile)) continue;
        await go(tile);
        await sleep(1500);
        check(`${tile}: nothing is said when nothing changes`, (await said(async () => { await press('PageDown'); })).length === 0, await app.eval(() => window.__said));
        await focus('[data-list-row][aria-current=true]');
        const other = await said(async () => { await press('ArrowDown'); await press('Enter'); });
        const title = await app.eval(() => [...document.querySelectorAll('h2')].at(-1).textContent.trim());
        check(`${tile}: what Enter opens is said, once`, other.length === 1 && opened.test(other[0]) && other[0].startsWith(title), { other, title });
        await focus('.titlebar input[type=search]');
        const word = title.split(' ')[0], search = await said(async () => { await page.keyboard.type(word); });
        check(`${tile}: how many a search leaves is said, once the typing stops`, search.length === 1 && / of [\d,]+ (people and groups|notes) that match “/.test(search[0]) && search[0].includes(`“${word}”`), { word, search });
        const none = await said(async () => { await page.keyboard.type('zzqx'); });
        check(`${tile}: and that there are none`, none.length === 1 && none[0] === `${tile === 'People' ? 'No one matches' : 'No notes match'} "${word}zzqx"`, none);
        await press('Escape');
      }

      // ── The outline ──
      for (const tile of ['Messages', 'WhatsApp', 'People', 'Notes', 'Voicemail', 'Voice Memos', 'Calendar', 'Photos'].filter(t => tiles.includes(t))) {
        await go(tile);
        await focus('h1');
        const cut = [];
        let rows = 0;
        for (let i = 0; i < 28; i++) {
          const now = await press(rows < 12 && await row() ? 'ArrowDown' : 'Tab'); // along a list that's one stop, and on
          const sides = await app.eval(() => __keys.cut());
          if (await app.eval(() => !!document.activeElement?.matches('.w-full, [data-pick]'))) rows++;
          if (sides.includes('left') || sides.includes('right')) cut.push({ on: now?.name, sides });
        }
        check(`${tile}: the outline is whole at both sides, wherever Tab stops`, cut.length === 0 && (rows > 0 || tile === 'Photos'), { rows, cut: cut.slice(0, 5) });
      }

      // ── With a mouse there's nothing to see of all this ──
      const click = async (within, words) => { await app.eval(installKeys); const spot = await app.eval(([w, t]) => __keys.spot(w, t), [within, words ?? null]); if (spot) await page.mouse.click(...spot); await sleep(150); return !!spot; };
      const quiet = now => now && !now.outline;
      await click('.titlebar button', 'OpenExtract');
      await sleep(300);
      check('a click on the logo: no outline round the heading', quiet(await at()) && (await at()).tag === 'h1', await at());
      await click('.titlebar button', 'Settings');
      await shows(WINDOW);
      check('a click opens Settings: no outline round it', quiet(await at()) && (await at()).window, await at());
      check('nor when the arrow keys scroll it', quiet(await press('ArrowDown')), await at());
      const settings = await press('Escape');
      check('nor round Settings once Escape closes it, and its corners are as they were', quiet(settings) && settings.name === 'Settings' && parseFloat(settings.corner) > 100, settings);
      await click('button[aria-label]', 'Messages');
      await shows('[data-list-row]');
      await sleep(700);
      await click('[data-list-row]');
      const clicked = await at(), before = await row();
      await press('ArrowDown');
      check('after a click on a chat the arrow keys scroll the list, as ever', (await at())?.id === clicked?.id && before?.n === 0
        && !!await app.waitFor(() => document.activeElement.parentElement.scrollTop > 0 || null, null, 3_000), { clicked, now: await at() });
      await click('.titlebar button', 'Home');
      await click('button[aria-label]', 'Calls');
      await app.waitFor(() => !!document.querySelector('td') || null, null, 15_000);
      await click('td');
      check('a click in the calls: no outline round them', quiet(await at()), await at());
      check('nor when Page Down scrolls them', quiet(await press('PageDown')) && !!await app.waitFor(() => document.querySelector('[role=region]')?.scrollTop > 0 || null, null, 3_000), await at());
      await click('.titlebar button', 'Home');
      await click('button[aria-label]', 'Photos');
      await shows('[data-photo] img');
      await sleep(500);
      await click('[data-photo] img');
      check('a click opens a photo', !!(await shows(WINDOW)) && quiet(await at()), await at());
      check('no outline round it once Escape closes it', quiet(await press('Escape')) && await app.eval(() => !!document.activeElement.closest('[data-photo]')), await at());
      check('nor when Page Down scrolls on', quiet(await press('PageDown')), await at());
      check('Tab brings the outline back', (await press('Tab'))?.outline === true, await at());
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
