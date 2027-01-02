'use strict';

// The Ask edition's places. OpenExtract with Ask in it is a separate download for the first 50 people, and the
// website shows how many places are left. The count is real: one counter, which goes up by one when someone
// takes a place and is never set, padded or reset. Taking one is a POST (a click on the page), so crawlers, link
// previews and downloading again don't use places up.
//
//   GET  /api/ask/places   { state: "open" | "full" | "soon", of: 50, left: 33 }
//   POST /api/ask/places   { platform: "mac" | "windows", place?, email? } takes a place:
//                          { place, number: 18, of: 50, left: 32, url }, and email_saved if an email was sent:
//                          true, false (it couldn't be saved; the download still works), or "earlier" (this place
//                          already has one, and keeps it). With the `place` from before, the same number and a url
//                          for either platform, without using another place, even when all are taken.
//                          `place` is a code the page makes and keeps before it asks, so when an answer gets lost
//                          on the way, asking again gives the place already taken. Without one, one is made here.
//   Refused: { error: { type, message } }. 400 bad_request; 409 full or soon (with of and left); 429
//   rate_limited, network_limit or busy (the same code twice at once); 503 unavailable.
//
// The download itself is ask-edition.json: { "version": null, "files": {} } until it's released ("soon"), then
//   { "version": "0.28.0-ask.1", "files": { "mac": { "file", "size", "sha256", "url" }, "windows": { … } } }
// with each url under RELEASES below. The files are public there, so a place is a promise kept by the page, not a
// lock: ASK_FREE_COMPUTERS (ask.js) is what limits the free questions if a file is passed around.
//
// Setup: ASK_EDITION_PLACES (default 50) is how many places there are. The counts are in Ask's Redis, and the
// networks' hashes are keyed with AI_KEY_SIGNING_SEED (both in ask.js); without either, 503. Emails go through
// the feedback form's GITHUB_FEEDBACK_TOKEN (feedback.js).
//
// What's kept, in Redis: how many places are taken; per place, by a hash of its code, its number and whether it
// has an email (400 days); per network, its rate-limit count (minutes) and how many places it took that day
// (2 days), under a keyed hash of its address that changes every day. Never the email: that goes into one issue
// in the private feedback repo, with the place's number, platform and version.

const crypto = require('node:crypto');
const aiKey = require('./ai-key');
const { storeFrom, networkOf, rateOk, sha256, b64url, today, number, error } = require('./ask');
const { fileIssue, validEmail, BAD_EMAIL } = require('./feedback');
const EDITION = require('./ask-edition.json');

const PLACES = 50;
const RELEASES = 'https://github.com/charleswest775/openextract-ai-releases/releases/download/';
const PLATFORMS = { mac: 'Mac', windows: 'Windows' };
/** The label on the feedback repo's issues. None of the feedback's or the thank-yous' own, so neither takes one up. */
const LABEL = 'ask-edition';

/** Requests to take a place, per network: [requests, per this many seconds]. */
const RATE = [30, 600];
/** New places one network may take in a day: a household's worth. */
const PER_NETWORK = 3;
/** How long a place's code is known, and a network's count for a day (seconds). */
const KEEP_PLACE = 400 * 86400;
const KEEP_NETWORK = 2 * 86400;
const EMAIL_MS = 8000;
/** The page's count may be this many seconds old, so a busy page asks the store once in a while, not each visit. */
const CACHE_SECONDS = 5;

const PLACE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** How long one request may be busy taking a place for a code (seconds). */
const BUSY_SECONDS = 30;
/** Where the counts are. A preview of the site has its own, so trying one never uses a real place. */
function keysFor(env) {
  const at = env.VERCEL_ENV && env.VERCEL_ENV !== 'production' ? `${env.VERCEL_ENV}:` : '';
  return {
    taken: `${at}ask:places:taken`,
    place: hash => `${at}ask:place:${hash}`,
    busy: hash => `${at}ask:place:busy:${hash}`,
    network: (net, date) => `${at}ask:places:net:${net}:${date}`,
  };
}

const NOT_SET_UP = error(503, 'unavailable', 'Places can’t be taken right now. Please try again later.');
const bad = message => error(400, 'bad_request', message);

