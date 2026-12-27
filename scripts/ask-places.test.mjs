// Tests for the Ask edition's places on openextract.app (website/static/api/_lib/ask-places.js): the count, taking
// a place and coming back to it, many people at once, the limits per network, the email's one issue in the
// private feedback repo (which neither the app's report look-up nor the site's thank-yous take up), and the
// edition file. A stand-in Redis and a stand-in GitHub: no network.
// Run with: node --test scripts/ask-places.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fakeRedis, slowStore, upstashFetch } from './test-helpers/fake-redis.mjs';
import { MADE_UP_EDITION as EDITION, startSite } from './ask-places-local.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = path.join(root, 'website/static/api');
const { places, readEdition, cacheFor, PER_NETWORK, RELEASES } = require(path.join(api, '_lib/ask-places.js'));
const feedback = require(path.join(api, '_lib/feedback.js'));
const thanks = require(path.join(api, '_lib/thanks.js'));
const { seed } = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));

const ENV = { AI_KEY_SIGNING_SEED: seed, GITHUB_FEEDBACK_TOKEN: 'ghp_test' };
const NOW = Date.parse('2026-12-22T15:00:00Z');
const SOON = { version: null, files: {} };
const EMAIL = 'sarah@example.com';

let visitors = 0;
const newNetwork = () => `198.51.${100 + Math.floor(++visitors / 250)}.${visitors % 250}`;

/** The feedback repo: keeps what's filed, and answers a look-up and the thank-yous' list as GitHub does. */
function gitHub({ status = 201 } = {}) {
  const issues = [];
  const calls = [];
  const answer = (code, body) => ({ ok: code < 300, status: code, json: async () => body });
  return {
    issues,
    calls,
    fetchFn: async (url, init = {}) => {
      calls.push({ url, init });
      if (init.method === 'POST') {
        const code = typeof status === 'function' ? status(calls.length) : status;
        if (code >= 300) return answer(code, {});
        const b = JSON.parse(init.body);
        issues.push({ ...b, number: issues.length + 1, state: 'open', labels: (b.labels || []).map(name => ({ name })), created_at: '2026-12-22T15:00:00Z' });
        return answer(201, issues.at(-1));
      }
      const u = new URL(url);
      const one = u.pathname.match(/\/issues\/(\d+)$/);
      if (one) return issues[one[1] - 1] ? answer(200, issues[one[1] - 1]) : answer(404, {});
      const wanted = (u.searchParams.get('labels') || '').split(',').filter(Boolean);
      return answer(200, issues.filter(i => wanted.every(w => i.labels.some(l => l.name === w))));
    },
  };
}

function setup({ env = {}, edition = EDITION, github = gitHub(), store = fakeRedis() } = {}) {
  const deps = { store, edition, fetchFn: github.fetchFn, now: NOW };
  return {
    store,
    github,
    count: async () => places({ method: 'GET', headers: {} }, { ...ENV, ...env }, deps),
    take: async (body, { ip = newNetwork(), now = NOW, type = 'application/json' } = {}) => places(
      { method: 'POST', headers: { 'content-type': type, 'x-forwarded-for': ip }, body: { platform: 'mac', ...body } },
      { ...ENV, ...env }, { ...deps, now }),
  };
}

