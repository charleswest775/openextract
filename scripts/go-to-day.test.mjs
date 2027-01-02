// Tests for the calendar over an open chat: which days it offers and which message the chat opens at when
// there's nothing from the dates picked (src/lib/goToDay.ts), on made-up chats paged as the engine pages
// them, and what the button and its calendar say and pick (GoToDate.tsx, DayPicker.tsx). What the chat
// then shows: chat-list.test.mjs.
// Run with: node --test scripts/go-to-day.test.mjs (also re-runs itself in other time zones)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';
import { enUS, rerunInTimeZones, ZONES } from './test-helpers/time-zones.mjs';

const { chatDays, nearestTo } = loadTs('src/lib/goToDay.ts');
const { inDates } = loadTs('src/lib/chatDates.ts');

/** A chat as the engine pages it: offsets count back from the newest of those from the dates, oldest first. Times are this computer's. */
function chat(sent) {
  const all = sent.map((s, i) => {
    const [at, is_reaction = false] = [s].flat();
    return { message_id: i + 1, date: at && new Date(at).toISOString().replace('Z', '+00:00'), is_reaction };
  });
  const asked = [];
  const read = async (offset, limit, dates) => {
    asked.push(limit);
    const from = all.filter(m => inDates(m.date, dates));
    const end = Math.max(0, from.length - offset);
    return { total: from.length, messages: from.slice(Math.max(0, end - limit), end) };
  };
  return { read, asked };
}
/** The message a chat opens at when there's nothing from these dates. */
const near = (read, from, to = from) => nearestTo({ from, to }, read);
const dayOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

test('dates with nothing open the chat at the nearest day that has something, on this computer\'s clock, by its first message', async () => {
  const { read } = chat(['2024-03-01T09:00', '2024-03-05T00:00', '2024-03-05T10:00', '2024-04-02T09:00', '2024-04-02T10:00', '2024-04-02T11:00']);
  assert.deepEqual(await near(read, '2024-03-02'), { messageId: 1, day: '2024-03-01' }, 'the day before');
  assert.deepEqual(await near(read, '2024-03-03'), { messageId: 2, day: '2024-03-05' }, 'as far either way: the next');
  assert.deepEqual(await near(read, '2024-03-04'), { messageId: 2, day: '2024-03-05' });
  assert.deepEqual(await near(read, '2024-03-06', '2024-03-31'), { messageId: 2, day: '2024-03-05' }, 'a stretch, from its start');
  assert.deepEqual(await near(read, '2024-03-08', '2024-03-31'), { messageId: 4, day: '2024-04-02' }, 'or to its end');
  assert.deepEqual(await near(read, '2023-01-01'), { messageId: 1, day: '2024-03-01' }, 'before the chat began: its start');
  assert.deepEqual(await near(read, '2024-05-01'), { messageId: 4, day: '2024-04-02' }, 'the first message of that day, not the last');
});

test('a reaction is not something on a day: it isn\'t a message on screen', async () => {
  // 120 of them: more than are looked at in one go
  const { read } = chat(['2024-03-01T09:00', ...Array.from({ length: 120 }, (_, i) => [new Date(2024, 2, 3, 8, i), true]), '2024-03-05T09:00', ['2024-03-09T09:00', true]]);
  assert.deepEqual(await near(read, '2024-03-03'), { messageId: 122, day: '2024-03-05' });
  assert.deepEqual(await near(read, '2024-03-09'), { messageId: 122, day: '2024-03-05' });
  assert.deepEqual(await chatDays(read), { years: [2024], first: '2024-03-01', last: '2024-03-05', complete: true });
});

test('the days offered run from the first message to the last, every year between', async () => {
  const { read } = chat(['2021-12-31T23:30', '2024-06-01T09:00']);
  assert.deepEqual(await chatDays(read), { years: [2021, 2022, 2023, 2024], first: '2021-12-31', last: '2024-06-01', complete: true });
  assert.equal(await chatDays(chat([]).read), null);
  assert.equal(await chatDays(chat([null, null]).read), null, 'with no dates there are no days');
  assert.equal(await near(chat([null]).read, '2024-01-01'), null);
  const undated = chat([null, null, '2024-06-01T09:00']);
  assert.equal((await chatDays(undated.read)).first, '2024-06-01');
});

test('WhatsApp\'s messages are in the order they arrived: a late one still counts by its own date', async () => {
  const late = chat(['2024-03-04T09:00', '2024-03-02T22:00', '2024-03-05T09:00', '2024-03-03T10:00']).read;
  const days = await chatDays(late);
  assert.deepEqual([days.first, days.last], ['2024-03-02', '2024-03-05']);
  assert.deepEqual(await near(late, '2024-03-09'), { messageId: 3, day: '2024-03-05' });
});

test('however long the chat, a few messages are read and not all between', async () => {
  // Every other day has some
  const long = chat(Array.from({ length: 35_000 }, (_, i) => new Date(2016, 0, 1 + 2 * Math.floor(i / 20), 12, i % 20)));
  for (const d of [1, 701, 2001, 3497]) {
    assert.equal((await near(long.read, dayOf(new Date(2016, 0, 1 + d)))).day, dayOf(new Date(2016, 0, 2 + d)));
  }
  await chatDays(long.read);
  assert.ok(Math.max(...long.asked) <= 50 && long.asked.length <= 16, `${long.asked}`);
});

