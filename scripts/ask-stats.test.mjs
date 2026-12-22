// Tests for Ask's totals (website/static/api/_lib/ask-stats.js), which only Charles's private dashboard may read:
// who gets an answer, what's in it (totals, and nothing about anyone), and how much it asks of the store. A
// stand-in Redis and key pairs made here: no network.
// Run with: node --test scripts/ask-stats.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fakeRedis, upstashFetch } from './test-helpers/fake-redis.mjs';
import { MADE_UP_EDITION as EDITION } from './ask-places-local.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = path.join(root, 'website/static/api');
const { STATS_PUBLIC_KEYS, MAX_DAYS, FRESH_SECONDS, statsMessage, stats } = require(path.join(api, '_lib/ask-stats.js'));
const { seed } = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));

const NOW = Date.parse('2026-12-24T20:00:00Z');
const seconds = Math.floor(NOW / 1000);
const DAY0 = { free_questions: 0, key_questions: 0, free_spend: 0, key_spend: 0 };

/** A key pair as connect-ask.mjs makes one: the public half as STATS_PUBLIC_KEYS has it. */
function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, code: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url') };
}
const DASHBOARD = keyPair();

const bearer = (from, { at = seconds, key = DASHBOARD.privateKey } = {}) =>
  `Bearer ${at}.${crypto.sign(null, statsMessage(at, from), key).toString('base64url')}`;

async function counts() {
  const store = fakeRedis();
  await store.run([
    ['SET', 'ask:places:taken', 17],
    ['SET', 'ask:free:computers:count', 14],
    ['SADD', 'ask:free:computers', 'a'.repeat(32)],
    ['SET', `ask:free:${'a'.repeat(32)}`, 3],
    ['HSET', 'ask:key:0123456789abcdef', 'used', 2, 'id', 'K7', 'kind', 'phone'],
    // Tests from before the beta
    ['HSET', 'ask:day:2026-12-21', 'free_questions', 9, 'free_spend', 1_400_000, 'turns', 60],
    ['HSET', 'ask:day:2026-12-22', 'free_questions', 12, 'key_questions', 1, 'free_spend', 1_830_000, 'key_spend', 190_000, 'turns', 88],
    ['HSET', 'ask:day:2026-12-24', 'free_questions', 4, 'free_spend', 512_345, 'turns', 30],
  ]);
  store.calls.length = 0;
  return store;
}

const ask = (from, { store, env = {}, now = NOW, authorization = bearer(from), method = 'GET', publicKeys = [DASHBOARD.code], ...deps } = {}) =>
  stats({ method, headers: { authorization }, query: { from } }, { AI_KEY_SIGNING_SEED: seed, ...env }, { store, now, publicKeys, edition: EDITION, ...deps });