describe('the count', () => {
  test('starts at 50 and goes down by one with each place taken', async () => {
    const { count, take } = setup();
    assert.deepEqual(await count(), { status: 200, body: { state: 'open', of: 50, left: 50 } });
    const first = await take({ platform: 'mac' });
    assert.equal(first.status, 200);
    assert.match(first.body.place, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(first.body, { place: first.body.place, number: 1, of: 50, left: 49, url: EDITION.files.mac.url });
    const second = await take({ platform: 'windows' });
    assert.deepEqual([second.body.number, second.body.left, second.body.url], [2, 48, EDITION.files.windows.url]);
    assert.deepEqual((await count()).body, { state: 'open', of: 50, left: 48 });
  });

  test('looking at it takes nothing', async () => {
    const { count, store } = setup();
    for (let i = 0; i < 20; i++) await count();
    assert.equal(store.data.size, 0);
  });

  test('how many places there are is a setting', async () => {
    assert.deepEqual((await setup({ env: { ASK_EDITION_PLACES: '80' } }).count()).body, { state: 'open', of: 80, left: 80 });
    assert.deepEqual((await setup({ env: { ASK_EDITION_PLACES: 'lots' } }).count()).body, { state: 'open', of: 50, left: 50 });
  });

  test('more places later go on from the same count', async () => {
    const store = fakeRedis();
    const small = setup({ store, env: { ASK_EDITION_PLACES: '2' } });
    await small.take();
    await small.take();
    assert.deepEqual((await small.count()).body, { state: 'full', of: 2, left: 0 });
    const more = setup({ store, env: { ASK_EDITION_PLACES: '5' } });
    assert.deepEqual((await more.count()).body, { state: 'open', of: 5, left: 3 });
    assert.equal((await more.take()).body.number, 3);
  });

  test('the count never runs out in Redis; a place’s code does after 400 days', async () => {
    const { take, store } = setup();
    await take();
    assert.equal(store.ttl.has('ask:places:taken'), false);
    const [key] = [...store.data.keys()].filter(k => k.startsWith('ask:place:'));
    assert.equal(store.ttl.get(key), 400 * 86400);
  });
});

describe('coming back to a place', () => {
  test('gives the same number, and a url for either platform, without using another', async () => {
    const { take, count } = setup();
    await take();
    const { body: mine } = await take({ platform: 'mac' });
    for (const platform of ['windows', 'mac', 'windows']) {
      const again = await take({ platform, place: mine.place });
      assert.deepEqual(again.body, { place: mine.place, number: 2, of: 50, left: 48, url: EDITION.files[platform].url });
    }
    assert.equal((await count()).body.left, 48);
  });

  test('works when all are taken, and doesn’t count toward the network’s 3', async () => {
    const { take } = setup({ env: { ASK_EDITION_PLACES: '1' } });
    const { body: mine } = await take({}, { ip: '203.0.113.9' });
    assert.equal((await take()).status, 409);
    for (let i = 0; i < 6; i++) {
      const again = await take({ platform: 'windows', place: mine.place }, { ip: '203.0.113.9' });
      assert.deepEqual([again.status, again.body.number, again.body.left], [200, 1, 0]);
    }
  });

  test('the page’s own code takes a place, and asking again after a lost answer gives that one', async () => {
    const { take, store, count } = setup();
    const made = 'A'.repeat(43);
    const ip = '203.0.113.7';
    // The page never hears back from the first; it asks again with the code it kept
    await take({ place: made }, { ip });
    for (let i = 0; i < 4; i++) {
      const { status, body } = await take({ place: made }, { ip });
      assert.deepEqual([status, body.place, body.number, body.left], [200, made, 1, 49]);
    }
    assert.equal((await count()).body.left, 49);
    assert.ok(![...store.data.keys()].some(k => k.includes(made)), 'the stored one is only a hash');
  });

  test('the same code twice at the same moment takes one place', async () => {
    for (let round = 0; round < 20; round++) {
      const store = slowStore(fakeRedis());
      const { take, count } = setup({ store });
      const outs = await Promise.all([1, 2, 3].map(() => take({ place: 'B'.repeat(43) }, { ip: '203.0.113.7' })));
      for (const o of outs) assert.ok(o.status === 200 ? o.body.number === 1 : o.body.error.type === 'busy', JSON.stringify(o));
      assert.ok(outs.some(o => o.status === 200));
      assert.equal((await count()).body.left, 49);
      assert.equal((await take({ place: 'B'.repeat(43) })).body.number, 1);
    }
  });

  test('a store that fails partway doesn’t use up the network’s 3', async () => {
    const inner = fakeRedis();
    let failing = 5;
    const store = { ...inner, run: async (c) => {
      if (c[0][0] === 'INCR' && c[0][1] === 'ask:places:taken' && failing-- > 0) throw new Error('the store answered 500');
      return inner.run(c);
    } };
    const { take } = setup({ store });
    const ip = '203.0.113.7';
    for (let i = 0; i < 5; i++) await assert.rejects(take({ place: 'C'.repeat(43) }, { ip }));
    assert.equal((await take({ place: 'C'.repeat(43) }, { ip })).body.number, 1);
  });

  test('a preview of the site has its own count', async () => {
    const store = fakeRedis();
    await setup({ store, env: { VERCEL_ENV: 'preview' } }).take();
    assert.equal((await setup({ store, env: { VERCEL_ENV: 'production' } }).count()).body.left, 50);
    assert.equal((await setup({ store, env: { VERCEL_ENV: 'preview' } }).count()).body.left, 49);
  });

  test('if its code can’t be kept, the person still gets the place and the download', async () => {
    const inner = fakeRedis();
    const store = { ...inner, run: async (c) => {
      if (c[0][0] === 'HSET') throw new Error('the store answered 500');
      return inner.run(c);
    } };
    const { take, count } = setup({ store });
    const { status, body } = await take();
    assert.deepEqual([status, body.number, body.url], [200, 1, EDITION.files.mac.url]);
    assert.equal((await count()).body.left, 49);
  });
});

describe('when there’s no place to take', () => {
  test('all taken', async () => {
    const { take, count } = setup({ env: { ASK_EDITION_PLACES: '2' } });
    await take();
    await take();
    const { status, body } = await take();
    assert.equal(status, 409);
    assert.deepEqual(body, { error: { type: 'full', message: 'All 2 places have been taken.' }, of: 2, left: 0 });
    assert.deepEqual((await count()).body, { state: 'full', of: 2, left: 0 });
  });

  test('not out yet, or an edition file that’s wrong: no place is used', async () => {
    for (const edition of [SOON, { version: '0.28.0-ask.1', files: { mac: EDITION.files.mac } }]) {
      const { take, count, store } = setup({ edition });
      assert.deepEqual((await count()).body, { state: 'soon', of: 50 });
      const { status, body } = await take({ email: EMAIL });
      assert.deepEqual([status, body.error.type, body.of], [409, 'soon', 50]);
      // and with nothing set up either, it's still only not out yet
      assert.deepEqual((await places({ method: 'GET', headers: {} }, {}, { edition })).body, { state: 'soon', of: 50 });
      assert.equal(store.data.has('ask:places:taken'), false);
    }
  });

  test('without its store or seed, it says so in plain words', async () => {
    const github = gitHub();
    for (const [env, store] of [[{ ...ENV }, undefined], [{ GITHUB_FEEDBACK_TOKEN: 'x' }, fakeRedis()]]) {
      for (const req of [{ method: 'GET', headers: {} }, { method: 'POST', headers: { 'content-type': 'application/json' }, body: { platform: 'mac' } }]) {
        const out = await places(req, env, { store, edition: EDITION, fetchFn: github.fetchFn });
        assert.deepEqual([out.status, out.body.error.message], [503, 'Places can’t be taken right now. Please try again later.']);
      }
    }
    assert.equal(github.calls.length, 0);
  });

  test('requests that aren’t right take nothing', async () => {
    const { take, store } = setup();
    const wrong = [
      [{ platform: 'linux' }], [{ platform: 'constructor' }], [{ platform: null }], [{ place: 'short' }], [{ place: 7 }],
      [{ email: 'not an address' }], [{ email: ['a@b.co'] }], [{}, { type: 'text/plain' }],
      [{}, { type: 'application/x-www-form-urlencoded; a=application/json' }],
    ];
    for (const [body, how] of wrong) {
      const out = await take(body, how);
      assert.deepEqual([out.status, out.body.error.type], [400, 'bad_request'], JSON.stringify(body));
    }
    assert.equal((await places({ method: 'POST', headers: { 'content-type': 'application/json' } }, ENV, { store, edition: EDITION })).status, 400);
    assert.equal((await places({ method: 'DELETE', headers: {} }, ENV, { store, edition: EDITION })).status, 405);
    assert.equal(store.data.size, 0);
  });
});

describe('one network', () => {
  test('takes 3 new places a day; the 4th isn’t used up', async () => {
    const { take, count } = setup();
    const ip = '203.0.113.7';
    for (let i = 0; i < PER_NETWORK; i++) assert.equal((await take({}, { ip })).status, 200);
    const { status, body } = await take({}, { ip });
    assert.deepEqual([status, body.error.type], [429, 'network_limit']);
    assert.equal((await count()).body.left, 47);
    assert.equal((await take({}, { ip: '203.0.113.8' })).body.number, 4, 'another network goes on from there');
    assert.equal((await take({}, { ip, now: NOW + 86400_000 })).body.number, 5, 'a new day');
  });

  test('30 requests in ten minutes, then a wait', async () => {
    const { take } = setup();
    const ip = '203.0.113.7';
    const { body } = await take({}, { ip });
    const outs = [];
    for (let i = 0; i < 30; i++) outs.push(await take({ place: body.place }, { ip }));
    assert.deepEqual([outs[28].status, outs[29].status, outs[29].body.error.type], [200, 429, 'rate_limited']);
  });

  test('its address isn’t in the store', async () => {
    const { take, store } = setup();
    await take({ email: EMAIL }, { ip: '203.0.113.7' });
    assert.ok(!JSON.stringify(store.calls).includes('203.0.113.7'));
  });
});

test('200 people at once for 50 places: 50 get one, each number once, and the count is never wrong', async () => {
  const store = slowStore(fakeRedis());
  const { take, count } = setup({ store });
  let going = true;
  const seen = [];
  const watcher = (async () => {
    while (going) seen.push((await count()).body);
  })();
  // Some networks send several at once, so places held back for a network's limit are in the race too
  const outs = await Promise.all(Array.from({ length: 200 }, (_, i) => take({}, { ip: `203.0.113.${i % 80}` })));
  going = false;
  await watcher;
  const got = outs.filter(o => o.status === 200).map(o => o.body);
  assert.deepEqual(got.map(b => b.number).sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(new Set(got.map(b => b.place)).size, 50);
  for (const b of got) assert.equal(b.left, 50 - b.number);
  for (const o of outs.filter(o => o.status !== 200)) assert.ok(['full', 'network_limit'].includes(o.body.error.type), JSON.stringify(o));
  assert.ok(seen.length > 2);
  let last = 50;
  for (const s of seen) {
    assert.ok(s.left <= last && s.left >= 0, `went from ${last} to ${s.left} left`);
    assert.equal(s.state, s.left ? 'open' : 'full');
    last = s.left;
  }
  assert.deepEqual((await count()).body, { state: 'full', of: 50, left: 0 });
  assert.equal(await store.run([['GET', 'ask:places:taken']]).then(([n]) => n), '50', 'everyone too late gave theirs back');
});

describe('an email', () => {
  test('goes into one issue in the private repo, with the platform and version, and never into the store', async () => {
    const { take, github, store } = setup();
    for (let i = 0; i < 17; i++) await take();
    const { body } = await take({ platform: 'windows', email: ` ${EMAIL} ` });
    assert.deepEqual([body.number, body.email_saved], [18, true]);
    assert.equal(github.calls.length, 1);
    assert.equal(github.calls[0].url, 'https://api.github.com/repos/charleswest775/openextract-feedback/issues');
    assert.equal(github.calls[0].init.headers.Authorization, 'Bearer ghp_test');
    assert.deepEqual(JSON.parse(github.calls[0].init.body), {
      title: '[Ask edition] Place 18',
      body: '### Email\n\n`sarah@example.com`\n\n### Platform\n\nWindows\n\n### Version\n\n0.28.0-ask.1',
      labels: ['ask-edition'],
    });
    assert.ok(!JSON.stringify(store.calls).includes('example.com'));
    // Coming back with it again, or with another: still one issue, and it says so
    const again = await take({ place: body.place, email: 'other@example.com' });
    assert.deepEqual([again.body.number, again.body.email_saved, github.issues.length], [18, 'earlier', 1]);
  });

  test('can come later, with the place', async () => {
    const { take, github } = setup();
    const { body } = await take();
    assert.equal('email_saved' in body, false);
    assert.equal((await take({ place: body.place, email: EMAIL })).body.email_saved, true);
    assert.equal(github.issues.length, 1);
  });

  test('that can’t be saved doesn’t cost the download, and can be sent again', async () => {
    let down = true;
    const github = gitHub({ status: () => (down ? 500 : 201) });
    const { take, store } = setup({ github });
    const { status, body } = await take({ email: EMAIL });
    assert.deepEqual([status, body.number, body.url, body.email_saved], [200, 1, EDITION.files.mac.url, false]);
    down = false;
    assert.equal((await take({ place: body.place, email: EMAIL })).body.email_saved, true);
    const gone = { fetchFn: async () => { throw new Error('ENOTFOUND'); } };
    assert.equal((await setup({ github: gone, store }).take({ email: EMAIL })).body.email_saved, false);
    assert.equal((await setup({ env: { GITHUB_FEEDBACK_TOKEN: '' } }).take({ email: EMAIL })).body.email_saved, false);
  });

  test('a label the repo doesn’t have doesn’t lose it', async () => {
    const github = gitHub({ status: n => (n === 1 ? 422 : 201) });
    assert.equal((await setup({ github }).take({ email: EMAIL })).body.email_saved, true);
    assert.deepEqual([github.issues[0].title, github.issues[0].labels], ['[Ask edition] Place 1', []]);
  });

  test('isn’t filed for someone who gets no place', async () => {
    const { take, github } = setup({ env: { ASK_EDITION_PLACES: '0' } });
    assert.equal((await take({ email: EMAIL })).status, 409);
    assert.equal(github.calls.length, 0);
  });

  test('its issue is neither a problem report nor a thank-you', async () => {
    const { take, github } = setup();
    const { body } = await take({ email: EMAIL });
    // The app asks after report 1 with any code, the place's own included
    for (const token of ['ab'.repeat(24), Buffer.from(body.place).toString('hex')]) {
      const out = await feedback.lookUpReport({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { number: 1, token } }, ENV, github.fetchFn);
      assert.equal(out.status, 404);
    }
    const out = await thanks.getQuotes({ method: 'GET' }, ENV, github.fetchFn);
    assert.deepEqual(out.body, { thanks: 0, quotes: [] });
    assert.equal(thanks.quoteFromIssue(github.issues[0]), null);
    const theirs = new Set(['feedback', 'has-email', 'ok-to-quote', 'thanks', 'bug', 'enhancement']);
    assert.ok(!github.issues[0].labels.some(l => theirs.has(l.name)));
  });
});

describe('ask-edition.json', () => {
  test('the committed file reads', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(api, '_lib/ask-edition.json'), 'utf8'));
    const edition = readEdition(raw);
    assert.equal(edition?.version ?? null, raw.version);
  });

  test('a file that’s wrong is refused', () => {
    assert.equal(readEdition(SOON), null);
    assert.equal(readEdition(EDITION).version, '0.28.0-ask.1');
    const mac = fields => ({ ...EDITION, files: { ...EDITION.files, mac: { ...EDITION.files.mac, ...fields } } });
    const { file } = EDITION.files.mac;
    const wrong = {
      'no version': { files: EDITION.files },
      'version': { ...EDITION, version: 'next' },
      'a platform missing': { version: EDITION.version, files: { mac: EDITION.files.mac } },
      'file': mac({ file: '../x.dmg' }),
      'size': mac({ size: '214 MB' }),
      'sha256': mac({ sha256: 'abc' }),
      'another site': mac({ url: `https://example.com/${file}` }),
      'another repo': mac({ url: `https://github.com/someone/else/releases/download/v1/${file}` }),
      'a look-alike': mac({ url: `https://github.com.example.com/charleswest775/openextract-ai-releases/releases/download/v1/${file}` }),
      'out of the folder': mac({ url: `${RELEASES}../${file}` }),
      'another file': mac({ url: `${RELEASES}v1/other.dmg` }),
      'no url': mac({ url: undefined }),
      'empty': {},
      'nothing': null,
    };
    for (const [what, raw] of Object.entries(wrong)) assert.throws(() => readEdition(raw), undefined, what);
  });
});

