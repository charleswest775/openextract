// The stream of events on the Timeline and People. Only the cards near the screen are in the page
// (src/hooks/useStreamWindow.ts): with every one kept, a Timeline scrolled to its end took 2.6 GB for
// 13,000 events. So this scrolls through whole streams as someone reading would, and checks that few
// cards are ever drawn, that each event still turns up once and in its place, that nothing on screen
// moves except by scrolling, and that keys, filters, open cards, copying and Save work as with all drawn.
import * as path from 'node:path';
import { check, counted, csvRows, launch, num, sleep } from '../harness.mjs';

/** Runs in the page, once: window.__stream, for looking at the stream and scrolling it. */
function install() {
  const pane = () => document.querySelector('[data-scroll-root]');
  const rect = e => e.getBoundingClientRect();
  /** The next scroll event (the app has dealt with it by then), or half a second without one. */
  const scrolled = () => new Promise(done => {
    const p = pane();
    const end = () => { p.removeEventListener('scroll', end); clearTimeout(timer); setTimeout(done); };
    const timer = setTimeout(end, 500);
    p.addEventListener('scroll', end);
  });
  const onScreen = sel => {
    const box = rect(pane());
    return [...pane().querySelectorAll(sel)].filter(e => rect(e).bottom > box.top + 1 && rect(e).top < box.bottom - 1);
  };
  const cards = () => onScreen('[data-entry-id]').map(card => {
    const row = card.closest('[role=listitem]');
    return { card, day: row.closest('section').getAttribute('aria-label'), place: Number(row.getAttribute('aria-posinset')), of: Number(row.getAttribute('aria-setsize')) };
  });
  /** The tallest stretch of the pane with no card, heading or closing line in it. */
  const emptiest = () => {
    const box = rect(pane());
    const drawn = [...onScreen('[data-entry-id], [data-day-heading], [data-stream-end]')].map(rect).sort((a, b) => a.top - b.top);
    let y = box.top, most = 0;
    for (const r of drawn) { most = Math.max(most, r.top - y); y = Math.max(y, r.bottom); }
    return Math.round(Math.max(most, box.bottom - y));
  };
  const atEnd = () => pane().scrollTop + pane().clientHeight >= pane().scrollHeight - 2;
  const drawn = () => pane().querySelectorAll('[data-entry-id]').length;

  /** Scrolls to the end (or back to the top), most of a screen at a time. */
  async function walk(down = true, limit = Infinity) {
    const seen = new Map(), out = { steps: 0, most: 0, events: 0, empty: 0, moved: [], order: [], heading: [] };
    let last = null;
    for (;;) {
      out.most = Math.max(out.most, drawn());
      out.empty = Math.max(out.empty, emptiest());
      const now = cards();
      for (const c of down ? now : [...now].reverse()) {
        const id = c.card.dataset.entryId;
        if (seen.has(id)) continue;
        seen.set(id, c);
        // The next card of the same day, or another day's first (going up: the one before, or a last one)
        const follows = !last ? true : c.day === last.day ? c.place === last.place + (down ? 1 : -1) : down ? c.place === 1 && last.place === last.of : c.place === c.of && last.place === 1;
        if (!follows) out.order.push([last.day, last.place, c.day, c.place]);
        last = c;
      }
      // Every card on screen has its date on screen above it (held at the top when it's further up), with the day's whole count
      const dates = onScreen('[data-day-heading]').map(h => ({ y: rect(h).top, says: h.innerText.replace(/\s+/g, ' ').trim() }));
      for (const c of now) {
        const date = dates.findLast(h => h.y < rect(c.card).bottom - 1);
        const count = /([\d,]+) events?$/.exec(date?.says ?? '');
        if (!date?.says.startsWith(c.day) || (count && Number(count[1].replace(/,/g, '')) !== c.of)) out.heading.push([date?.says, c.day, c.of]);
      }
      if (down ? atEnd() : pane().scrollTop <= 0) break;
      if (++out.steps >= limit) break;
      const step = Math.round(pane().clientHeight * 0.6) * (down ? 1 : -1);
      const held = down ? now.at(-1).card : now[0].card, y = rect(held).top;
      pane().scrollTop += step;
      await scrolled();
      // A card still on screen has moved by the scroll and nothing else
      if (!held.isConnected) out.moved.push('gone');
      else if (!(down ? atEnd() : pane().scrollTop <= 0) && Math.abs(rect(held).top - (y - step)) > 2) out.moved.push(Math.round(rect(held).top - (y - step)));
    }
    out.events = seen.size;
    out.closing = pane().lastElementChild.textContent;
    return out;
  }
  window.__stream = { pane, scrolled, cards, emptiest, atEnd, drawn, walk, rect };
}

