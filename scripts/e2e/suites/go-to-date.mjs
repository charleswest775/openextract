// The calendar button over an open chat (src/components/explore/GoToDate.tsx), in Messages and WhatsApp: it picks
// From and To, the same dates as under Filter, and the chat opens at the first message from them without all
// between being loaded; dates with nothing open it at the nearest messages and say so; it's over Media too, and
// it all works from the keyboard. Days are this computer's.
// Set OE_E2E_THREAD=<a backup's folder> to run it on another made-up phone, such as one with a huge chat.
import { check, launch, sleep, timing } from '../harness.mjs';

const BUTTON = '[data-go-to-date]', PICKER = '[data-day-picker][role=dialog]';
const pad = n => String(n).padStart(2, '0');
const dayOf = iso => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const daysAfter = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const messages = n => `${n.toLocaleString('en-US')} message${n === 1 ? '' : 's'}`;

/** What the chat shows: its first and last message, the one at the top of the screen, and what's said of them. */
const now = () => {
  const p = document.querySelector('[data-thread-scroll]'), box = p.getBoundingClientRect();
  const on = [...p.querySelectorAll('[data-row]')].filter(e => { const r = e.getBoundingClientRect(); return r.bottom > box.top + 2 && r.top < box.bottom - 2; });
  const note = p.querySelector('[data-day-note]');
  return {
    first: on[0]?.dataset.row, y: on[0] && Math.round(on[0].getBoundingClientRect().top - box.top), last: on.at(-1)?.dataset.row, loaded: Number(p.dataset.loaded),
    over: document.querySelector('[data-chat-count]')?.textContent ?? '', note: note?.textContent ?? '', noteOn: note?.closest('[data-row]').dataset.row ?? null,
    onScreen: on.map(e => e.dataset.row), filter: [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => /^Filter/.test(t)),
    save: [...document.querySelectorAll('header button')].map(b => b.textContent.trim()).filter(t => /^Save/.test(t)),
    inChat: document.activeElement === p, onButton: !!document.activeElement?.matches('[data-go-to-date]'), open: !!document.querySelector('[data-day-picker]'),
  };
};

