// What was said just before and after a found message (src/lib/messagesAround.ts), for its preview among the results.
// Run with: node --test scripts/messages-around.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { messagesAround } = loadTs('src/lib/messagesAround.ts');

const text = (id, minute, chatId = 1) => ({ id: `message:${id}`, type: 'message', timestamp: `2026-04-07T17:${String(minute).padStart(2, '0')}:00+00:00`, message: { chatId } });
const wa = (id, minute, sort, chatId = 1) => ({ ...text(id, minute), id: `whatsapp:${id}`, type: 'whatsapp', message: undefined, whatsapp: { chatId, sort } });
const ids = ({ before, after }) => [before, after].map(l => l.map(e => Number(e.id.split(':')[1])));
/** As the index has them: newest first, and those of one moment as they were read. */
const index = entries => [...entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));

test('the five before and the five after, oldest first, from its own chat only', () => {
  const chat = Array.from({ length: 20 }, (_, i) => text(i, i));
  const entries = index([...chat, text(100, 9, 2), wa(10, 9, 1)]);
  assert.deepEqual(ids(messagesAround(entries, chat[9])), [[4, 5, 6, 7, 8], [10, 11, 12, 13, 14]]);
  assert.deepEqual(ids(messagesAround(entries, chat[1])), [[0], [2, 3, 4, 5, 6]]);
  assert.deepEqual(ids(messagesAround(entries, chat[19], 2)), [[17, 18], []]);
});

test('messages sent at the same moment stay in the order they were sent, and WhatsApp goes by arrival', () => {
  const same = [1, 2, 3, 4, 5].map(id => text(id, 7));
  assert.deepEqual(ids(messagesAround(index(same), same[2])), [[1, 2], [4, 5]]);
  const chat = [wa(1, 1, 10), wa(2, 9, 20), wa(3, 3, 30), wa(4, 4, null)];
  assert.deepEqual(ids(messagesAround(index(chat), chat[1])), [[4, 1], [3]]);
});

test("a chat that isn't read yet has nothing around it", () => {
  assert.deepEqual(messagesAround([], text(1, 1)), { before: [], after: [] });
});