/** The numbers in "That's all 3,876 messages, 14 calls and 1 shared note", added up. */
const total = says => [...says.matchAll(/[\d,]+(?= [a-zA-Z])/g)].reduce((n, m) => n + num(m[0]), 0);
/** Space between cards, days and the closing line that isn't a card: anything more is a gap someone would see. */
const GAP = 40;

export default {
  name: 'stream',
  about: 'the Timeline and People scrolled from end to end: few cards in the page, and nothing lost, moved or out of place',
  needs: ['maren-plain'],
  async run({ target, backups, out, scratch }) {
    const b = backups['maren-plain'];
    const app = await launch(target);
    const page = app.page;
    const see = fn => app.eval(fn);
    /** Waits until the pane has stopped scrolling (keys can scroll smoothly). */
    const settled = async () => { for (let last = null, n = 0; n < 40; n++) { await sleep(120); const now = await see(() => __stream.pane().scrollTop); if (now === last) return now; last = now; } return last; };
    const press = async key => { await page.keyboard.press(key); await sleep(150); return settled(); };
    const fine = (what, w, events) => {
      check(`${what}: every event is there once, in order`, w.events === events && w.order.length === 0, { events, seen: w.events, order: w.order.slice(0, 5) });
      check(`${what}: nothing on screen moves except by scrolling`, w.moved.length === 0, { steps: w.steps, moved: w.moved.slice(0, 10) });
      check(`${what}: no empty space where cards should be`, w.empty <= GAP, w.empty);
      check(`${what}: every card has its date above it, with that day's whole count`, w.heading.length === 0, w.heading.slice(0, 5));
    };
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      await app.eval(install);

      // ── The Timeline, from the newest event to the oldest and back ──
      check('Timeline opens', await app.open('Timeline', /[\d,]+ events/));
      await app.waitForText(/That's all [\d,]+ events/, 60_000);
      const events = num((await app.text()).match(/([\d,]+) events/)?.[1]);
      const down = await see(() => __stream.walk());
      counted('cards in the page, scrolling the Timeline to its end', down.most, 'cards');
      fine('down the Timeline', down, events);
      check('the end says how many there were', down.closing === `That's all ${events.toLocaleString('en-US')} events`, down.closing);
      fine('back up it', await see(() => __stream.walk(false)), events);

      // ── Keys ──
      // Pressed on a date heading, which opens nothing
      const heading = await see(() => { const h = __stream.rect(document.querySelector('[data-day-heading]')); return [h.left + 20, h.top + h.height / 2]; });
      await page.mouse.click(...heading);
      const height = await see(() => __stream.pane().clientHeight);
      const first = await press('PageDown');
      check('Page Down goes on by most of a screen', first > height * 0.5 && first <= height, { first, height });
      let at = first;
      for (let i = 0; i < 6; i++) at = await press('PageDown');
      check('and keeps going past the cards that were drawn', at > height * 4, { at, height });
      check('Page Up goes back', await press('PageUp') < at);
      at = await settled();
      check('the down arrow scrolls a little', await press('ArrowDown') > at);
      await press('End');
      await app.waitFor(() => __stream.atEnd() && __stream.emptiest() <= 40, null, 5_000);
      const end = await see(() => ({ atEnd: __stream.atEnd(), last: __stream.cards().at(-1), empty: __stream.emptiest(), drawn: __stream.drawn() }));
      check('End goes to the oldest event', end.atEnd && end.last?.place === end.last?.of && end.empty <= GAP, end);
      await press('Home');
      const top = await see(() => ({ at: __stream.pane().scrollTop, first: __stream.cards()[0], empty: __stream.emptiest() }));
      check('Home goes back to the newest', top.at === 0 && top.first?.place === 1 && top.empty <= GAP, top);

      // ── Larger text, and a smaller window, partway down ──
      const size = await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
      await see(async () => { __stream.pane().scrollTop = __stream.pane().scrollHeight / 2; await __stream.scrolled(); });
      await app.eval(() => window.openextract.textSize.set('larger'));
      await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 620));
      await sleep(600);
      const larger = await see(() => __stream.walk(true, 40));
      check('with larger text in a small window, nothing moves or goes missing either', larger.moved.length === 0 && larger.empty <= GAP && larger.order.length === 0 && larger.steps > 5,
        { ...larger, order: larger.order.slice(0, 5) });
      await page.screenshot({ path: `${out}/stream-larger-text.png` }).catch(() => {});
      await app.eval(() => window.openextract.textSize.set('default'));
      await app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), size);
      await sleep(400);

      // ── A card with something open stays, wherever the stream goes ──
      await see(async () => { __stream.pane().scrollTop = 0; await __stream.scrolled(); });
      const message = await see(() => {
        const c = __stream.cards().find(c => /^message:/.test(c.card.dataset.entryId) && __stream.rect(c.card).top > __stream.rect(__stream.pane()).top + 50);
        const r = __stream.rect(c.card);
        return [r.left + r.width / 2, r.top + 14];
      });
      await page.mouse.click(...message);
      check('a message opens from its card', !!(await app.waitForText(/Open in Messages/, 5_000)));
      const far = await see(async () => { __stream.pane().scrollTop = __stream.pane().scrollHeight * 0.7; await __stream.scrolled(); return { drawn: __stream.drawn(), empty: __stream.emptiest() }; });
      check('and stays open with the stream scrolled far away', /Open in Messages/.test(await app.text()) && far.empty <= GAP, far);
      await page.keyboard.press('Escape');
      check('Escape closes it', !!(await app.waitFor(() => !/Open in Messages/.test(document.body.innerText), null, 5_000)));

      // ── Selecting text down over several screens, and copying it ──
      await see(async () => { __stream.pane().scrollTop = 0; await __stream.scrolled(); });
      const from = await see(() => { const r = __stream.rect(__stream.cards()[1].card); return [r.left + 60, r.top + r.height / 2]; });
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(from[0] + 30, from[1] + 150, { steps: 4 });
      for (let i = 0; i < 12; i++) {
        await see(async () => { __stream.pane().scrollTop += 400; await __stream.scrolled(); });
        await page.mouse.move(from[0] + 30 + i, from[1] + 150);
      }
      const selected = await see(() => {
        const s = document.getSelection(), rows = [...document.querySelectorAll('[role=listitem]')].filter(e => s.containsNode(e, true));
        const joins = rows.slice(1).every((e, i) => { const a = Number(rows[i].ariaPosInSet), z = Number(e.ariaPosInSet); return z === a + 1 || (z === 1 && a === Number(rows[i].ariaSetSize)); });
        return { rows: rows.length, joins, words: s.toString().length };
      });
      await page.mouse.up();
      check('text selected down over several screens has every card between in it', selected.rows > 45 && selected.joins && selected.words > 1000, selected);
      await see(() => document.getSelection().removeAllRanges());

      // ── Filters go back to the top; Save takes every event, drawn or not ──
      await see(async () => { __stream.pane().scrollTop = 20_000; await __stream.scrolled(); });
      const dir = path.join(scratch, 'timeline-csv');
      const saved = await app.exportTo(dir, () => app.saveShown(), 'csv');
      const file = saved.files.find(f => f.endsWith('.csv'));
      check(`Save saves all ${events} events, with a few of them drawn`, !!file && csvRows(path.join(dir, file)) === events, { files: saved.files, rows: file && csvRows(path.join(dir, file)) });
      await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      check('turning off a kind goes back to the top', await see(async () => {
        [...document.querySelectorAll('button[aria-pressed]')].find(b => b.textContent.trim().startsWith('Messages')).click();
        await new Promise(r => setTimeout(r, 400));
        return __stream.pane().scrollTop === 0 && __stream.cards().every(c => !/^message:/.test(c.card.dataset.entryId));
      }));
      const fewer = num((await app.text()).match(/([\d,]+) events/)?.[1]);
      fine('without messages', await see(() => __stream.walk()), fewer);

      // ── One person ──
      check('People opens', await app.open('People', /Most in touch first/));
      await app.waitForText(/That's all [\d,]+ /, 30_000);
      const person = await see(() => __stream.walk());
      counted('cards in the page, scrolling a person on People to the end', person.most, 'cards');
      fine('down one person\'s history', person, total(person.closing));
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