export default {
  name: 'go-to-date',
  about: 'the calendar over a chat: From and To as under Filter, dates with nothing, Media, by keyboard, in Messages and WhatsApp',
  needs: ['maren-plain'],
  async run({ target, backups, out }) {
    const dir = process.env.OE_E2E_THREAD ?? backups['maren-plain'].dir;
    const app = await launch(target);
    const press = async (...keys) => { for (const k of keys) { await app.page.keyboard.press(k); await sleep(60); } };
    const open = async () => { await app.page.click(BUTTON, { timeout: 5_000 }); await app.page.waitForSelector(PICKER, { timeout: 5_000 }); };
    /** Picks a start and an end in the calendar, with the mouse; no end: a click beside it. How many clicks it took, or null when it can't be done. */
    const pick = async (from, to) => {
      let clicks = 1;
      const click = async sel => { await app.page.click(sel, { timeout: 5_000 }); clicks++; };
      try {
        await open();
        for (const day of [from, to]) {
          if (!day) { await app.page.click('[data-chat-count]'); clicks++; continue; }
          if (!(await app.eval(d => !!document.querySelector(`[data-pick="${d}"]`), day))) {
            if (await app.eval(() => !!document.querySelector('[data-pick=months]'))) await click('[data-pick=months]');
            await click(`[data-pick="${day.slice(0, 7)}"]`);
          }
          await click(`[data-pick="${day}"]`);
        }
        return clicks;
      } catch { return null; }
    };
    /** Waits until this is said over the chat, and its messages are there. */
    const says = async text => {
      await app.waitFor(t => document.querySelector('[data-chat-count]')?.textContent.startsWith(t) && document.querySelector('[data-thread-scroll] [data-row]') || null, text, 15_000);
      await sleep(400);
      return app.eval(now);
    };
    try {
      const r = await app.openBackup(dir, null);
      if (!check('backup opens', r.opened, r)) return;
      const udid = dir.split(/[\\/]/).pop();
      const call = async (method, params) => (await app.api('call', method, { udid, ...params })).value.data;

      for (const [area, list, page, ready, noun] of [['Messages', 'list_conversations', 'get_messages', /\d+ conversations/, 'conversation'], ['WhatsApp', 'list_whatsapp_chats', 'get_whatsapp_messages', /\d+ chats?/, 'chat']]) {
        const say = name => `${area}: ${name}`;
        const chats = [...((await call(list)).conversations ?? [])].sort((a, z) => z.message_count - a.message_count);
        if (!check(say('there are chats'), chats.length > 1)) continue;
        /** A chat's messages that are on screen, and the first of each day, oldest first. */
        const read = async c => {
          const all = (await call(page, { chat_id: c.chat_id, offset: 0, limit: 200_000 })).messages.filter(m => !m.is_reaction && m.date).map(m => ({ id: String(m.message_id), day: dayOf(m.date) }));
          const first = new Map();
          for (const m of all) if (!first.has(m.day)) first.set(m.day, m.id);
          return { all, first, days: [...first.keys()].sort() };
        };
        const within = (chat, from, to) => chat.all.filter(m => m.day >= from && m.day <= to);
        await app.open(area, ready);
        const long = await read(chats[0]);
        await app.click(chats[0].display_name);
        await app.waitFor(id => document.querySelector(`[data-thread-scroll] [data-row="${id}"]`) ? true : null, long.all.at(-1).id, 15_000);

        // ── A stretch far back: a fifth of the way into the longest chat, over about a fifth of its days ──
        const [from, to] = [long.all[Math.floor(long.all.length / 5)].day, long.days[Math.floor(long.days.length * 0.4)]];
        const those = within(long, from, to);
        const t0 = performance.now();
        const clicks = await pick(from, to);
        const went = await says(messages(those.length));
        if (area === 'Messages') timing('dates picked over a long chat', performance.now() - t0 - 400);
        check(say('a start and an end: the chat shows its messages from them, from the first one'), went.first === those[0].id && went.y >= 0 && went.y < 90 && went.over.startsWith(`${messages(those.length)} from `), { from, to, want: those.length, went });
        check(say('without loading what comes after them'), clicks !== null && went.loaded <= 200, { clicks, loaded: went.loaded });
        check(say("they're the dates under Filter, and Save takes them"), went.filter === 'Filter (1)' && went.save.at(-1) === `Save ${messages(those.length)}` && (went.save.length === 1 || new RegExp(`^Save \\d+ ${noun}s$`).test(went.save[0])), went);
        check(say('the chat has the keyboard, and a screen reader hears what it shows'), went.inChat && (await app.eval(t => [...document.querySelectorAll('.sr-only[role=status]')].some(e => e.textContent.includes(t)), went.over.split(' · ')[0])), went);
        await app.page.screenshot({ path: `${out}/go-to-date-${area}.png` }).catch(() => {});
        // The chat's own first and last day are still the ones offered
        await open();
        const offered = await app.eval(() => {
          document.querySelector('[data-pick=months]')?.click();
          return new Promise(r => setTimeout(() => r([...document.querySelectorAll('[data-months] button[data-pick]:not(:disabled)')].map(b => b.dataset.pick).filter(p => /^\d{4}-\d\d$/.test(p)).sort()), 80));
        });
        check(say('the calendar still offers every month of the chat'), offered[0] === long.days[0].slice(0, 7) && offered.at(-1) === long.days.at(-1).slice(0, 7), { offered: [offered[0], offered.at(-1)], days: [long.days[0], long.days.at(-1)] });
        await press('Escape');

        // ── Any date: all of it, at its newest ──
        await open();
        await app.page.click('[data-pick=none]');
        const back = await says(messages(chats[0].message_count));
        check(say('"Any date" in the calendar goes back to the whole chat, at its newest message'), back.last === long.all.at(-1).id && back.filter === 'Filter', back);

        // ── One day: a start, and then a click beside the calendar ──
        await pick(from);
        const day = within(long, from, from), one = await says(`${messages(day.length)} on `);
        check(say('a start alone is that one day'), one.first === day[0].id && one.loaded === (await call(page, { chat_id: chats[0].chat_id, offset: 0, limit: 0, date_from: new Date(`${from}T00:00`).toISOString(), date_to: new Date(new Date(`${daysAfter(from, 1)}T00:00`).getTime() - 1).toISOString() })).total, { from, want: day.length, one });
        await open();
        await app.page.click('[data-pick=none]');
        await says(messages(chats[0].message_count));
        await app.page.focus('[data-thread-scroll]');

        // Home and End: the chat's own first and last message, not the ends of what has been loaded
        for (const [key, which, { id }] of [['Home', 'first', long.all[0]], ['End', 'last', long.all.at(-1)], ['Home', 'first', long.all[0]]]) {
          await press(key);
          const there = await app.waitFor(id => {
            const p = document.querySelector('[data-thread-scroll]'), e = p.querySelector(`[data-row="${id}"]`)?.getBoundingClientRect(), b = p.getBoundingClientRect();
            return e && e.top >= b.top - 2 && e.bottom <= b.bottom + 2 || null;
          }, id, 10_000);
          const at = await app.eval(now);
          check(say(`${key}, once, goes to the chat's ${which} message, and nothing between is loaded`), !!there && at.loaded <= 200 && at.inChat, at);
        }

        // ── A day with nothing: the chat at the nearest message, and that said over it ──
        let gap = null;
        for (const c of chats.filter(c => c.message_count >= 5).slice(0, 12)) {
          const { first, days } = await read(c);
          const i = days.findIndex((d, i) => i > 0 && daysAfter(days[i - 1], 1) < d);
          if (i > 0) { gap = { c, day: daysAfter(days[i], -1), next: days[i], id: first.get(days[i]) }; break; }
        }
        if (check(say('there is a chat with a day with nothing'), !!gap)) {
          await app.click(gap.c.display_name); await sleep(600);
          await pick(gap.day, gap.day);
          await app.waitFor(() => document.querySelector('[data-day-note]') ? true : null, null, 10_000);
          const at = await says(messages(gap.c.message_count));
          const words = await app.eval(([a, b]) => [a, b].map(d => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })), [gap.day, gap.next]);
          check(say('a day with nothing opens the whole chat at the nearest messages, and says so there'), at.noteOn === gap.id && at.onScreen.includes(gap.id)
            && at.note === `Nothing on ${words[0]}. Showing ${words[1]}.` && at.filter === 'Filter', { gap, words, at });
          check(say('and to a screen reader'), await app.eval(t => [...document.querySelectorAll('.sr-only[role=status]')].some(e => e.textContent.includes(t)), at.note), at.note);
          await app.page.screenshot({ path: `${out}/go-to-date-${area}-nothing.png` }).catch(() => {});
          await app.click(chats.find(c => c.chat_id !== gap.c.chat_id).display_name); await sleep(500);
          check(say('another chat starts without those words'), !(await app.eval(() => document.querySelector('[data-day-note]'))));
        }

        // ── Over Media: the files from the dates ──
        await app.click(chats[0].display_name);
        await app.click('Media', { within: '[aria-label=Show]' });
        await sleep(500);
        await pick(from, to);
        const media = (await call('list_chat_media', { source: area.toLowerCase(), chat_id: chats[0].chat_id })).items.filter(i => i.message_type !== 'sticker' && !i.attachment.is_sticker && dayOf(i.date) >= from && dayOf(i.date) <= to);
        await app.waitFor(n => document.querySelector('[data-chat-count]')?.textContent.startsWith(n) || null, messages(those.length), 15_000);
        await sleep(600);
        const files = await app.eval(() => ({ shown: [...document.querySelectorAll('[aria-label^="What to show from"] button')].reduce((n, b) => n + Number(b.textContent.match(/[\d,]+$/)[0].replace(/,/g, '')), 0),
          none: /No photos, videos or files from /.test(document.body.innerText), onButton: document.activeElement.matches('[data-go-to-date]') }));
        check(say('over Media it picks dates too, and the files are those from them'), media.length ? files.shown === media.length : files.none, { want: media.length, files });
        check(say('and the keyboard is back on the button'), files.onButton, files);
        await open();
        await app.page.click('[data-pick=none]');
        await app.click('Messages', { within: '[aria-label=Show]' });
        if (area !== 'Messages') continue;

        // ── The keyboard alone ──
        await app.click(chats[0].display_name); await sleep(600);
        await app.eval(b => document.querySelector(b).focus(), BUTTON);
        const focus = () => app.eval(b => ({ pick: document.activeElement.dataset.pick ?? null, side: document.querySelector('[data-day-picker]')?.dataset.dayPicker, inside: !!document.activeElement.closest('[data-day-picker]'), button: document.activeElement.matches(b), open: !!document.querySelector('[data-day-picker]') }), BUTTON);
        await press('Enter'); await app.page.waitForSelector(PICKER); await sleep(100);
        const start = await focus();
        check(say("Enter on the button puts the keyboard in the calendar, on the chat's last month"), start.inside && start.pick === long.days.at(-1).slice(0, 7), start);
        const round = [];
        for (const k of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) { await press(k); round.push((await focus()).inside); }
        check(say('Tab stays in the calendar, both ways round'), round.every(Boolean), round);
        await press('Escape');
        const closed = await focus();
        check(say('Escape closes it, changes nothing and gives the keyboard back to the button'), !closed.open && closed.button && (await app.eval(now)).filter === 'Filter', closed);
        await press('Enter'); await app.page.waitForSelector(PICKER); await sleep(100);
        await press('Enter'); // that month
        await press('PageUp', 'PageUp', 'PageUp', 'PageUp');
        const chosen = (await focus()).pick;
        await press('Enter');
        const then = await focus();
        await press('ArrowDown', 'ArrowDown');
        const end = (await focus()).pick;
        await press('Enter');
        const keyed = within(long, chosen, end), byKeys = await says(messages(keyed.length));
        check(say('a start and an end chosen with the arrows and Enter, and the arrows then scroll the chat'), then.side === 'to' && then.pick === chosen && end === daysAfter(chosen, 14)
          && byKeys.first === keyed[0]?.id && byKeys.inChat, { chosen, then, end, want: keyed.length, byKeys });
        await open();
        await app.page.click('[data-pick=none]');
      }
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
