// A long chat, read back to its start. Only the messages near the screen are in the page
// (src/components/explore/ChatThread.tsx), and the older ones come in by themselves: with every one
// kept, 26,000 messages took 1.5 GB and each page of 200 froze the window for a second. So this reads
// whole chats as someone would, and checks that every message turns up once and in its place, that
// nothing on screen moves except by scrolling, that Home and End go to the chat's own ends in one press,
// and that a page that can't be read says so and can be tried again.
// Set OE_E2E_THREAD=<a backup's folder> to run it on another made-up phone, such as one with a huge chat.
import { check, counted, launch, sleep, timing } from '../harness.mjs';

/** Runs in the page, once: window.__thread. */
function install() {
  const pane = () => document.querySelector('[data-thread-scroll]');
  const rect = e => e.getBoundingClientRect();
  const rows = () => [...pane().querySelectorAll('[data-row]')];
  const onScreen = sel => { const b = rect(pane()); return [...pane().querySelectorAll(sel)].filter(e => rect(e).bottom > b.top + 1 && rect(e).top < b.bottom - 1); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const scrolled = () => new Promise(done => {
    const p = pane(); const end = () => { p.removeEventListener('scroll', end); clearTimeout(timer); setTimeout(done); };
    const timer = setTimeout(end, 300); p.addEventListener('scroll', end);
  });
  const more = which => pane().dataset.more.includes(which);
  const again = which => [...pane().querySelectorAll('button')].find(b => b.textContent === `Load ${which} messages`);
  /** The tallest stretch of the pane with nothing in it. */
  const emptiest = () => {
    const b = rect(pane()); let y = b.top, most = 0;
    for (const r of onScreen('[data-row], [data-day-heading], button').map(rect).sort((a, z) => a.top - z.top)) { most = Math.max(most, r.top - y); y = Math.max(y, r.bottom); }
    return Math.round(Math.max(most, b.bottom - y));
  };
  const where = () => { const on = onScreen('[data-row]'); const b = rect(pane()); return { first: on[0]?.dataset.row, y: on[0] && Math.round(rect(on[0]).top - b.top), last: on.at(-1)?.dataset.row, drawn: rows().length, empty: emptiest(), loaded: Number(pane().dataset.loaded), keys: document.activeElement === pane() }; };
  /** Reads to the start (or the newest), most of a screen at a time, as fast as it goes. */
  async function read(up, ms) {
    const out = { ids: [], most: 0, empty: 0, moved: [], twice: 0, freeze: 0, end: false, days: [] }, seen = new Set(), end = performance.now() + ms;
    let last = performance.now(); const clock = setInterval(() => { const n = performance.now(); out.freeze = Math.max(out.freeze, Math.round(n - last - 10)); last = n; }, 10);
    while (performance.now() < end) {
      const now = rows().map(r => r.dataset.row);
      out.most = Math.max(out.most, now.length); if (new Set(now).size !== now.length) out.twice++;
      out.empty = Math.max(out.empty, emptiest());
      const on = onScreen('[data-row]');
      for (const r of up ? [...on].reverse() : on) if (!seen.has(r.dataset.row)) { seen.add(r.dataset.row); out.ids.push(r.dataset.row); }
      for (const h of onScreen('[data-day-heading]')) if (!out.days.includes(h.innerText)) out.days.push(h.innerText);
      const p = pane(), left = up ? p.scrollTop : p.scrollHeight - p.clientHeight - p.scrollTop;
      if (left <= 1) { if (!more(up ? 'older' : 'newer')) { out.end = true; break; } await wait(20); continue; }
      const held = up ? on[0] : on.at(-1), y = rect(held).top, step = Math.min(left, Math.round(p.clientHeight * 0.7)) * (up ? -1 : 1);
      p.scrollTop += step; await scrolled();
      if (!held.isConnected) out.moved.push('gone'); else if (Math.abs(rect(held).top - (y - step)) > 2) out.moved.push(Math.round(rect(held).top - (y - step)));
    }
    clearInterval(clock); if (up) out.ids.reverse(); return out;
  }
  window.__thread = { pane, rows, where, read, again, wait, scrolled, emptiest };
}

export default {
  name: 'thread',
  about: 'a long chat read back to its start: few messages in the page, and none lost, moved or there twice',
  needs: ['maren-plain'],
  async run({ target, backups, out }) {
    const dir = process.env.OE_E2E_THREAD ?? backups['maren-plain'].dir, big = !!process.env.OE_E2E_THREAD;
    const app = await launch(target);
    const see = (fn, arg) => app.eval(fn, arg);
    try {
      const r = await app.openBackup(dir, null);
      if (!check('backup opens', r.opened, r)) return;
      const udid = dir.split(/[\\/]/).pop();
      await app.open('Messages', /\d+ conversations/);
      const chats = [...(await app.api('call', 'list_conversations', { udid })).value.data.conversations].sort((a, z) => z.message_count - a.message_count);
      const chat = chats[0];
      const all = (await app.api('call', 'get_messages', { udid, chat_id: chat.chat_id, offset: 0, limit: 200_000 })).value.data.messages
        .filter(m => !m.is_reaction).map(m => ({ id: String(m.message_id), text: m.text }));
      await app.click(chats[1].display_name);
      await app.click(chat.display_name);
      await app.waitFor(id => document.querySelector(`[data-thread-scroll] [data-row="${id}"]`) ? true : null, all.at(-1).id, 15_000);
      await app.eval(install);
      await sleep(300);
      const opened = await see(() => __thread.where());
      check('a chat opens at its newest message', opened.last === all.at(-1).id && opened.empty <= 40, opened);

      // ── Home and End with one page loaded: the chat's own first and last message, each in one press ──
      const shown = id => app.waitFor(id => {
        const e = document.querySelector(`[data-thread-scroll] [data-row="${id}"]`), p = e?.closest('[data-thread-scroll]').getBoundingClientRect(), q = e?.getBoundingClientRect();
        return q && q.bottom > p.top && q.top < p.bottom || null;
      }, id, 15_000);
      await see(() => __thread.pane().focus());
      const t0 = performance.now();
      await app.page.keyboard.press('Home'); await shown(all[0].id);
      timing('Home, to the first message of a long chat', performance.now() - t0);
      await sleep(300);
      const first = await see(() => __thread.where());
      check('Home, once, goes to the first message of the chat, with nothing between loaded', all.length > 250 && first.first === all[0].id && first.loaded <= 200 && first.empty <= 60, { ...first, of: all.length });
      await app.page.keyboard.press('End'); await shown(all.at(-1).id); await sleep(300);
      const newest = await see(() => __thread.where());
      check('and End, once, to the newest', newest.last === all.at(-1).id && newest.loaded <= 200 && newest.empty <= 40, newest);
      check('no line to load more: they come by themselves', !(await see(() => __thread.again('older') || __thread.again('newer'))));

      // ── A page that can't be read: said where Home would have gone, and the way to try again is there ──
      await app.app.evaluate(({ ipcMain }) => {
        const real = globalThis.__call = ipcMain._invokeHandlers.get('sidecar:call');
        ipcMain._invokeHandlers.set('sidecar:call', async (e, method, params) => (method === 'get_messages' ? { success: false, error: 'the drive went away' } : real(e, method, params)));
      });
      await app.page.keyboard.press('Home');
      const said = await app.waitFor(() => {
        const e = document.querySelector('[data-thread-scroll] [role=alert]'), p = e?.closest('[data-thread-scroll]');
        return e && p.scrollTop === 0 ? e.textContent : null;
      }, null, 10_000);
      check("Home that can't be read says why, at the first message there is, and keeps the messages", /the drive went away/.test(said ?? '') && (await see(() => __thread.where())).loaded === newest.loaded, said);
      await app.page.screenshot({ path: `${out}/thread-again.png` }).catch(() => {});
      await app.app.evaluate(({ ipcMain }) => { ipcMain._invokeHandlers.set('sidecar:call', globalThis.__call); });
      // Clicked twice at once: the page came in twice. And the line goes, so the messages have the keyboard, or every key would be dead
      const twice = await see(async () => {
        const b = __thread.again('older'), was = __thread.where(), y = () => __thread.rows().find(r => r.dataset.row === was.first)?.getBoundingClientRect().top, from = y();
        b?.focus(); b?.click(); b?.click(); await __thread.wait(900);
        return { asked: !!b, was, moved: y() - from, now: __thread.where(), gone: !__thread.again('older') };
      });
      check('Load older messages, clicked twice, leaves what is being read where it is', twice.asked && Math.abs(twice.moved) <= 2 && twice.now.loaded > twice.was.loaded && twice.now.loaded <= twice.was.loaded + 200, twice);
      check('and goes, with the keyboard left in the messages', twice.gone && twice.now.keys, twice);
      await app.page.keyboard.press('End'); await shown(all.at(-1).id); await sleep(300);

      const limit = big ? 45_000 : 30_000;
      const up = await see(ms => __thread.read(true, ms), limit);
      counted('messages in the page, reading a long chat to its start', up.most, 'messages');
      const want = all.slice(all.findIndex(m => m.id === up.ids[0])).map(m => m.id);
      check(`read back ${big ? 'for a while' : 'to its start'}: every message once, in order`, (big || up.end) && up.ids.join() === want.join() && up.twice === 0, { end: up.end, got: up.ids.length, want: want.length, of: all.length, twice: up.twice });
      check('nothing on screen moves except by scrolling, as older ones come in', up.moved.length === 0, up.moved.slice(0, 10));
      check('no empty space where messages should be', up.empty <= 60, up.empty);
      check('each day is said once', new Set(up.days).size === up.days.length && up.days.length > 1, up.days.length);
      check('no freeze anyone would notice', up.freeze < 400, `${up.freeze} ms`);
      await app.page.screenshot({ path: `${out}/thread-start.png` }).catch(() => {});
      const down = await see(ms => __thread.read(false, ms), limit);
      check('and down to the newest again', (big || (down.end && down.ids.join() === all.map(m => m.id).join())) && down.moved.length === 0 && down.twice === 0 && down.empty <= 60,
        { end: down.end, got: down.ids.length, moved: down.moved.slice(0, 5), empty: down.empty });

      // ── Keys ──
      await see(() => __thread.pane().focus());
      await app.page.keyboard.press('Home'); await sleep(500);
      const home = await see(() => __thread.where());
      if (!big) check('Home goes to the first message', home.first === all[0].id, home);
      await app.page.keyboard.press('End'); await sleep(500);
      const end = await see(() => __thread.where());
      check('End goes to the newest', end.last === all.at(-1).id && end.empty <= 40, end);

      // ── A message far back that a search finds, in a chat just opened: shown in the middle, and the newer ones follow ──
      const words = t => (t ?? '').toLowerCase();
      const only = (m, its) => m.text?.length > 20 && !/["|]/.test(m.text) && its.filter(x => words(x.text).includes(words(m.text))).length === 1;
      const old = all.slice(0, Math.max(40, all.length - 900)).find(m => only(m, all));
      if (check('there is an old message to search for', !!old)) {
        await app.open('Messages', /\d+ conversations/);
        await app.click(chats[1].display_name); await sleep(300);
        await app.page.fill('.titlebar input[type=search]', `"${old.text}"`);
        await app.waitFor(name => [...document.querySelectorAll('button')].some(b => b.textContent.startsWith(name) && /1 match/.test(b.textContent)) || null, chat.display_name, 30_000);
        await app.click(chat.display_name);
        const mid = await app.waitFor(id => {
          const e = document.querySelector(`[data-thread-scroll] [data-row="${id}"]`), p = e?.closest('[data-thread-scroll]').getBoundingClientRect(), q = e?.getBoundingClientRect();
          return q && Math.abs((q.top + q.bottom) / 2 - (p.top + p.bottom) / 2) < p.height / 3 ? { marked: !!e.querySelector('.outline') } : null;
        }, old.id, 15_000);
        check('a search goes to it, in the middle of the screen, outlined', !!mid?.marked, mid ?? await see(() => __thread.where()));
        await app.page.screenshot({ path: `${out}/thread-found.png` }).catch(() => {});
        await app.page.fill('.titlebar input[type=search]', ''); await sleep(600);
        const on = await see(ms => __thread.read(false, ms), big ? 8_000 : limit);
        const from = all.findIndex(m => m.id === on.ids[0]);
        check('read on from there, the newer ones come in by themselves, once each', (big || on.end) && on.ids.length > 5 && on.ids.join() === all.slice(from, from + on.ids.length).map(m => m.id).join() && on.moved.length === 0,
          { end: on.end, got: on.ids.length, moved: on.moved.slice(0, 5) });
      }

      // ── One a screen or two above the end of a chat not looked at yet: it's among the messages drawn as the
      // chat opens, and the chat, still on its way to its end, went there after it ──
      const [opens] = (await app.api('call', 'list_conversations', { udid })).value.data.conversations; // Messages opens on it
      const near = [];
      for (const c of chats.filter(c => c.chat_id !== opens.chat_id && c.message_count >= 60).slice(0, 3)) {
        const its = (await app.api('call', 'get_messages', { udid, chat_id: c.chat_id, offset: 0, limit: 200 })).value.data.messages.filter(m => !m.is_reaction);
        const m = its.slice(-16, -8).find(m => only(m, its));
        if (m) near.push({ id: String(m.message_id), text: m.text, in: c.display_name, after: its.length - 1 - its.indexOf(m) });
      }
      const stayed = [];
      for (const { id, text } of near) {
        await app.home();
        await app.open('Messages', /\d+ conversations/);
        await app.page.fill('.titlebar input[type=search]', `"${text}"`);
        await app.waitFor(id => document.querySelector(`[data-thread-scroll] [data-row="${id}"]`) ? true : null, id, 30_000);
        await sleep(1_500);
        stayed.push(await see(id => {
          const e = document.querySelector(`[data-thread-scroll] [data-row="${id}"]`), p = document.querySelector('[data-thread-scroll]').getBoundingClientRect(), q = e?.getBoundingClientRect();
          return !!q && q.top >= p.top && q.bottom <= p.bottom && !!e.querySelector('.outline');
        }, id));
        await app.page.fill('.titlebar input[type=search]', '');
      }
      check('a search goes to a message near the end of a chat too, and stays there', stayed.length > 0 && stayed.every(Boolean), { stayed, near });
      await app.click(chat.display_name); await shown(all.at(-1).id); await sleep(300);

      // ── A smaller window and larger text, partway: about the same messages stay on screen ──
      const size = await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
      const was = await see(async () => { __thread.pane().scrollTop = __thread.pane().scrollHeight / 2; await __thread.scrolled(); return __thread.where(); });
      await app.eval(() => window.openextract.textSize.set('larger'));
      await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 620));
      await sleep(700);
      const now = await see(() => __thread.where());
      const place = id => all.findIndex(m => m.id === id);
      check('with larger text in a small window, it stays about where it was', Math.abs(place(now.first) - place(was.first)) < 15 && now.empty <= 60, { was, now });
      const small = await see(() => __thread.read(true, 4_000));
      check('and nothing moves or is missing there either', small.moved.length === 0 && small.twice === 0 && small.empty <= 60, { ...small, ids: small.ids.length });
      await app.eval(() => window.openextract.textSize.set('default'));
      await app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), size);
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