const DAYS = { years: [2022, 2023, 2024], first: '2022-05-04', last: '2024-03-20', complete: true };

test('the button says what it does, and its calendar is the one From and To have, with both in one', { skip: enUS ? false : 'English strings, checked in en-US' }, () => {
  const GoToDate = loadTs('src/components/explore/GoToDate.tsx').default;
  const button = range => renderToStaticMarkup(createElement(GoToDate, { disabled: false, days: async () => null, from: '', to: '', onPick() {}, ...range }));
  assert.match(button(), /<button[^>]* title="Pick dates" aria-label="Pick dates" aria-haspopup="dialog" aria-expanded="false"/);
  assert.doesNotMatch(button(), /text-accent/);
  assert.match(button({ from: '2024-03-05', to: '2024-03-05' }), /border-accent text-accent/, 'with dates on, as the Filter button is');

  globalThis.navigator ??= { language: 'en-US' }; // Node 20 has none
  const DayPicker = loadTs('src/components/shared/DayPicker.tsx').default;
  const show = props => renderToStaticMarkup(createElement(DayPicker, { days: DAYS, onChange() {}, onClose() {}, onSide() {}, boxes: { current: null }, from: '', to: '', side: 'from', ...props }));
  const start = show({ alone: true });
  assert.match(start, /role="dialog" aria-modal="true" aria-label="Pick dates"/);
  assert.match(start, /From<\/span>: pick a month[\s\S]*All of 2024/);
  assert.match(start, /disabled=""[^>]*invisible[^>]*>Any date</, 'nothing to clear yet');
  const again = show({ alone: true, from: '2024-03-05', to: '2024-03-07' });
  assert.match(again, /March 2024[\s\S]*aria-label="Tuesday, March 5, 2024" aria-pressed="true" tabindex="0"[\s\S]*All of March 2024/);
  assert.match(again, /data-pick="2024-03-20"(?![^>]* disabled="")[\s\S]*data-pick="2024-03-21"[^>]* disabled=""/, 'nothing after the last message');
  assert.doesNotMatch(again.match(/<button[^>]*>Any date</)[0], /disabled|invisible/);
  assert.match(show({ alone: true, from: '2024-03-05', side: 'to' }), /To<\/span>: pick a day[\s\S]*>No end date</);
  const boxes = show({ from: '2024-03-05' });
  assert.match(boxes, /role="group" aria-label="From: pick a date"/);
  assert.match(boxes, /No start date[\s\S]*All of March 2024/);
  assert.doesNotMatch(boxes, /Any date|aria-modal/);
});

/** The button pressed, with the calendar open: what its calendar is given, and what has been picked. */
async function opened(range = { from: '', to: '' }) {
  const { R, mount } = hooksRuntime();
  const closing = {};
  const { default: GoToDate } = loadTs('src/components/explore/GoToDate.tsx', {
    stubs: { react: R, '../../hooks/useCloseCalendar': { useCloseCalendar: (_root, _open, close) => { closing.now = close; } } },
  });
  const picks = [];
  const render = mount(GoToDate, { disabled: false, days: async () => DAYS, onPick: (r, inside) => picks.push([r.from, r.to, inside]), ...range });
  await find(render(), e => e.type === 'button').props.onClick();
  await settle();
  const calendar = () => find(render(), e => e.type?.name === 'DayPicker')?.props;
  /** A day clicked in it, as DayPicker tells of one. */
  const click = day => { const c = calendar(); c.onChange(c.side === 'from' ? { from: day, to: '' } : { from: c.from, to: day }); if (c.side === 'from') c.onSide('to'); else c.onClose(); };
  return { picks, calendar, click, close: inside => { render(); closing.now(inside); } };
}

test('a start and an end are picked together, once the calendar closes', async () => {
  const two = await opened();
  two.click('2024-03-05');
  assert.deepEqual([two.picks, two.calendar().side, two.calendar().from], [[], 'to', '2024-03-05'], 'nothing changes behind it yet');
  two.click('2024-03-07');
  assert.deepEqual([two.picks, two.calendar()], [[['2024-03-05', '2024-03-07', true]], undefined]);

  // A start alone is that day, however the calendar is closed
  for (const inside of [true, false]) {
    const one = await opened({ from: '2023-01-01', to: '2023-12-31' });
    one.click('2024-03-05');
    one.close(inside);
    assert.deepEqual(one.picks, [['2024-03-05', '2024-03-05', inside]]);
  }
  const none = await opened({ from: '2023-01-01', to: '2023-12-31' });
  assert.equal(none.calendar().from, '2023-01-01', 'it opens at the dates shown');
  none.close(true);
  assert.deepEqual(none.picks, [], 'closed without a pick: as it was');
});

rerunInTimeZones(import.meta.url, [
  ...ZONES,
  { tz: 'America/Santiago', locale: 'en_US.UTF-8' }, // the clocks change at midnight, both ways
]);