describe('the endpoint', () => {
  test('the count may be a few seconds old at the edge; nothing else is kept', () => {
    assert.equal(cacheFor('GET', 200), 'public, max-age=0, s-maxage=5');
    assert.deepEqual([cacheFor('GET', 503), cacheFor('POST', 200), cacheFor('POST', 409)], ['no-store', 'no-store', 'no-store']);
  });

  test('Vercel’s handler: a body that isn’t JSON is refused and doesn’t break it', async () => {
    const handler = require(path.join(api, 'ask/places.js'));
    const saved = ['AI_KEY_SIGNING_SEED', 'UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL'].map(k => [k, process.env[k]]);
    for (const [k] of saved) delete process.env[k];
    try {
      const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.code = n; return this; }, json(b) { this.body = b; } };
      const req = { method: 'POST', headers: { 'content-type': 'application/json' }, get body() { throw new Error('Invalid JSON'); } };
      await handler(req, res);
      assert.deepEqual([res.code, res.body.error.type, res.headers['Cache-Control']], [400, 'bad_request', 'no-store']);
    } finally {
      for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
    }
  });

  test('works through Upstash’s REST API', async () => {
    const redis = fakeRedis();
    const { fetchFn } = upstashFetch(redis);
    const env = { ...ENV, UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'test-token' };
    const req = body => ({ method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': newNetwork() }, body });
    const deps = { edition: EDITION, fetchFn, now: NOW };
    const { body } = await places(req({ platform: 'mac' }), env, deps);
    assert.deepEqual([body.number, body.left], [1, 49]);
    assert.equal((await places(req({ platform: 'windows', place: body.place }), env, deps)).body.number, 1);
    assert.equal((await places({ method: 'GET', headers: {} }, env, deps)).body.left, 49);
  });

  test('the local site (scripts/ask-places-local.mjs) serves the pages and the places', async () => {
    const { server, url } = await startSite({ port: 0, left: 1, log: () => {} });
    try {
      const at = `${url}/api/ask/places`;
      assert.deepEqual(await (await fetch(at)).json(), { state: 'open', of: 50, left: 1 });
      const post = body => fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const took = await (await post(JSON.stringify({ platform: 'mac', email: EMAIL }))).json();
      assert.deepEqual([took.number, took.left, took.email_saved], [50, 0, true]);
      assert.equal((await post(JSON.stringify({ platform: 'mac' }))).status, 409);
      assert.equal((await post('{')).status, 400);
      const page = await fetch(`${url}/support`);
      assert.deepEqual([page.status, page.headers.get('content-type')], [200, 'text/html; charset=utf-8']);
      await page.text();
      assert.equal((await fetch(`${url}/no-such-page`)).status, 404);
      assert.equal((await fetch(`${url}/api/_lib/ask-places.js`)).status, 404);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
