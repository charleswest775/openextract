// Tests for the chat screens' From and to dates (src/lib/chatDates.ts, OE-403): what the engine is
// asked for, on this computer's clock, and what the screen and the Save dialog say. The engine
// keeps messages from date_from to date_to, both included, and dates them in UTC.
// Run with: node --test scripts/chat-dates.test.mjs (also re-runs itself in other time zones)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { enUS, onlyIn, rerunInTimeZones, ZONES } from './test-helpers/time-zones.mjs';

const { chatDates, inDates, saveWords, ANY_DATE } = loadTs('src/lib/chatDates.ts');

const pad = n => String(n).padStart(2, '0');
const dayOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const engine = ms => new Date(ms).toISOString().replace('Z', '+00:00');
const HOUR = 3_600_000;

// Days the clocks change somewhere (some at midnight, so the day starts at 1:00 or has two
// midnights), and the ends of months and years
const TRICKY = [
  '2024-01-01', '2024-02-29', '2024-03-10', '2024-03-31', '2024-04-07', '2024-04-06', '2024-04-26', '2024-09-08',
  '2024-10-06', '2024-10-27', '2024-10-31', '2024-11-03', '2024-12-31', '2026-03-31',
];

test('one day keeps exactly the messages this computer shows on that day', () => {
  for (const day of TRICKY) {
    const { filter } = chatDates(day, day);
    // Every quarter hour from two days before to two days after, as the app dates them
    const noon = new Date(`${day}T12:00:00`).getTime();
    for (let ms = noon - 48 * HOUR; ms <= noon + 48 * HOUR; ms += HOUR / 4) {
      assert.equal(inDates(engine(ms), filter), dayOf(new Date(ms)) === day, `${day}: ${new Date(ms)}`);
    }
  }
});

test('the first and the last moment of the dates are in, the ones just outside are not', () => {
  for (const day of TRICKY) {
    const { filter, later } = chatDates(day, day);
    const [start, end] = [Date.parse(filter.date_from), Date.parse(filter.date_to)];
    assert.equal(dayOf(new Date(start)), day);
    assert.notEqual(dayOf(new Date(start - 1)), day, 'nothing of the day is before the start');
    assert.equal(dayOf(new Date(end)), day);
    assert.notEqual(dayOf(new Date(end + 1)), day, 'nor after the end');
    assert.match(filter.date_to, /\.999999\+00:00$/, 'to the last microsecond, since the engine reads that far');
    assert.equal(inDates(engine(start), filter), true);
    assert.equal(inDates(engine(start - 1), filter), false);
    assert.equal(inDates(engine(end), filter), true);
    assert.equal(inDates(engine(end + 1), filter), false);
    // What came after the dates starts right there, so a message is in one or the other
    assert.equal(Date.parse(later.date_from), end + 1);
  }
});

test('a span holds every day in it, and either end can be left open', () => {
  const span = chatDates('2026-01-01', '2026-03-31');
  assert.equal(span.filter.date_from, chatDates('2026-01-01', '2026-01-01').filter.date_from);
  assert.equal(span.filter.date_to, chatDates('2026-03-31', '2026-03-31').filter.date_to);
  const from = chatDates('2026-01-01', '');
  assert.deepEqual(from.filter, { date_from: span.filter.date_from });
  assert.equal(from.later, null, 'nothing comes after dates with no end');
  assert.deepEqual(chatDates('', '2026-03-31').filter, { date_to: span.filter.date_to });
  assert.deepEqual(chatDates('2026-03-31', '2026-01-01'), span, 'picked the wrong way round, the same dates');
});

test('no dates ask the engine for nothing, and keep every message', () => {
  assert.deepEqual(ANY_DATE, { filter: {}, later: null, words: '', key: '..' });
  assert.equal(inDates(null, {}), true);
  assert.equal(inDates('2025-03-01T08:00:00+00:00', {}), true);
  const { filter } = chatDates('2025-01-01', '');
  for (const undated of [null, undefined, '', 'not a date']) assert.equal(inDates(undated, filter), false, String(undated));
});

test('a year still being typed is no date yet, and a day that does not exist is none', () => {
  // Typing 2026 into a date field goes through these
  for (const day of ['0002-03-31', '0020-03-31', '0202-03-31']) {
    assert.deepEqual(chatDates('', day), ANY_DATE, day);
    assert.deepEqual(chatDates('2026-01-01', day), chatDates('2026-01-01', ''), day);
  }
  for (const day of ['2026-02-30', '2026-13-01', '2026-3-1', '12026-01-01', 'yesterday']) assert.deepEqual(chatDates(day, day), ANY_DATE, day);
});

test('the key changes only when the dates do', () => {
  assert.equal(chatDates('2026-01-01', '0202-03-31').key, chatDates('2026-01-01', '').key);
  assert.notEqual(chatDates('2026-01-01', '').key, chatDates('', '2026-01-01').key);
});

test('what the screen and the Save dialog say', { skip: enUS ? false : 'English strings, checked in en-US' }, () => {
  const span = chatDates('2026-01-01', '2026-03-31');
  assert.equal(span.words, 'from Jan 1, 2026 to Mar 31, 2026');
  assert.equal(chatDates('2026-01-01', '2026-01-01').words, 'on Jan 1, 2026');
  assert.equal(chatDates('2026-01-01', '').words, 'from Jan 1, 2026 on');
  assert.equal(chatDates('', '2026-03-31').words, 'up to Mar 31, 2026');
  assert.equal(saveWords(1204, span), '1,204 messages from Jan 1, 2026 to Mar 31, 2026, as shown.');
  assert.equal(saveWords(1, span), '1 message from Jan 1, 2026 to Mar 31, 2026, as shown.');
  assert.equal(saveWords(null, span), 'Only the messages from Jan 1, 2026 to Mar 31, 2026, as shown.', 'not counted yet');
  assert.equal(saveWords(1204, ANY_DATE), 'All 1,204 messages.');
  assert.equal(saveWords(1, ANY_DATE), '1 message.');
});

test('the exact times asked for, in LA across the change to summer time', { skip: onlyIn('America/Los_Angeles') }, () => {
  assert.deepEqual(chatDates('2026-01-01', '2026-03-31').filter,
    { date_from: '2026-01-01T08:00:00.000+00:00', date_to: '2026-04-01T06:59:59.999999+00:00' });
});

test('a day whose midnight is skipped starts at 1:00', { skip: onlyIn('America/Santiago') }, () => {
  assert.deepEqual(chatDates('2024-09-08', '2024-09-08').filter,
    { date_from: '2024-09-08T04:00:00.000+00:00', date_to: '2024-09-09T02:59:59.999999+00:00' });
});

test('a day with two midnights starts at the first', { skip: onlyIn('America/Havana') }, () => {
  assert.equal(chatDates('2024-11-03', '').filter.date_from, '2024-11-03T04:00:00.000+00:00');
});

rerunInTimeZones(import.meta.url, [
  ...ZONES,
  { tz: 'America/Santiago', locale: 'en_US.UTF-8' }, // the clocks change at midnight, both ways
  { tz: 'America/Havana', locale: 'en_US.UTF-8' },   // skips midnight in March, has two in November
]);