/** ask-edition.json, checked: { version, files }, or null while there's no version. Throws when it's wrong. */
function readEdition(raw) {
  if (raw && raw.version === null) return null;
  const { version, files } = raw || {};
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error('version isn’t a version');
  for (const platform of Object.keys(PLATFORMS)) {
    const f = files?.[platform];
    if (!f || typeof f !== 'object') throw new Error(`no ${platform} file`);
    if (typeof f.file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.file)) throw new Error(`${platform}: file isn’t a file name`);
    if (!Number.isSafeInteger(f.size) || f.size <= 0) throw new Error(`${platform}: size isn’t a number of bytes`);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`${platform}: sha256 isn’t one`);
    const tag = typeof f.url === 'string' && f.url.startsWith(RELEASES) ? f.url.slice(RELEASES.length).split('/') : [];
    if (tag.length !== 2 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag[0]) || tag[1] !== f.file) {
      throw new Error(`${platform}: url isn’t ${RELEASES}<tag>/${f.file}`);
    }
  }
  return { version, files };
}

/** The edition to hand out. A file that's wrong gives none: nobody uses up a place for a download that isn't there. */
function editionNow(raw) {
  try {
    return readEdition(raw);
  } catch (err) {
    console.error('[ask places] ask-edition.json is wrong:', err && err.message);
    return null;
  }
}

/** What both requests need, or null when the store or its seed isn't set up. */
function ready(env, deps) {
  const seed = aiKey.seedFrom(env.AI_KEY_SIGNING_SEED);
  const fetchFn = deps.fetchFn || fetch;
  const store = deps.store || storeFrom(env, fetchFn);
  if (!seed || !store) return null;
  return { seed, store, fetchFn, K: keysFor(env), now: deps.now ?? Date.now() };
}

/** How many places there are. */
function placesIn(env) {
  return Math.floor(number(env, 'ASK_EDITION_PLACES', PLACES));
}

/** Places left. The counter can pass ``of`` for a moment, while someone too late gives theirs back. */
function leftOf(of, taken) {
  return Math.max(0, of - (Number(taken) || 0));
}

/** GET /api/ask/places: how many are left. */
async function countPlaces(env, deps) {
  const of = placesIn(env);
  if (!editionNow(deps.edition || EDITION)) return { status: 200, body: { state: 'soon', of } };
  const at = ready(env, deps);
  if (!at) return NOT_SET_UP;
  const [taken] = await at.store.run([['GET', at.K.taken]]);
  const left = leftOf(of, taken);
  return { status: 200, body: { state: left ? 'open' : 'full', of, left } };
}

/** The request's platform, place code and email, or what's wrong with it. */
function readTake(req) {
  const body = req.body;
  // JSON and nothing else: another site's page can't send that here
  const type = String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' || !body || typeof body !== 'object') return { fail: bad('Send JSON.') };
  if (typeof body.platform !== 'string' || !Object.hasOwn(PLATFORMS, body.platform)) return { fail: bad('Choose Mac or Windows.') };
  const place = body.place ?? '';
  if (place !== '' && !(typeof place === 'string' && PLACE_PATTERN.test(place))) return { fail: bad('That isn’t a place’s code.') };
  if (body.email != null && typeof body.email !== 'string') return { fail: bad(BAD_EMAIL) };
  const email = (body.email || '').trim();
  if (email && !validEmail(email)) return { fail: bad(BAD_EMAIL) };
  return { platform: body.platform, place, email };
}

const full = of => error(409, 'full', `All ${of} places have been taken.`, { of, left: 0 });

/**
 * Takes the next place: { number } or { fail }. The network's count comes first, and only someone past the last
 * place ever gives one back, so no number is given twice and nobody is told "full" while a place is left.
 */
async function nextPlace({ store, K }, of, net, date) {
  const network = K.network(net, date);
  const [mine] = await store.run([['INCR', network], ['EXPIRE', network, KEEP_NETWORK]]);
  if (Number(mine) > PER_NETWORK) {
    await store.run([['DECR', network]]);
    return { fail: error(429, 'network_limit',
      'Several places have been taken from this internet connection today. Try again tomorrow, or from another connection.') };
  }
  let taken;
  try {
    [taken] = await store.run([['INCR', K.taken]]);
  } catch (err) {
    await store.run([['DECR', network]]).catch(() => {});
    throw err;
  }
  if (Number(taken) > of) {
    await store.run([['DECR', K.taken], ['DECR', network]]);
    return { fail: full(of) };
  }
  return { number: Number(taken) };
}

/** Keeps a new place's code. The place is taken either way: without it, only coming back to it won't work. */
async function keepPlace(store, key, placeNumber) {
  for (let i = 0; i < 2; i++) {
    try {
      await store.run([['HSET', key, 'n', placeNumber], ['EXPIRE', key, KEEP_PLACE]]);
      return;
    } catch (err) {
      console.error(`[ask places] couldn’t keep place ${placeNumber}:`, err && err.message);
    }
  }
}

