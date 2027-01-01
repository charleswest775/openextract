// Tests for the date beside a chat's matches in the list (src/lib/matchDates.ts): the newest
// match's, never the chat's last message's, which people took for it.
// Run with: node --test scripts/match-dates.test.mjs (also re-runs itself in other time zones)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { enUS, rerunInTimeZones } from './test-helpers/time-zones.mjs';

const { datedMatches, newestMatchDates, matchWords } = loadTs('src/lib/matchDates.ts');

const entry = (type, id, timestamp) => ({ id: `${type}:${id}`, type, timestamp });

test('each chat has the date of the last match in reading order, from the index', () => {
  const entries = [
    entry('message', 9, '2026-12-20T12:00:00Z'), entry('whatsapp', 5, '2026-11-01T12:00:00Z'),
    entry('message', 5, '2024-03-04T12:00:00Z'), entry('message', 2, '2021-06-01T12:00:00Z'), entry('call', 5, '2020-01-01T12:00:00Z'),
  ];
  const hits = new Map([[1, [2, 5]], [2, [9]], [3, []]]);
  assert.deepEqual([...newestMatchDates(hits, entries, 'message')].sort(), [[1, '2024-03-04T12:00:00Z'], [2, '2026-12-20T12:00:00Z']]);
  // WhatsApp's ids are its own: message 5 there is another message
  assert.deepEqual([...newestMatchDates(new Map([[1, [5]]]), entries, 'whatsapp')], [[1, '2026-11-01T12:00:00Z']]);
  assert.deepEqual([...newestMatchDates(new Map(), entries, 'message')], []);
});

test('a match the index could not hold has the date the engine found it with', () => {
  const found = [{ message_id: 700, date: '2019-02-03T12:00:00Z' }, { message_id: 701, date: null }];
  const dates = newestMatchDates(new Map([[1, [700]], [2, [701]]]), [], 'whatsapp', found);
  assert.deepEqual([...dates], [[1, '2019-02-03T12:00:00Z']]);
});

test('every match has its date, for the dates in the Save window to narrow', () => {
  const entries = [entry('message', 9, '2026-12-20T12:00:00Z'), entry('whatsapp', 5, '2026-11-01T12:00:00Z'), entry('message', 5, '2024-03-04T12:00:00Z')];
  const found = [{ message_id: 2, date: '2021-06-01T12:00:00Z' }, { message_id: 3, date: null }];
  assert.deepEqual([...datedMatches(new Map([[1, [2, 3, 5]], [2, [9]]]), entries, 'message', found)], [
    [1, [{ id: 2, date: '2021-06-01T12:00:00Z' }, { id: 3, date: null }, { id: 5, date: '2024-03-04T12:00:00Z' }]],
    [2, [{ id: 9, date: '2026-12-20T12:00:00Z' }]],
  ]);
});

test('what the row says', { skip: enUS ? false : 'English strings, checked in en-US' }, () => {
  // The day on this computer's clock, late in the evening and just after midnight
  const engine = date => date.toISOString().replace('Z', '+00:00');
  assert.equal(matchWords(1, engine(new Date(2024, 2, 4, 23, 50))), '1 match, Mar 4, 2024');
  assert.equal(matchWords(12, engine(new Date(2024, 2, 4, 0, 10))), '12 matches, newest Mar 4, 2024');
  assert.equal(matchWords(1200, undefined), '1,200 matches', 'no date is better than a wrong one');
});

rerunInTimeZones(import.meta.url);
