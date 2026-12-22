'use strict';

// Ask's totals, for Charles's private dashboard (charleswest.dev) and nobody else:
//
//   GET /api/ask/stats?from=2026-12-22
//     { places: { state: "open", of: 50, left: 33 },   as GET /api/ask/places gives them; null if it can't
//       computers: { counted: 14, of: 75 },            computers counted for free questions (ASK_FREE_COMPUTERS)
//       days: { "2026-12-22": { free_questions, key_questions, free_spend, key_spend }, … } }
//
// Each day from `from` through today, MAX_DAYS at most, as ask.js counts them: UTC days, spend in millionths of a
// dollar. Totals only: never a computer's id, a key, a network or anything about one question.
//
// Who may ask: the dashboard signs each request with its own private key, which only it has, and this checks the
// signature with the public half below. So there's no secret here, in Vercel or in this repo, to keep or to leak.
//   Authorization: Bearer <now, in seconds>.<Ed25519 signature, base64url>
// over STATS_CONTEXT, those seconds and `from`, a line each. It's good for a few minutes, for that `from`. Any
// other request gets a 401, before anything is read.
//
// To connect a dashboard, or change its key: run `node connect-ask.mjs` in charleswest-dev. It makes the key pair,
// gives the private half to the dashboard and prints the public half, which goes in STATS_PUBLIC_KEYS.

const crypto = require('node:crypto');
const { K, hashOf, storeFrom, settings, publicKeyObject, today, error } = require('./ask');
const { places } = require('./ask-places');

/** The public half of each key that may read the totals. */
const STATS_PUBLIC_KEYS = ['fkofS44QOlguxYIGbXWxGDKJZ5pwM0pr2GjoqEe8RmY'];

const STATS_CONTEXT = 'openextract-ask stats v1';
/** How far off a request's time may be (seconds). */
const FRESH_SECONDS = 300;
/** Days in one answer, so one request never asks much of the store: the dashboard keeps the days it has read. */
const MAX_DAYS = 31;
const FIELDS = ['free_questions', 'key_questions', 'free_spend', 'key_spend'];

/** What the dashboard signs. */
function statsMessage(seconds, from) {
  return Buffer.from(`${STATS_CONTEXT}\n${seconds}\n${from}`, 'utf8');
}

/** Whether one of ``keys`` signed this request, just now. */
function signed(headers, from, now, keys) {
  const m = /^Bearer (\d{10})\.([A-Za-z0-9_-]{86})$/.exec(String(headers?.authorization || ''));
  if (!m || Math.abs(now / 1000 - Number(m[1])) > FRESH_SECONDS) return false;
  const signature = Buffer.from(m[2], 'base64url');
  return keys.some(key => crypto.verify(null, statsMessage(m[1], from), publicKeyObject(key), signature));
}

/** The days to read: ``from`` through today, MAX_DAYS at most. None if ``from`` isn't a day, or is after today. */
function daysFrom(from, now) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(from) ? Date.parse(`${from}T00:00:00Z`) : NaN;
  if (Number.isNaN(start) || today(start) !== from) return [];
  const days = [];
  for (let at = start; at <= now && days.length < MAX_DAYS; at += 86400_000) days.push(today(at));
  return days;
}

/** GET /api/ask/stats. ``deps`` is for the tests. */
async function stats(req, env, deps = {}) {
  if (req.method !== 'GET') return error(405, 'bad_request', 'Use GET.');
  const now = deps.now ?? Date.now();
  const from = String(req.query?.from ?? '');
  if (!signed(req.headers, from, now, deps.publicKeys || STATS_PUBLIC_KEYS)) {
    return error(401, 'unauthorized', 'Only OpenExtract’s own dashboard can read this.');
  }
  const days = daysFrom(from, now);
  if (!days.length) return error(400, 'bad_request', 'from must be a day, today or before.');
  const store = deps.store || storeFrom(env, deps.fetchFn || fetch);
  if (!store) return error(503, 'unavailable', 'Ask’s counts aren’t set up.');
  const [left, [computers, ...totals]] = await Promise.all([
    places({ method: 'GET', headers: {} }, env, { ...deps, store }),
    store.run([['GET', K.computerCount], ...days.map(day => ['HGETALL', K.day(day)])]),
  ]);
  const count = value => Math.max(0, Number(value) || 0);
  return {
    status: 200,
    body: {
      places: left.status === 200 ? left.body : null,
      computers: { counted: count(computers), of: settings(env).ASK_FREE_COMPUTERS },
      days: Object.fromEntries(days.map((day, i) => {
        const h = hashOf(totals[i]);
        return [day, Object.fromEntries(FIELDS.map(f => [f, count(h[f])]))];
      })),
    },
  };
}

module.exports = { STATS_PUBLIC_KEYS, STATS_CONTEXT, FRESH_SECONDS, MAX_DAYS, statsMessage, stats };