/** Files a place's email in the private feedback repo, once per place: true, false or "earlier" (see the top). */
async function saveEmail({ store, fetchFn }, env, edition, key, placeNumber, { email, platform }) {
  if (!env.GITHUB_FEEDBACK_TOKEN) return false;
  let held = false;
  try {
    const [first] = await store.run([['HSETNX', key, 'emailed', 1], ['EXPIRE', key, KEEP_PLACE]]);
    if (Number(first) !== 1) return 'earlier';
    held = true;
    const res = await fileIssue(env, fetchFn, {
      title: `[Ask edition] Place ${placeNumber}`,
      body: ['### Email', '', `\`${email}\``, '', '### Platform', '', PLATFORMS[platform], '', '### Version', '', edition.version].join('\n'),
      labels: [LABEL],
    }, { signal: AbortSignal.timeout(EMAIL_MS) });
    if (res.ok) return true;
    console.error(`[ask places] GitHub answered ${res.status} when filing an email`);
  } catch (err) {
    console.error('[ask places] couldn’t file an email:', err && err.message);
  }
  // So it can be sent again
  if (held) await store.run([['HDEL', key, 'emailed']]).catch(() => {});
  return false;
}

/** A new place for a code: { number }, or { fail }. One request at a time for each code, so a click sent twice
 *  takes one place. */
async function placeFor(at, of, hash, net, date) {
  const { store, K } = at;
  const [mine, known] = await store.run([['SET', K.busy(hash), '1', 'NX', 'EX', BUSY_SECONDS], ['HGET', K.place(hash), 'n']]);
  if (mine !== 'OK' && !Number(known)) return { fail: error(429, 'busy', 'Your place is still being taken. Try again in a few seconds.') };
  try {
    if (Number(known)) return { number: Number(known), known: true };
    const next = await nextPlace(at, of, net, date);
    if (!next.fail) await keepPlace(store, K.place(hash), next.number);
    return next;
  } finally {
    if (mine === 'OK') await store.run([['DEL', K.busy(hash)]]).catch(() => {});
  }
}

/** POST /api/ask/places: takes a place, or comes back to one. */
async function takePlace(req, env, deps) {
  const ask = readTake(req);
  if (ask.fail) return ask.fail;
  const of = placesIn(env);
  const edition = editionNow(deps.edition || EDITION);
  if (!edition) return error(409, 'soon', 'The Ask edition isn’t out yet.', { of });
  const at = ready(env, deps);
  if (!at) return NOT_SET_UP;
  const { store, K } = at;
  const date = today(at.now);
  const net = networkOf(req.headers, at.seed, date);
  if (!(await rateOk(store, 'places', net, RATE, at.now))) {
    return error(429, 'rate_limited', 'Too many requests. Wait a few minutes and try again.');
  }
  const place = ask.place || b64url(crypto.randomBytes(32));
  const hash = sha256(place);
  const [taken, known] = await store.run([['GET', K.taken], ['HGET', K.place(hash), 'n']]);
  let left = leftOf(of, taken);
  let placeNumber = Number(known) || 0;
  if (!placeNumber) {
    if (!left) return full(of);
    const next = await placeFor(at, of, hash, net, date);
    if (next.fail) return next.fail;
    placeNumber = next.number;
    if (!next.known) left = leftOf(of, placeNumber);
  }
  const body = { place, number: placeNumber, of, left, url: edition.files[ask.platform].url };
  if (ask.email) body.email_saved = await saveEmail(at, env, edition, K.place(hash), placeNumber, ask);
  return { status: 200, body };
}

/** GET counts, POST takes. ``deps`` is for the tests and scripts/ask-places-local.mjs. */
async function places(req, env, deps = {}) {
  if (req.method === 'GET' || req.method === 'HEAD') return countPlaces(env, deps);
  if (req.method === 'POST') return takePlace(req, env, deps);
  return error(405, 'bad_request', 'Use GET or POST.');
}

/** The Cache-Control for an answer: only the count may be kept, and only for a moment. */
function cacheFor(method, status) {
  return method !== 'POST' && status === 200 ? `public, max-age=0, s-maxage=${CACHE_SECONDS}` : 'no-store';
}

/** Vercel's Node handler. */
async function handler(req, res) {
  let body;
  try {
    body = req.body; // Vercel reads JSON when it's asked for, and throws when it isn't JSON
  } catch {
    body = undefined;
  }
  let out;
  try {
    out = await places({ method: req.method, headers: req.headers, body }, process.env);
  } catch (err) {
    console.error('[ask places] failed:', err && err.message);
    out = error(500, 'server_error', 'Something went wrong. Please try again.');
  }
  res.setHeader('Cache-Control', cacheFor(req.method, out.status));
  res.status(out.status).json(out.body);
}

module.exports = { PLACES, PER_NETWORK, LABEL, RELEASES, readEdition, places, cacheFor, handler };
