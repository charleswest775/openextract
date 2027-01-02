// Tests for the calendar dates are picked in (src/lib/pickDay.ts): which years, months and days it
// offers, where the arrow keys go, and what a picked day makes of From and To.
// Run with: node --test scripts/pick-day.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const {
  addDays, dayFrom, dayIn, firstWeekday, monthBeside, monthFrom, monthGrid, monthIn, monthsOf, pickLimits, pickedDates, startingDay, weekdayLetters,
  wholeOf, yearsListed,
} = loadTs('src/lib/pickDay.ts');

const DAYS = { years: [2019, 2023, 2024], first: '2019-05-06', last: '2024-06-28', complete: true };
const LIMITS = pickLimits(DAYS);

test('only the years with something in them, from the first day to the last', () => {
  assert.deepEqual(LIMITS, { years: [2019, 2023, 2024], first: '2019-05-06', last: '2024-06-28' });
  assert.deepEqual(monthsOf(2019).filter(m => monthIn(m, LIMITS)), ['05', '06', '07', '08', '09', '10', '11', '12'].map(m => `2019-${m}`));
  assert.deepEqual(monthsOf(2024).filter(m => monthIn(m, LIMITS)).pop(), '2024-06');
  assert.ok(!monthIn('2021-03', LIMITS));
  assert.deepEqual(['2019-05-05', '2019-05-06', '2024-06-28', '2024-06-29'].map(d => dayIn(d, LIMITS)), [false, true, true, false]);
});

test('before the years are known, or when some could not be read, none is kept from anyone', () => {
  for (const days of [null, undefined, { years: [], first: null, last: null, complete: true }]) {
    const all = pickLimits(days, [], '2026-12-31');
    assert.deepEqual([all.years[0], all.years.at(-1), all.years.length, all.first, all.last], [2007, 2026, 20, '2007-01-01', '2026-12-31']);
  }
  const some = pickLimits({ years: [1998, 2024], first: '1998-02-03', last: '2024-06-28', complete: false }, [], '2026-12-31');
  assert.deepEqual([some.years.slice(0, 3), some.years.at(-1), some.first, some.last], [[1998, 2007, 2008], 2026, '1998-02-03', '2026-12-31']);
});

test('a day that is picked already is always there', () => {
  const limits = pickLimits(DAYS, ['2021-07-04', '']);
  assert.deepEqual(limits.years, [2019, 2021, 2023, 2024]);
  assert.equal(pickLimits(DAYS, ['2001-01-01']).first, '2001-01-01');
});

test('the month before and after go past the years with nothing', () => {
  assert.equal(monthBeside('2019-12', 1, LIMITS), '2023-01');
  assert.equal(monthBeside('2023-01', -1, LIMITS), '2019-12');
  assert.equal(monthBeside('2019-05', -1, LIMITS), null);
  assert.equal(monthBeside('2024-06', 1, LIMITS), null);
});

