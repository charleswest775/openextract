// Reading a backup's chats into the index (src/lib/readChats.ts): newest first, but those of whoever is open on
// People before the rest, each handed over only once it's whole; past the allowance only what's asked for; and
// what happens when one can't be read, or the engine can't answer.
// Run with: node --test scripts/read-chats.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { readChats, CHAT_PAGE } = loadTs('src/lib/readChats.ts');
const settle = () => new Promise(r => setImmediate(r));

/** Chats of these sizes, read by an engine that answers one page per answer(). `put` and `over` are kept. */
function reading(sizes, options = {}) {
  const log = [], puts = [], overs = [], queue = [];
  const chats = Object.entries(sizes).map(([id, size]) => ({ chat_id: Number(id), size }));
  let live = true;
  const { readFirst, done } = readChats({
    chats, most: Infinity,
    page: (chat, offset) => new Promise((resolve, reject) => {
      log.push(`${chat.chat_id}@${offset}`);
      queue.push(() => {
        const failure = options.fails?.(chat, offset);
        if (failure) return reject(failure);
        const n = Math.min(CHAT_PAGE, chat.size - offset);
        resolve({ entries: Array.from({ length: n }, (_, i) => `${chat.chat_id}:${offset + i}`), rows: n, last: offset + CHAT_PAGE >= chat.size });
      });
    }),
    put: (entries, waiting) => puts.push({ has: [...new Set(entries.map(e => Number(e.split(':')[0])))], entries: entries.length, waiting: waiting.map(c => c.chat_id) }),
    over: outcome => overs.push(outcome),
    live: () => live,
    ...options.reader,
  });
  return {
    log, puts, overs, readFirst, done,
    async answer(times = 1) { for (let n = 0; n < times && queue.length; n++) { queue.shift()(); await settle(); await settle(); } },
    close() { live = false; },
  };
}

test("someone's chats go before the rest from the next page on, and are handed over as soon as they're whole", async () => {
  const r = reading({ 1: 1200, 2: 300, 3: 800, 4: 100 });
  assert.deepEqual(r.log, ['1@0']);
  r.readFirst([3]);
  await r.answer(3);
  // Chat 1 waits partway; chat 3 is in, whole, and nothing of chat 1
  assert.deepEqual(r.log, ['1@0', '3@0', '3@500', '1@500']);
  assert.deepEqual(r.puts, [{ has: [3], entries: 800, waiting: [1, 2, 4] }]);
  // Someone else opened meanwhile takes their place
  r.readFirst([4]);
  await r.answer(2);
  assert.equal(r.log.at(-1), '1@1000');
  assert.deepEqual(r.puts.at(-1), { has: [3, 4], entries: 900, waiting: [1, 2] });
  await r.answer(5);
  await r.done;
  assert.deepEqual(r.puts.at(-1), { has: [3, 4, 1, 2], entries: 2400, waiting: [] });
  assert.deepEqual(r.overs, [{ loaded: 2400, capped: false, stopped: undefined }]);
});

test('past the allowance a begun chat is finished, the others are left, and one is read when it is asked for', async () => {
  const r = reading({ 1: 900, 2: 700, 3: 400 }, { reader: { most: 1000 } });
  await r.answer(10);
  assert.deepEqual(r.log, ['1@0', '1@500', '2@0', '2@500']);
  assert.deepEqual(r.puts.at(-1), { has: [1, 2], entries: 1600, waiting: [3] });
  assert.deepEqual(r.overs, [{ loaded: 1600, capped: true, stopped: undefined }]);
  await r.done;
  // Opening the person it's with
  r.readFirst([2]);
  assert.equal(r.log.length, 4, 'nothing to read for someone whose chat is there');
  r.readFirst([3]);
  await r.answer(1);
  assert.equal(r.log.at(-1), '3@0');
  assert.deepEqual(r.puts.at(-1), { has: [1, 2, 3], entries: 2000, waiting: [] });
  assert.deepEqual(r.overs.at(-1), { loaded: 2000, capped: false, stopped: undefined });
});

test('with `cut`, a chat can end at the allowance, but never one that was asked for', async () => {
  const r = reading({ 1: 2000, 2: 1500 }, { reader: { most: 1000, cut: true } });
  await r.answer(10);
  assert.deepEqual(r.puts.at(-1), { has: [1], entries: 1000, waiting: [2] });
  assert.equal(r.overs.at(-1).capped, true);
  r.readFirst([2]);
  await r.answer(10);
  assert.deepEqual(r.puts.at(-1), { has: [1, 2], entries: 2500, waiting: [] });
  assert.equal(r.overs.at(-1).capped, true, 'chat 1 still ends partway');
});

test("a chat that can't be read is skipped, with what was read of it", async () => {
  const r = reading({ 1: 900, 2: 100 }, { fails: (chat, offset) => chat.chat_id === 1 && offset === 500 && new Error('damaged') });
  await r.answer(5);
  assert.deepEqual(r.puts.at(-1), { has: [1, 2], entries: 600, waiting: [] });
  assert.equal(r.overs[0].stopped, undefined);
});

test("when the engine can't answer, the read ends there: the chats left are said, and not asked for again", async () => {
  const r = reading({ 1: 900, 2: 100, 3: 50 }, { fails: (chat, offset) => offset === 500 && new Error('Sidecar call timed out: get_messages') });
  await r.answer(5);
  assert.deepEqual(r.log, ['1@0', '1@500']);
  assert.deepEqual(r.puts.at(-1), { has: [1], entries: 500, waiting: [1, 2, 3] });
  assert.match(r.overs[0].stopped.message, /timed out/);
  r.readFirst([3]);
  await r.answer(5);
  assert.equal(r.log.length, 2);
});

test('closing the backup ends it, and nothing is handed over after', async () => {
  const r = reading({ 1: 900, 2: 100 });
  r.close();
  await r.answer(5);
  await r.done;
  assert.deepEqual([r.log, r.puts, r.overs], [['1@0'], [], []]);
  r.readFirst([2]);
  assert.equal(r.log.length, 1);
});
