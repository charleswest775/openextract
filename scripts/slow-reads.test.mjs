// Tests for electron/slowReads.ts: the conversations whose reading ran out of time, which the
// background read (useBackupIndex) leaves out from then on (in-app report OE-354).
// Run with: node --test scripts/slow-reads.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModule } from './test-helpers/electron-env.mjs';

const { SlowReads, ranOutOfTime } = loadElectronModule('slowReads').module;

function memoryStore(data = {}) {
  return {
    data,
    get: (key, fallback) => (key in data ? data[key] : fallback),
    set: (key, value) => { data[key] = JSON.parse(JSON.stringify(value)); },
  };
}

const TIMED_OUT = new Error('Sidecar call timed out: get_messages');

test('a conversation read that ran out of time is remembered, by backup and kind', () => {
  const slow = new SlowReads(memoryStore(), '0.27.4');
  assert.equal(slow.note('get_messages', { udid: 'A', chat_id: 12, offset: 500, limit: 500 }, TIMED_OUT), true);
  assert.equal(slow.note('get_whatsapp_messages', { udid: 'A', chat_id: 3 }, new Error('Sidecar call timed out: get_whatsapp_messages')), true);
  assert.equal(slow.note('get_messages', { udid: 'B', chat_id: 12 }, TIMED_OUT), true);
  assert.deepEqual(slow.forBackup('A'), { message: [12], whatsapp: [3] });
  assert.deepEqual(slow.forBackup('B'), { message: [12], whatsapp: [] });
  assert.deepEqual(slow.forBackup('C'), { message: [], whatsapp: [] });
  // Twice is once.
  slow.note('get_messages', { udid: 'A', chat_id: 12, offset: 0 }, TIMED_OUT);
  assert.deepEqual(slow.forBackup('A').message, [12]);
});

test('other failures, other calls and calls without a conversation are not remembered', () => {
  const slow = new SlowReads(memoryStore(), '0.27.4');
  const notes = [
    ['get_messages', { udid: 'A', chat_id: 1 }, new Error('OpenExtract is still busy with something that took too long')],
    ['get_messages', { udid: 'A', chat_id: 2 }, new Error('disk I/O error')],
    ['get_messages', { udid: 'A', chat_id: 3 }, new Error('Sidecar exited with code null')],
    ['list_photos', { udid: 'A' }, new Error('Sidecar call timed out: list_photos')],
    ['export_conversation', { udid: 'A', chat_id: 4 }, new Error('Sidecar call timed out: export_conversation')],
    ['get_messages', { chat_id: 5 }, TIMED_OUT],
    ['get_messages', { udid: 'A', chat_id: '6' }, TIMED_OUT],
    ['get_messages', null, TIMED_OUT],
  ];
  for (const [method, params, error] of notes) assert.equal(slow.note(method, params, error), false, `${method} ${JSON.stringify(params)}`);
  assert.deepEqual(slow.forBackup('A'), { message: [], whatsapp: [] });
});

test('a newer version tries them again', () => {
  const store = memoryStore();
  new SlowReads(store, '0.27.4').note('get_messages', { udid: 'A', chat_id: 12 }, TIMED_OUT);
  assert.deepEqual(new SlowReads(store, '0.27.4').forBackup('A').message, [12]);
  const next = new SlowReads(store, '0.28.0');
  assert.deepEqual(next.forBackup('A').message, []);
  // And remembers only its own from then on.
  next.note('get_messages', { udid: 'A', chat_id: 30 }, TIMED_OUT);
  assert.deepEqual(store.data.slowReads, { version: '0.28.0', reads: [{ udid: 'A', kind: 'message', chat: 30 }] });
});

test('at most 100 are kept, the latest', () => {
  const slow = new SlowReads(memoryStore(), '0.27.4');
  for (let chat = 1; chat <= 130; chat++) slow.note('get_messages', { udid: 'A', chat_id: chat }, TIMED_OUT);
  const kept = slow.forBackup('A').message;
  assert.equal(kept.length, 100);
  assert.deepEqual([kept[0], kept[99]], [31, 130]);
});

test('a damaged or hand-edited state file is read as nothing remembered', () => {
  for (const saved of [null, 'x', { version: '0.27.4' }, { version: '0.27.4', reads: 'x' },
    { version: '0.27.4', reads: [null, 5, { udid: 'A', kind: 'calls', chat: 1 }, { udid: 'A', kind: 'message', chat: 'x' }] }]) {
    const slow = new SlowReads(memoryStore({ slowReads: saved }), '0.27.4');
    assert.deepEqual(slow.forBackup('A'), { message: [], whatsapp: [] }, JSON.stringify(saved));
  }
});

test('ranOutOfTime knows the engine timing out by its words, or by its code', () => {
  assert.equal(ranOutOfTime(TIMED_OUT), true);
  assert.equal(ranOutOfTime('Sidecar call timed out: get_messages'), true);
  assert.equal(ranOutOfTime(Object.assign(new Error('anything'), { code: 'ENGINE_TIMED_OUT' })), true);
  assert.equal(ranOutOfTime(new Error('The engine said: Sidecar call timed out: x')), false);
  assert.equal(ranOutOfTime(undefined), false);
});