test('a month is six weeks, whichever day a week starts on, in every time zone', () => {
  for (const [month, count, sunday, monday] of [['2026-02', 28, 0, 6], ['2024-02', 29, 4, 3], ['2026-03', 31, 0, 6], ['2023-11', 30, 3, 2]]) {
    for (const [weekStart, before] of [[0, sunday], [1, monday]]) {
      const grid = monthGrid(month, weekStart);
      assert.equal(grid.length, 42);
      assert.equal(grid.indexOf(`${month}-01`), before, `${month} from ${weekStart}`);
      assert.deepEqual(grid.filter(Boolean), Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`));
    }
  }
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});

test('a month starts on the day picked in it, or its first that can be', () => {
  assert.equal(startingDay('2019-05', LIMITS), '2019-05-06');
  assert.equal(startingDay('2023-08', LIMITS), '2023-08-01');
  assert.equal(startingDay('2023-08', LIMITS, '2023-08-19'), '2023-08-19');
  assert.equal(startingDay('2023-08', LIMITS, '2023-09-19'), '2023-08-01');
});

test('the arrow keys move by a day and a week, Page Up and Down by a month, and stop at the ends', () => {
  const to = (day, key) => dayFrom(day, key, LIMITS);
  assert.equal(to('2023-08-31', 'ArrowRight'), '2023-09-01');
  assert.equal(to('2023-08-03', 'ArrowUp'), '2023-07-27');
  assert.equal(to('2019-12-31', 'ArrowRight'), '2023-01-01');
  assert.equal(to('2023-01-02', 'ArrowUp'), '2019-12-31');
  assert.equal(to('2019-05-06', 'ArrowLeft'), '2019-05-06');
  assert.equal(to('2024-06-25', 'ArrowDown'), '2024-06-25');
  assert.equal(to('2023-03-31', 'PageUp'), '2023-02-28');
  assert.equal(to('2019-06-02', 'PageUp'), '2019-05-06');
  assert.equal(to('2023-03-31', 'x'), '2023-03-31');
});

test('in the list of months, Left and Right go by date, whichever year stands first, and Up and Down by the rows', () => {
  const to = (month, key) => monthFrom(month, key, LIMITS);
  assert.deepEqual(yearsListed(LIMITS), [2024, 2023, 2019], 'newest first');
  assert.equal(to('2024-03', 'ArrowLeft'), '2024-02');
  assert.equal(to('2024-01', 'ArrowLeft'), '2023-12', 'Left stopped at January, with every year before it below');
  assert.equal(to('2023-12', 'ArrowRight'), '2024-01');
  assert.equal(to('2023-01', 'ArrowLeft'), '2019-12', 'past the years with nothing');
  assert.deepEqual([to('2024-06', 'ArrowRight'), to('2019-05', 'ArrowLeft')], ['2024-06', '2019-05'], 'the first and the last');
  assert.deepEqual([to('2023-02', 'ArrowDown'), to('2023-08', 'ArrowDown'), to('2023-08', 'ArrowUp')], ['2023-08', '2019-05', '2023-02'], 'the nearest that can be picked');
  assert.deepEqual([to('2024-02', 'ArrowUp'), to('2019-11', 'ArrowDown')], ['2024-02', '2019-11']);
  assert.equal(to('2024-02', 'x'), '2024-02');
  // Every month can be got to with Left alone
  const been = [];
  for (let m = '2024-06', was = ''; m !== was; was = m, m = to(m, 'ArrowLeft')) been.push(m);
  assert.deepEqual(been, [2019, 2023, 2024].flatMap(monthsOf).filter(m => monthIn(m, LIMITS)).reverse());
});

test('the list of months is one stop for Tab', t => {
  const { navigator: had } = globalThis;
  if (!had) { globalThis.navigator = { language: 'en-US' }; t.after(() => { delete globalThis.navigator; }); } // Node 20 has none
  const DayPicker = loadTs('src/components/shared/DayPicker.tsx', { stubs: { react: { ...React, useLayoutEffect: () => {} } } }).default;
  const html = renderToStaticMarkup(createElement(DayPicker, { from: '', to: '', side: 'from', onChange() {}, onClose() {}, boxes: { current: null }, days: DAYS }));
  const months = [...html.matchAll(/<button[^>]*data-pick="(\d{4}-\d{2})"[^>]*>/g)];
  assert.equal(months.length, 36);
  assert.deepEqual(months.filter(([tag]) => !/tabindex="-1"/i.test(tag)).map(m => m[1]), ['2024-06'], 'each was one: fifty presses to 2016');
});

test('To, clicked while the calendar for it has just come up by itself, leaves it there', () => {
  const { R, mount } = hooksRuntime();
  const { default: DateRange } = loadTs('src/components/shared/DateRange.tsx', { stubs: { react: R, '../../hooks/useBackupDays': { useBackupDays: () => DAYS }, '../../hooks/useCloseCalendar': { useCloseCalendar() {} } } });
  let dates = { from: '', to: '' };
  const boxes = find(DateRange({ ...dates, onChange() {} }), el => el.props?.boxClass);
  const props = { ...boxes.props, onChange: next => Object.assign(props, next) };
  const render = mount(boxes.type, props);
  const click = side => find(render(), el => el.props?.['data-date'] === side).props.onClick();
  const calendar = () => find(render(), el => el.props?.onSide)?.props;
  click('from');
  assert.equal(calendar().side, 'from');
  calendar().onSide('to'); // a day was picked
  const was = find(render(), el => el.props?.onSide).key;
  click('to');
  assert.equal(calendar()?.side, 'to', 'it closed, and took a second click to get back');
  assert.equal(find(render(), el => el.props?.onSide).key, was, 'and it is as it was, not started afresh');
  click('to');
  assert.equal(calendar(), undefined, 'the next click closes it, as on any box');
  click('to');
  click('from');
  assert.equal(calendar().side, 'from', 'the other box still opens its own');
  click('from');
  assert.equal(calendar(), undefined);
});

test('the end can never come before the start', () => {
  const both = { from: '2023-03-01', to: '2023-03-31' };
  assert.deepEqual(pickedDates('from', '2023-03-10', both), { from: '2023-03-10', to: '2023-03-31' });
  assert.deepEqual(pickedDates('from', '2023-04-10', both), { from: '2023-04-10', to: '' }); // and the end is asked for again
  assert.deepEqual(pickedDates('to', '2023-03-01', both), { from: '2023-03-01', to: '2023-03-01' });
  assert.deepEqual(pickedDates('to', '2023-02-01', { from: '', to: '' }), { from: '', to: '2023-02-01' });
});

test('a whole month or year, in one click', () => {
  assert.deepEqual(wholeOf('2024'), { from: '2024-01-01', to: '2024-12-31' });
  assert.deepEqual(wholeOf('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(wholeOf('2025-08'), { from: '2025-08-01', to: '2025-08-31' });
});

test('weeks start as they do where the computer is', () => {
  assert.equal(firstWeekday('en-US'), 0);
  assert.equal(firstWeekday('de-DE'), 1);
  assert.equal(firstWeekday('not a language'), 0);
  assert.deepEqual(weekdayLetters(1).map(d => d.long)[0], weekdayLetters(0).map(d => d.long)[1]);
  assert.equal(new Set(weekdayLetters().map(d => d.long)).size, 7);
});

test('no screen takes a typed date', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const files = readdirSync('src', { recursive: true }).map(String).filter(f => f.endsWith('.tsx'));
  assert.deepEqual(files.filter(f => /type="date"/.test(readFileSync(`src/${f}`, 'utf-8'))), []);
});