describe('Ask’s totals', () => {
  test('the places, the computers with free questions, and each day from the one asked for through today', async () => {
    const store = await counts();
    assert.deepEqual(await ask('2026-12-22', { store }), {
      status: 200,
      body: {
        places: { state: 'open', of: 50, left: 33 },
        computers: { counted: 14, of: 75 },
        days: {
          '2026-12-22': { free_questions: 12, key_questions: 1, free_spend: 1_830_000, key_spend: 190_000 },
          '2026-12-23': DAY0,
          '2026-12-24': { ...DAY0, free_questions: 4, free_spend: 512_345 },
        },
      },
    });
  });

  test('nothing about anyone: only the totals’ own keys are read, and nothing is written', async () => {
    const store = await counts();
    const { body } = await ask('2026-12-21', { store });
    assert.deepEqual(store.calls.flat().map(c => c.join(' ')).sort(), [
      'GET ask:free:computers:count', 'GET ask:places:taken',
      'HGETALL ask:day:2026-12-21', 'HGETALL ask:day:2026-12-22', 'HGETALL ask:day:2026-12-23', 'HGETALL ask:day:2026-12-24',
    ]);
    assert.doesNotMatch(JSON.stringify(body), /aaaa|0123456789abcdef|K7|turns/);
  });

  test('a day asked for long ago comes a month at a time', async () => {
    const store = await counts();
    const days = Object.keys((await ask('2026-10-01', { store })).body.days);
    assert.deepEqual([days.length, days[0], days.at(-1)], [MAX_DAYS, '2026-10-01', '2026-10-31']);
  });

  test('before the edition is out, the places say so and the rest still comes', async () => {
    const store = await counts();
    const { body } = await ask('2026-12-24', { store, edition: { version: null, files: {} } });
    assert.deepEqual(body.places, { state: 'soon', of: 50 });
    assert.equal(body.days['2026-12-24'].free_questions, 4);
  });

  test('how many computers get free questions is the relay’s setting', async () => {
    assert.deepEqual((await ask('2026-12-24', { store: await counts(), env: { ASK_FREE_COMPUTERS: '0' } })).body.computers, { counted: 14, of: 0 });
  });

  test('from Upstash, as on Vercel; without it, not set up', async () => {
    const { fetchFn } = upstashFetch(await counts());
    const env = { KV_REST_API_URL: 'https://store.test', KV_REST_API_TOKEN: 'test-token' };
    assert.equal((await ask('2026-12-22', { env, fetchFn })).body.days['2026-12-22'].free_questions, 12);
    assert.equal((await ask('2026-12-22')).status, 503);
  });
});

describe('who may read them', () => {
  const refused = async (options, from = '2026-12-22') => {
    const store = await counts();
    const out = await ask(from, { store, ...options });
    assert.deepEqual([out.status, out.body], [401, { error: { type: 'unauthorized', message: 'Only OpenExtract’s own dashboard can read this.' } }]);
    assert.equal(store.calls.length, 0, 'refused before anything is read');
  };

  test('only a request the dashboard’s key signed', async () => {
    for (const authorization of ['', 'Bearer', `Bearer ${seconds}.`, `Bearer ${seconds}.${'A'.repeat(86)}`, `Bearer ${DASHBOARD.code}`]) {
      await refused({ authorization });
    }
    await refused({ authorization: bearer('2026-12-22', { key: keyPair().privateKey }) });
    await refused({ publicKeys: [keyPair().code] });
    await refused({ publicKeys: [] });
  });

  test('for the day it signed, and only for a few minutes', async () => {
    await refused({ authorization: bearer('2026-12-24') });
    await refused({ authorization: bearer('2026-12-22', { at: seconds - FRESH_SECONDS - 1 }) });
    await refused({ authorization: bearer('2026-12-22', { at: seconds + FRESH_SECONDS + 1 }) });
    const late = await ask('2026-12-22', { store: await counts(), authorization: bearer('2026-12-22', { at: seconds - FRESH_SECONDS + 5 }) });
    assert.equal(late.status, 200);
  });

  test('either of two keys, while one replaces the other', async () => {
    const out = await ask('2026-12-24', { store: await counts(), publicKeys: [keyPair().code, DASHBOARD.code] });
    assert.equal(out.status, 200);
  });

  test('a day that isn’t one, or is still to come, is refused', async () => {
    for (const from of ['', 'today', '2026-13-01', '2026-02-30', '2026-12-25']) {
      const store = await counts();
      assert.equal((await ask(from, { store })).status, 400, from);
      assert.equal(store.calls.length, 0);
    }
  });

  test('GET only', async () => {
    assert.equal((await ask('2026-12-22', { method: 'POST' })).status, 405);
  });

  test('the committed keys are whole public keys', () => {
    for (const key of STATS_PUBLIC_KEYS) assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  });
});

describe('on Vercel', () => {
  test('/api/ask/stats takes from off the address, and its answer is never cached', async () => {
    const handler = require(path.join(api, 'ask/stats.js'));
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    // A stranger's key, so this is refused whether or not a dashboard is connected
    const at = Math.floor(Date.now() / 1000);
    await handler({ method: 'GET', headers: { authorization: bearer('2026-12-22', { at }) }, query: { from: '2026-12-22' } }, res);
    assert.equal(res.code, 401);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });
});
