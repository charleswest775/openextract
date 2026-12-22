'use strict';

// Ask's relay. OpenExtract's Ask panel (electron/ask.ts) asks Claude through here, so the app holds no API
// key and needs no Claude account, and OpenExtract can give each computer a few free questions and sell more.
// The app's copy of OpenExtract AI's tools (the ask server) reads the backup on the person's computer; only
// the question, and the parts of the backup Claude reads to answer it, pass through here on their way to
// Anthropic. None of that is kept.
//
// Three endpoints (api/ask/*.js are thin wrappers around these):
//   POST /api/ask/status        how many questions this computer, and the keys it has, have left; also takes
//                               back a question that Claude never answered (see below)
//   POST /api/ask/question      starts a question: checks it may be asked (free, or on a key) and holds one
//                               for it, then returns its pass (for the Claude calls below) and a token for the
//                               ask server: a short-lived note, signed with the store's key, that lets the
//                               app's ask server answer for this one iPhone. Without one it answers nothing.
//   POST /api/ask/v1/messages   the Claude Messages API, for that question's turns: the app's Claude SDK has
//                               /api/ask as its base URL and the pass as its token. The model, effort and
//                               limits are the relay's; the system prompt and tools must be ones that
//                               OpenExtract's released apps send (ask-allowed.json), so the relay can't be
//                               used as a Claude of anyone's choosing.
//
// A question is held (taken from the computer's free questions, or its key's) when it starts, so two at once
// can't both have the last one. If Claude never starts answering it (the app couldn't reach Claude, or Claude
// was busy), the app sends its pass back with its next status call and gets the question back.
//
// This code is public, so nothing here counts on the app being ours or honest. A question is answered one
// Claude call at a time, its call and a guess at its cost are counted before Claude is asked, and it can't be
// given back while Claude is answering. What's left is what the Claude accounts below can spend.
//
// Who pays: free questions and questions on a key can be billed to different Claude accounts, so free ones
// can never use up what people have paid for (see apiKeys and Setup).
//
// The rules (Charles, 2026-12-21): only the number of questions is limited, with no limit by the day.
// Each is a Vercel setting, so it can change without a release:
//   ASK_FREE_QUESTIONS      3     free questions per computer (the app makes the computer's random id)
//   ASK_KEY_QUESTIONS       30    Ask questions with each $29 key for an iPhone (also with a week key while
//                                 it lasts, and a friends-and-family key); after that, another key
//   ASK_DEV_KEY_QUESTIONS   300   with one of Charles's development keys
//   ASK_KEY_MONTHS          12    how long a bought key's questions are good for (keys bought before TERM_FROM
//                                 have no last day: the page they were bought on gave none). 0 for no limit
//   ASK_CLOSES              the last day Ask answers, as 2027-06-30, once it's going to close. From when it's
//                                 set, free questions and the buy page's sales stop, the app and that page say
//                                 when, and questions on a key go on until then. Give people 90 days if
//                                 possible: /ai/buy says so, and that what they haven't used is refunded (by
//                                 hand, in Stripe, where the payment link also has to be turned off)
// And the relay's own limits, also settings:
//   ASK_FREE_QUESTION_CAP   0.75  dollars one free question may cost; ASK_KEY_QUESTION_CAP 1.50 one on a key
//   ASK_FREE_TURNS 25, ASK_KEY_TURNS 40   Claude calls in one question
//   ASK_FREE_TURN_TOKENS 150000, ASK_KEY_TURN_TOKENS 500000   how much one Claude call may read, about
//   ASK_MODEL claude-opus-5-5, ASK_EFFORT medium
//
// Setup (Vercel project settings → Environment Variables):
//   ANTHROPIC_API_KEY       the Claude API key free questions are billed to, in its own Console workspace.
//                           Set a monthly spend limit on that workspace: nothing here limits what free
//                           questions spend in all, only what each may cost
//   ANTHROPIC_API_KEY_PAID  the one questions on a key are billed to. It must be in a different Claude Console
//                           organization: workspaces in one organization share its credits and its limit, so
//                           a second workspace alone wouldn't keep free questions from using up both. Turn on
//                           auto-reload there, and set no low spend limit. Without it, ANTHROPIC_API_KEY pays
//   ANTHROPIC_API_KEY_PAID_BACKUP   optional: one more for questions on a key, tried when the paid account
//                           can't pay (a declined card, say). Not in the free questions' workspace
//   GITHUB_FEEDBACK_TOKEN   which /api/feedback already has: files an issue, once a day, when an account
//                           can't pay
//   AI_KEY_SIGNING_SEED     the store's signing seed, which /api/ai-key already has: it signs the tokens
//   UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or the KV_REST_API_URL and KV_REST_API_TOKEN that
//                           Vercel's Upstash integration makes): where the counts are kept
// Without them every endpoint says Ask isn't available right now (503).
//
// What's kept, in Redis: per computer id, its free questions used; per key (by a hash of it), its questions
// used (for as long as it gives any); per question, for two hours, its cost so far and turns; per day (UTC), free and paid spend, questions
// and turns (for the dashboard to read later; they limit nothing); per network, its rate-limit counts and
// free questions that day, under a keyed hash of its address that changes every day. Never a question, an
// answer or anything from a backup.

const crypto = require('node:crypto');
const aiKey = require('./ai-key');
const ALLOWED = require('./ask-allowed.json');

// ── Settings ─────────────────────────────────────────────────────────────────

const DEFAULTS = {
  ASK_FREE_QUESTIONS: 3,
  ASK_KEY_QUESTIONS: 30,
  ASK_DEV_KEY_QUESTIONS: 300,
  ASK_KEY_MONTHS: 12,
  ASK_FREE_QUESTION_CAP: 0.75,
  ASK_KEY_QUESTION_CAP: 1.5,
  ASK_FREE_TURNS: 25,
  ASK_KEY_TURNS: 40,
  ASK_FREE_TURN_TOKENS: 150_000,
  ASK_KEY_TURN_TOKENS: 500_000,
};

const MODEL = 'claude-opus-5-5';
const EFFORT = 'medium';
const MAX_TOKENS = 16000;
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_BETAS = 'server-side-fallback-2026-07-01';
const KEY_PRICE = '$29';
const BUY_URL = 'https://www.openextract.app/ai/buy';
/** Keys bought from this day on (UTC) are good for ASK_KEY_MONTHS. It must not be before the day /ai/buy started
 *  saying so. */
const TERM_FROM = '2027-01-01';

/** How long a question may go on (its pass ends then), and how long its token lets the ask server answer:
 *  longer, so a computer whose clock is a little off still works. A token only ever covers one iPhone. */
const QUESTION_SECONDS = 30 * 60;
const TOKEN_SECONDS = 90 * 60;

/** Rate limits: [requests, per this many seconds]. */
const RATE = {
  status: [60, 600],
  question: [30, 600],
  questionPerComputer: [20, 600],
  turn: [400, 600],
};
/** Free questions one network may have in a day (a few computers' worth), so that making up computer ids
 *  doesn't give one person free questions without end. */
const FREE_PER_NETWORK = 9;
/** Questions one network may stop before Claude's first word and still get back, in a day: Claude may already
 *  have been paid to read them. */
const STOPPED_PER_NETWORK = 5;
/** How long one Claude call may hold its question: a little longer than Vercel lets it run (vercel.json). */
const BUSY_SECONDS = 330;

/** Where Anthropic doesn't offer Claude, so its terms don't let Ask answer there either: the countries missing
 *  from platform.claude.com/docs/en/api/supported-regions (read 2026-12-22), and the parts of Ukraine it leaves
 *  out (Crimea, Sevastopol, Donetsk and Luhansk, as ISO 3166-2 has them). */
const NOT_OFFERED = new Set(['AF', 'BY', 'CD', 'CF', 'CN', 'CU', 'ER', 'ET', 'HK', 'IR', 'KP', 'LY', 'ML', 'MM', 'MO', 'NI', 'RU',
  'SD', 'SO', 'SS', 'SY', 'VE', 'XK', 'YE']);
const NOT_OFFERED_UKRAINE = new Set(['43', '40', '14', '09']);

/** Dollars per million tokens: input, output, cache write (5 minutes), cache read. A model not listed (a
 *  server-side fallback to a newer one) is counted at the dearest. As in electron/ask.ts. */
const PRICES = {
  'claude-opus-5-5': [4, 20, 5, 0.2],
  'claude-opus-5': [5, 25, 6.25, 0.5],
  'claude-opus-4-8': [5, 25, 6.25, 0.5],
  'claude-sonnet-5-5': [2, 10, 2.5, 0.1],
};
const DEAREST = [5, 25, 6.25, 0.5];

/** Who may sign a key: Charles (friends-and-family and development keys, made by hand) and the store (keys
 *  for one iPhone, which /api/ai-key makes). As the add-on's PUBLIC_KEYS. */
const HAND_PUBLIC_KEYS = ['YMW_LB6oQrP1C1u9H8m8mMOYsldQjwLn_nAvHcrUnI8'];
const ANY_PHONE_KINDS = new Set(['friends', 'dev']);

const TOKEN_PREFIX = 'OEAT1-';
/** Signed before a token's payload, so a token can never pass for an OEAI1- key, nor a key for a token. */
const TOKEN_CONTEXT = Buffer.from('openextract-ask token v1\n', 'utf8');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const MICRO = 1_000_000;

function number(env, name) {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULTS[name];
}

function settings(env) {
  const s = {};
  for (const name of Object.keys(DEFAULTS)) s[name] = number(env, name);
  s.model = String(env.ASK_MODEL || MODEL);
  s.effort = String(env.ASK_EFFORT || EFFORT);
  s.apiUrl = String(env.ASK_API_URL || API_URL);
  const closes = String(env.ASK_CLOSES || '').trim();
  s.closes = isDay(closes) ? closes : null;
  if (closes && !s.closes) console.error('[ask] ASK_CLOSES isn’t a day like 2027-06-30, so nothing is closing');
  return s;
}

// ── Small things ─────────────────────────────────────────────────────────────

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) throw new Error('not base64url');
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** JSON with object keys sorted: the same text for the same value, however it was written. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** A tool as Claude gets it, from the ask server's MCP listing: what electron/ask.ts sends. */
function toolForClaude(tool) {
  return { name: tool.name, description: tool.description || '', input_schema: tool.inputSchema || { type: 'object' } };
}

/** The hash ask-allowed.json keeps for one tool as the app sends it. */
function toolHash(tool) {
  return sha256(canonical(tool));
}

function today(now) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Whether this is a real day, as 2027-06-30. */
function isDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const at = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(at) && today(at) === text;
}

/** Whether ``day`` is over everywhere: a last day lasts until midnight wherever the person is. */
function isOver(day, now) {
  return today(now - 12 * 3600_000) > day;
}

/** The same day of the month, ``months`` later (the month's last day where there's no such day). */
function monthsAfter(day, months) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return today(Date.UTC(y, m - 1 + months, Math.min(d, last)));
}

/** "June 30, 2027". */
function dayWords(day) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });
}

function micros(value) {
  return Math.round(value * MICRO);
}

/** "3 free questions", "1 free question". */
function questions(n, what = 'question') {
  return `${n} ${what}${n === 1 ? '' : 's'}`;
}

function publicKeyObject(b64) {
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, unb64url(b64)]), format: 'der', type: 'spki' });
}

function privateKey(seed) {
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

// ── Keys (the same checks as the add-on's access.parse_key) ──────────────────

const KEY_PROBLEMS = {
  notKey: 'That isn’t an OpenExtract AI key: those start with OEAI1-.',
  damaged: 'That key is incomplete or has a typo in it. Copy the whole key again, exactly as it was sent.',
  notGenuine: 'That key doesn’t check out. Copy the whole key again, exactly as it was sent.',
  unreadable: 'That key can’t be read by this version of OpenExtract. Update OpenExtract, then try it again.',
};

const QUOTES = /^["'`“”‘’«».,;:]+|["'`“”‘’«».,;:]+$/g;

/** A key as pasted: spaces taken out, and quotes or words around it ("Here is my key: OEAI1-…"). */
function cleanKey(text) {
  const key = String(text ?? '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, '').replace(QUOTES, '');
  const start = key.toUpperCase().indexOf(aiKey.KEY_PREFIX);
  return start > 0 ? key.slice(start).replace(QUOTES, '') : key;
}

/**
 * What a key says, if it's good: signed by one of ``handKeys`` or ``storeKeys``, version 1, and ``date``
 * (UTC) on or before its last day. { key } or { problem }, in words for the person.
 */
function readKey(text, { handKeys, storeKeys, date }) {
  const key = cleanKey(text);
  if (!key.toUpperCase().startsWith(aiKey.KEY_PREFIX)) return { problem: KEY_PROBLEMS.notKey };
  let raw;
  try {
    raw = unb64url(key.slice(aiKey.KEY_PREFIX.length));
  } catch {
    return { problem: KEY_PROBLEMS.damaged };
  }
  if (raw.length < 66) return { problem: KEY_PROBLEMS.damaged };
  const payload = raw.subarray(0, raw.length - 64);
  const signature = raw.subarray(raw.length - 64);
  const signer = [...storeKeys, ...handKeys].find((k) => {
    try {
      return crypto.verify(null, payload, publicKeyObject(k), signature);
    } catch {
      return false;
    }
  });
  if (!signer) return { problem: KEY_PROBLEMS.notGenuine };
  let fields;
  try {
    fields = JSON.parse(payload.toString('utf8'));
  } catch {
    return { problem: KEY_PROBLEMS.unreadable };
  }
  if (!fields || typeof fields !== 'object' || fields.v !== 1) return { problem: KEY_PROBLEMS.unreadable };
  const field = name => (typeof fields[name] === 'string' && fields[name].trim() ? fields[name] : null);
  const [name, kind, issued, id] = ['n', 'k', 'i', 'id'].map(field);
  if (!name || !kind || !issued || !id) return { problem: KEY_PROBLEMS.unreadable };
  const phone = fields.p ?? null;
  if (phone !== null && (typeof phone !== 'string' || aiKey.cleanCode(phone) !== phone)) return { problem: KEY_PROBLEMS.unreadable };
  // A key for any iPhone is one of Charles's; the store only makes keys for one
  if (phone === null && (!ANY_PHONE_KINDS.has(kind) || storeKeys.includes(signer))) return { problem: KEY_PROBLEMS.unreadable };
  const until = fields.e ?? null;
  if (until !== null && (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until))) return { problem: KEY_PROBLEMS.unreadable };
  if (until !== null && date > until) {
    return { problem: `That key, for ${name}, has ended: its last day was ${until}.` };
  }
  return { key: { name, kind, issued, until, id, phone, hash: sha256(payload).slice(0, 32) } };
}

// ── The store: Upstash Redis's REST API (or the stand-in the tests and scripts/ask-relay-local.mjs use) ──

function storeFrom(env, fetchFn) {
  const url = String(env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return {
    /** Runs Redis commands in one round trip and returns their results (an error in any of them throws). */
    async run(commands) {
      const res = await fetchFn(`${url}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(commands.map(c => c.map(String))),
      });
      if (!res.ok) throw new Error(`the store answered ${res.status}`);
      const out = await res.json();
      return out.map((r) => {
        if (r && r.error) throw new Error(`the store: ${r.error}`);
        return r ? r.result : null;
      });
    },
  };
}

/** A Redis hash as HGETALL gives it over REST ([field, value, …]) as an object. */
function hashOf(list) {
  const out = {};
  if (Array.isArray(list)) for (let i = 0; i + 1 < list.length; i += 2) out[list[i]] = list[i + 1];
  else if (list && typeof list === 'object') Object.assign(out, list);
  return out;
}

const K = {
  free: install => `ask:free:${install}`,
  key: hash => `ask:key:${hash}`,
  question: id => `ask:q:${id}`,
  busy: id => `ask:busy:${id}`,
  told: (what, date) => `ask:told:${what}:${date}`,
  day: date => `ask:day:${date}`,
  network: (net, date) => `ask:net:${net}:${date}`,
  rate: (what, who, window) => `ask:rl:${what}:${who}:${window}`,
};
/** How long a computer's count and a day's totals are kept, and a key's at least (seconds). */
const KEEP_COUNTS = 400 * 86400;
const KEEP_QUESTION = 2 * 3600;
const KEEP_NETWORK = 2 * 86400;

/** Counts one more ``what`` for ``who`` in this window. False once there are too many. */
async function rateOk(store, what, who, [limit, seconds], now) {
  const window = Math.floor(now / 1000 / seconds);
  const key = K.rate(what, who, window);
  const [count] = await store.run([['INCR', key], ['EXPIRE', key, seconds + 60]]);
  return Number(count) <= limit;
}

/** An address as rate limits see it: IPv4 whole, IPv6 by its first half (one home or phone has the rest to
 *  itself, more addresses than could ever be counted). */
function networkPart(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    while (groups.length + end.length < 8) groups.push('0');
  }
  return groups.slice(0, 4).map(g => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':');
}

/** The network a request came from, as a keyed hash that changes every day: enough to rate-limit it,
 *  nothing to find it by. */
function networkOf(headers, seed, date) {
  const forwarded = String(headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || String(headers?.['x-real-ip'] || '') || 'unknown';
  return crypto.createHmac('sha256', seed).update(`openextract-ask network ${date} ${networkPart(ip)}`).digest('hex').slice(0, 24);
}

// ── What a computer and its keys may ask ─────────────────────────────────────

const ID_PATTERN = /^[0-9a-f]{32}$/;
const PASS_PATTERN = /^[A-Za-z0-9_-]{40,100}$/;
const UPDATE = 'Please update OpenExtract and try again.';

function error(status, type, message, extra = {}) {
  return { status, body: { error: { type, message }, ...extra } };
}

const NOT_SET_UP = error(503, 'unavailable', 'Ask isn’t available right now. Please try again later.');

/** The Claude API keys that may pay for a question, in the order they're tried. A free question has only its
 *  own; one on a key has the paid account's, its backup's, and the free one's last. */
function apiKeys(env, kind) {
  const names = kind === 'free' ? ['ANTHROPIC_API_KEY']
    : ['ANTHROPIC_API_KEY_PAID', 'ANTHROPIC_API_KEY_PAID_BACKUP', 'ANTHROPIC_API_KEY'];
  return [...new Set(names.map(name => String(env[name] || '').trim()).filter(Boolean))];
}

function setUp(env) {
  const seed = aiKey.seedFrom(env.AI_KEY_SIGNING_SEED);
  return seed && apiKeys(env, 'key').length ? seed : null;
}

const CANT_PAY = 'Ask isn’t available right now, so this question won’t be counted. Please try again later.';
const FREE_CANT_PAY = 'Free questions aren’t available right now, so this one won’t be counted. Questions on a key still work.';

/** In words, why a question of this kind can't be paid for now. */
function cantPayWords(env, kind) {
  return kind === 'free' && apiKeys(env, 'key').length > apiKeys(env, 'free').length ? FREE_CANT_PAY : CANT_PAY;
}

/** An error for a request from somewhere Claude isn't offered, or null. Vercel says where, from the address. */
function notOffered(headers) {
  const country = String(headers?.['x-vercel-ip-country'] || '').toUpperCase();
  const region = String(headers?.['x-vercel-ip-country-region'] || '').toUpperCase();
  if (!NOT_OFFERED.has(country) && !(country === 'UA' && NOT_OFFERED_UKRAINE.has(region))) return null;
  return error(451, 'not_offered', 'Ask isn’t available where you are: Anthropic, whose AI answers it, doesn’t offer it there. Everything else in OpenExtract works as usual.');
}

/** The request's computer id, phone code and keys, or an error to send. */
function readAsk(body) {
  if (!body || typeof body !== 'object') return { fail: error(400, 'bad_request', UPDATE) };
  const install = String(body.install || '');
  if (!ID_PATTERN.test(install)) return { fail: error(400, 'bad_request', UPDATE) };
  const phone = body.phone == null || body.phone === '' ? null : aiKey.cleanCode(body.phone);
  if (body.phone && !phone) return { fail: error(400, 'bad_request', UPDATE) };
  const keys = Array.isArray(body.keys) ? body.keys.filter(k => typeof k === 'string' && k.length < 2000).slice(0, 8) : [];
  const unanswered = typeof body.unanswered === 'string' && PASS_PATTERN.test(body.unanswered) ? body.unanswered : null;
  return { install, phone, keys, unanswered };
}

/** A key's last day for questions in Ask, or null. Past it, a bought key still works in AI apps. */
function lastDay(k, s) {
  if (k.until || k.kind !== 'phone' || k.issued < TERM_FROM || !s.ASK_KEY_MONTHS) return k.until;
  return monthsAfter(k.issued, s.ASK_KEY_MONTHS);
}

/** Keys people paid for, whose unused questions are refunded if Ask closes. */
const BOUGHT_KINDS = new Set(['phone', 'week']);

/**
 * Where this computer and these keys stand: free questions left, each key's questions left, and which a
 * new question would use: next is "key", "free" or null, and why says why not ("key_used", "key_ended" or
 * "free_used"; "closing" or "closed" when Ask is; a question refused for its network's count says
 * "free_network").
 */
async function standing(store, s, seed, { install, phone, keys }, now, handKeys) {
  const date = today(now);
  const storeKeys = [aiKey.publicKeyOf(seed)];
  const shown = [];
  const good = [];
  for (const text of keys) {
    const r = readKey(text, { handKeys, storeKeys, date });
    if (!r.key) {
      shown.push({ problem: r.problem });
      continue;
    }
    const k = r.key;
    if (k.phone !== null && k.phone !== phone) {
      shown.push({ id: k.id, phone: aiKey.showCode(k.phone),
        problem: 'That key is for another iPhone. Each iPhone needs its own key.' });
      continue;
    }
    if (!good.some(g => g.hash === k.hash)) good.push(k);
  }
  const [freeUsedRaw, ...keyUsed] = await store.run([
    ['GET', K.free(install)], ...good.map(k => ['HGET', K.key(k.hash), 'used']),
  ]);
  const freeUsed = Math.max(0, Number(freeUsedRaw) || 0);
  const free = { left: Math.max(0, s.ASK_FREE_QUESTIONS - freeUsed), of: s.ASK_FREE_QUESTIONS };
  const withLeft = good.map((k, i) => {
    const of = k.kind === 'dev' ? s.ASK_DEV_KEY_QUESTIONS : s.ASK_KEY_QUESTIONS;
    const unused = Math.max(0, of - (Number(keyUsed[i]) || 0));
    const last = lastDay(k, s);
    const left = last && isOver(last, now) ? 0 : unused;
    shown.push({ id: k.id, kind: k.kind, name: k.name, phone: k.phone && aiKey.showCode(k.phone), until: k.until, last_day: last, left, of });
    return { ...k, last, unused, left, of };
  });
  // The one that ends soonest first
  const usable = withLeft.filter(k => k.left > 0).sort((a, b) => (a.last || '9999').localeCompare(b.last || '9999'));
  const ended = withLeft.find(k => k.unused > 0 && !k.left);
  let next = null;
  let why = null;
  if (s.closes && isOver(s.closes, now)) why = 'closed';
  else if (usable.length) next = 'key';
  else if (s.closes) why = 'closing';
  else if (free.left > 0) next = 'free';
  else if (ended) why = 'key_ended';
  else why = withLeft.length ? 'key_used' : 'free_used';
  return { free, keys: shown, next, why, usable, ended: ended?.last ?? null, refund: usable.some(k => BOUGHT_KINDS.has(k.kind)),
    buy: phone ? `${BUY_URL}?phone=${aiKey.showCode(phone)}` : BUY_URL };
}

/** In words, why no question can be asked now. */
function whyWords(why, s, st) {
  switch (why) {
    case 'closed':
      return `Ask closed on ${dayWords(s.closes)}. ${st.refund ? 'The questions left on this iPhone’s key will be refunded. ' : ''}Everything else in OpenExtract works as before.`;
    case 'closing':
      return `Ask closes on ${dayWords(s.closes)}, so there are no more free questions or new keys. Everything else in OpenExtract stays as it is.`;
    case 'key_ended':
      return `The questions on this iPhone’s key were good until ${dayWords(st.ended)}. Another key for this iPhone (${KEY_PRICE}) gives ${s.ASK_KEY_QUESTIONS} more.`;
    case 'key_used':
      return `This iPhone’s key has used its ${questions(s.ASK_KEY_QUESTIONS)}. Another key for this iPhone (${KEY_PRICE}) gives ${s.ASK_KEY_QUESTIONS} more.`;
    case 'free_network':
      return `No more free questions can be asked from this internet connection right now. A key for this iPhone (${KEY_PRICE}) gives ${questions(s.ASK_KEY_QUESTIONS)}.`;
    default:
      return `The ${questions(s.ASK_FREE_QUESTIONS, 'free question')} on this computer have been used. A key for this iPhone (${KEY_PRICE}) gives ${questions(s.ASK_KEY_QUESTIONS)}.`;
  }
}

/** What someone who can still ask should know before they do, or null: that Ask is closing. */
function noticeWords(st, s) {
  if (!s.closes || !st.next) return null;
  return `Ask closes on ${dayWords(s.closes)}. You can use the questions left on this iPhone’s key until then${st.refund ? ', and any you haven’t used will be refunded' : ''}.`;
}

function publicStanding(st, s) {
  return { free: st.free, keys: st.keys, next: st.next, why: st.why, message: st.next ? null : whyWords(st.why, s, st),
    notice: noticeWords(st, s), closes: s.closes, buy: st.buy, price: KEY_PRICE, key_questions: s.ASK_KEY_QUESTIONS };
}

/** Holds a question for one Claude call, or for giving it back: never two at once. */
async function hold(store, id, tries = 1) {
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((resolve) => { setTimeout(resolve, 250); });
    const [held] = await store.run([['SET', K.busy(id), 1, 'NX', 'EX', BUSY_SECONDS]]);
    if (held === 'OK') return true;
  }
  return false;
}

async function letGo(store, id) {
  try {
    await store.run([['DEL', K.busy(id)]]);
  } catch (err) {
    console.error('[ask] couldn’t let go of a question:', err && err.message);
  }
}

/** Gives back a question Claude never answered: once, only to the computer that asked it, and not while
 *  Claude is answering it. */
async function giveBack(store, secret, install, now) {
  const id = sha256(secret);
  const read = async () => {
    const [raw] = await store.run([['HGETALL', K.question(id)]]);
    const q = hashOf(raw);
    return q.kind && !q.answered && q.install === install ? q : null;
  };
  // A call that was just stopped lets go in a moment
  if (!(await read()) || !(await hold(store, id, 7))) return false;
  try {
    const q = await read();
    if (!q) return false;
    if (q.stopped && !(await rateOk(store, 'stopped', q.net, [STOPPED_PER_NETWORK, 86400], now))) return false;
    const [gone] = await store.run([['DEL', K.question(id)]]);
    if (Number(gone) !== 1) return false;
    await store.run(q.kind === 'free'
      ? [['DECR', K.free(q.install)], ['DECR', K.network(q.net, q.date)]]
      : [['HINCRBY', K.key(q.key), 'used', -1]]);
    return true;
  } finally {
    await letGo(store, id);
  }
}

/** POST /api/ask/status: where this computer and its keys stand. GET: only whether Ask is closing, for /ai/buy. */
async function status(req, env, deps = {}) {
  if (req.method === 'GET') {
    const { closes } = settings(env);
    return { status: 200, body: { closes, words: closes && dayWords(closes) } };
  }
  if (req.method !== 'POST') return error(405, 'bad_request', 'Use POST.');
  const seed = setUp(env);
  const store = deps.store || storeFrom(env, deps.fetchFn || fetch);
  if (!seed || !store) return NOT_SET_UP;
  const place = notOffered(req.headers);
  if (place) return place;
  const ask = readAsk(req.body);
  if (ask.fail) return ask.fail;
  const now = deps.now ?? Date.now();
  const s = settings(env);
  if (!(await rateOk(store, 'status', networkOf(req.headers, seed, today(now)), RATE.status, now))) {
    return error(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
  }
  const gaveBack = ask.unanswered ? await giveBack(store, ask.unanswered, ask.install, now) : false;
  const st = await standing(store, s, seed, ask, now, deps.handKeys || HAND_PUBLIC_KEYS);
  return { status: 200, body: { ...publicStanding(st, s), gave_back: gaveBack } };
}

// ── Questions and tokens ─────────────────────────────────────────────────────

/** The ask server's token: OEAT1- and base64url of the payload and its Ed25519 signature (made over
 *  TOKEN_CONTEXT and the payload). The payload is compact JSON in this order: {"v":1,"k":"ask","p":phone
 *  code,"e":the second it ends (Unix time),"q":the question's id}. The add-on's ask_server.py checks it. */
function makeToken(seed, { phone, expires, question }) {
  const payload = Buffer.from(JSON.stringify({ v: 1, k: 'ask', p: phone, e: expires, q: question }), 'utf8');
  const signature = crypto.sign(null, Buffer.concat([TOKEN_CONTEXT, payload]), privateKey(seed));
  return TOKEN_PREFIX + b64url(Buffer.concat([payload, signature]));
}

/** Holds one free question for this computer, if it and its network have one: true, or why not. */
async function holdFree(store, s, install, net, date) {
  const [used, , fromNetwork] = await store.run([
    ['INCR', K.free(install)], ['EXPIRE', K.free(install), KEEP_COUNTS],
    ['INCR', K.network(net, date)], ['EXPIRE', K.network(net, date), KEEP_NETWORK],
  ]);
  if (Number(used) <= s.ASK_FREE_QUESTIONS && Number(fromNetwork) <= FREE_PER_NETWORK) return true;
  await store.run([['DECR', K.free(install)], ['DECR', K.network(net, date)]]);
  return Number(used) <= s.ASK_FREE_QUESTIONS ? 'free_network' : 'free_used';
}

/** How long a key's count is kept: past its last day, or for good if it has none. A count forgotten sooner would
 *  give the key all its questions again. */
function keepKey(at, k, now) {
  if (!k.last) return ['PERSIST', at];
  const toLastDay = Math.ceil((Date.parse(`${k.last}T00:00:00Z`) - now) / 1000);
  return ['EXPIRE', at, Math.max(KEEP_COUNTS, toLastDay + 60 * 86400)];
}

/** Holds one question on the first of these keys that has one left. */
async function holdKey(store, keys, now) {
  for (const k of keys) {
    const at = K.key(k.hash);
    const [used] = await store.run([
      ['HINCRBY', at, 'used', 1], ['HSET', at, 'id', k.id, 'kind', k.kind, 'phone', k.phone || ''], keepKey(at, k, now),
    ]);
    if (Number(used) <= k.of) return { ...k, left: k.of - Number(used) };
    await store.run([['HINCRBY', at, 'used', -1]]);
  }
  return null;
}

/** POST /api/ask/question: starts a question, if one may be asked. */
async function startQuestion(req, env, deps = {}) {
  if (req.method !== 'POST') return error(405, 'bad_request', 'Use POST.');
  const seed = setUp(env);
  const store = deps.store || storeFrom(env, deps.fetchFn || fetch);
  if (!seed || !store) return NOT_SET_UP;
  const place = notOffered(req.headers);
  if (place) return place;
  const ask = readAsk(req.body);
  if (ask.fail) return ask.fail;
  if (!ask.phone) return error(400, 'bad_request', UPDATE);
  const now = deps.now ?? Date.now();
  const s = settings(env);
  const date = today(now);
  const net = networkOf(req.headers, seed, date);
  if (!(await rateOk(store, 'question', net, RATE.question, now))
    || !(await rateOk(store, 'question-computer', ask.install, RATE.questionPerComputer, now))) {
    return error(429, 'rate_limited', 'Too many questions at once. Wait a minute and ask again.');
  }
  const st = await standing(store, s, seed, ask, now, deps.handKeys || HAND_PUBLIC_KEYS);
  if (st.next && !apiKeys(env, st.next).length) return error(503, 'unavailable', cantPayWords(env, st.next));
  let held = null;
  let why = st.why;
  if (st.next === 'key') {
    held = await holdKey(store, st.usable, now);
    if (!held) why = 'key_used';
  } else if (st.next === 'free') {
    const free = await holdFree(store, s, ask.install, net, date);
    if (free === true) held = 'free';
    else why = free;
  }
  if (!held) {
    return error(402, why, whyWords(why, s, st), { status: publicStanding({ ...st, next: null, why }, s) });
  }
  const isFree = held === 'free';
  const secret = b64url(crypto.randomBytes(32));
  const id = sha256(secret);
  const ends = Math.floor(now / 1000) + QUESTION_SECONDS;
  const record = {
    kind: isFree ? 'free' : 'key',
    key: isFree ? '' : held.hash,
    install: ask.install,
    phone: ask.phone,
    net,
    date,
    ends,
    cap: micros(isFree ? s.ASK_FREE_QUESTION_CAP : s.ASK_KEY_QUESTION_CAP),
    turns_max: isFree ? s.ASK_FREE_TURNS : s.ASK_KEY_TURNS,
    tokens_max: isFree ? s.ASK_FREE_TURN_TOKENS : s.ASK_KEY_TURN_TOKENS,
    spent: 0,
    turns: 0,
  };
  await store.run([['HSET', K.question(id), ...Object.entries(record).flat()], ['EXPIRE', K.question(id), KEEP_QUESTION]]);
  const token = makeToken(seed, { phone: ask.phone, expires: Math.floor(now / 1000) + TOKEN_SECONDS, question: id.slice(0, 16) });
  return {
    status: 200,
    body: {
      question: secret,
      token,
      kind: record.kind,
      // What's left with this one asked
      left: isFree ? { free: Math.max(0, st.free.left - 1) } : { key: held.left, key_id: held.id },
      ends,
    },
  };
}

// ── The Messages API, for one question ───────────────────────────────────────

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const CONTEXT_PATTERN = /^Today is [^\n]{8,120}\.\nThe open backup is of [^\n]{1,600}\.$/;
const OLD_APP = 'Please update OpenExtract: this version’s Ask can’t be answered any more.';

function apiError(status, type, message, retry = false) {
  return { status, body: { type: 'error', error: { type, message } }, retry };
}

/** The Messages API request to send for the app's, or an apiError. Only the conversation is the app's:
 *  the system prompt and tools must be OpenExtract's own, and the rest is the relay's. */
function upstreamRequest(body, s, { lastTurn, allowed = ALLOWED }) {
  if (!body || typeof body !== 'object') return apiError(400, 'invalid_request_error', 'The request was empty.');
  const { system, tools, messages } = body;
  if (!Array.isArray(system) || system.length !== 3 || !system.every(b => b && b.type === 'text' && typeof b.text === 'string')) {
    return apiError(400, 'invalid_request_error', OLD_APP);
  }
  const [instructions, prompt, context] = system.map(b => b.text);
  if (!allowed.instructions.includes(sha256(instructions)) || !allowed.prompts.includes(sha256(prompt))) {
    return apiError(400, 'invalid_request_error', OLD_APP);
  }
  if (context.length > 800 || !CONTEXT_PATTERN.test(context)) {
    return apiError(400, 'invalid_request_error', OLD_APP);
  }
  if (!Array.isArray(tools) || !tools.length || tools.length > 40
    || !tools.every(t => t && typeof t === 'object' && allowed.tools.includes(toolHash(t)))) {
    return apiError(400, 'invalid_request_error', OLD_APP);
  }
  const problem = checkMessages(messages);
  if (problem) return apiError(400, 'invalid_request_error', problem);
  const request = {
    model: s.model,
    max_tokens: MAX_TOKENS,
    system: [
      { type: 'text', text: instructions },
      { type: 'text', text: prompt, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: context },
    ],
    tools,
    messages,
    thinking: { type: 'adaptive' },
    output_config: { effort: s.effort },
    cache_control: { type: 'ephemeral' },
    fallbacks: 'default',
    stream: true,
  };
  // The question's last allowed turn: Claude answers from what it has found, with no more look-ups
  if (lastTurn) request.tool_choice = { type: 'none' };
  return { request };
}

/** About how many tokens a request has: its text at four bytes each, and a picture as Claude counts a large
 *  one. Only what checkMessages knows to be a picture, or Claude's own signature on its thinking (which it
 *  checks), is left out of the text. */
function tokensIn(request) {
  let pictures = 0;
  let bytes = 0;
  const count = (value) => { bytes += Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8'); };
  count(request.system);
  count(request.tools);
  for (const m of request.messages) {
    for (const block of m.content) {
      if (m.role === 'user' && block.type === 'tool_result') {
        for (const part of block.content) {
          if (part.type === 'image') pictures++;
          else count(part);
        }
      } else if (m.role === 'assistant' && block.type === 'thinking') {
        count(block.thinking);
      } else {
        count(block);
      }
    }
  }
  return Math.ceil(bytes / 4) + pictures * 1600;
}

/** What's wrong with the conversation the app sent, or null. It must look like Ask's: questions, Claude's
 *  turns as they came, and look-up results (text and pictures). */
function checkMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 1000) return 'The conversation was empty or too long.';
  const notAsk = 'The conversation isn’t one Ask sent.';
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const role = i % 2 === 0 ? 'user' : 'assistant';
    if (!m || m.role !== role || !Array.isArray(m.content) || !m.content.length || m.content.length > 100) return notAsk;
    for (const block of m.content) {
      if (!block || typeof block.type !== 'string') return notAsk;
      if (role === 'assistant') {
        if (['image', 'document', 'tool_result', 'search_result'].includes(block.type)) return notAsk;
        continue;
      }
      if (block.type === 'text') {
        if (typeof block.text !== 'string' || block.text.length > 8000) return 'That question is too long.';
      } else if (block.type === 'tool_result') {
        if (typeof block.tool_use_id !== 'string' || !Array.isArray(block.content)) return notAsk;
        for (const part of block.content) {
          if (part?.type === 'text') {
            if (typeof part.text !== 'string' || part.text.length > 400_000) return 'A look-up’s answer was too long.';
          } else if (part?.type === 'image') {
            const src = part.source;
            if (!src || src.type !== 'base64' || !IMAGE_TYPES.has(src.media_type) || typeof src.data !== 'string' || src.data.length > 2_000_000) {
              return 'A picture couldn’t be sent.';
            }
          } else {
            return notAsk;
          }
        }
      } else {
        return notAsk;
      }
    }
  }
  return null;
}

/** Reads Claude's stream as it passes, for what the turn cost. */
function meter() {
  const decoder = new TextDecoder();
  let buffer = '';
  const models = new Set();
  let usage = {};
  let written = 0;
  let stopped = false;
  const take = (raw) => {
    const data = raw.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
    if (!data) return;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === 'message_start') {
      if (event.message?.model) models.add(event.message.model);
      usage = { ...(event.message?.usage || {}) };
    } else if (event.type === 'message_delta' && event.usage) {
      for (const [k, v] of Object.entries(event.usage)) if (typeof v === 'number') usage[k] = v;
    } else if (event.type === 'content_block_start' && event.content_block?.type === 'fallback') {
      // A server-side fallback: the turn is billed at the models that ran
      for (const side of ['from', 'to']) if (event.content_block[side]?.model) models.add(event.content_block[side].model);
    } else if (event.type === 'content_block_delta') {
      const d = event.delta || {};
      written += String(d.text || d.thinking || d.partial_json || '').length;
    } else if (event.type === 'message_stop') {
      stopped = true;
    }
  };
  return {
    feed(chunk) {
      buffer += (typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
      let at;
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        take(buffer.slice(0, at));
        buffer = buffer.slice(at + 2);
      }
    },
    /** Whether Claude said what it had read: before that, there's no count to go by. */
    get counted() {
      return models.size > 0;
    },
    /** Dollars. An answer cut off before its last count is counted from what it had written. */
    cost(fallbackModel) {
      const rates = [...(models.size ? models : [fallbackModel])].map(m => PRICES[m] || DEAREST);
      const [inp, out, write, read] = rates.reduce((a, b) => (b[1] > a[1] ? b : a));
      const n = x => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
      const output = stopped ? n(usage.output_tokens) : Math.max(n(usage.output_tokens), Math.ceil(written / 3));
      return (n(usage.input_tokens) * inp + output * out + n(usage.cache_creation_input_tokens) * write
        + n(usage.cache_read_input_tokens) * read) / 1_000_000;
    },
  };
}

/** The question's pass, from the SDK's Authorization header. */
function passOf(headers) {
  const m = /^Bearer\s+(\S+)$/.exec(String(headers?.authorization || '').trim());
  return m && PASS_PATTERN.test(m[1]) ? m[1] : null;
}

const ENDED = apiError(401, 'openextract_question_ended', 'This question has ended. Ask it again.');

/** After Claude's first answer to a question: it counts (and can't be given back). */
async function answered(store, id, q) {
  const [first] = await store.run([['HSETNX', K.question(id), 'answered', 1], ['EXPIRE', K.question(id), KEEP_QUESTION]]);
  if (Number(first) !== 1) return;
  const day = K.day(q.date);
  await store.run([['HINCRBY', day, q.kind === 'free' ? 'free_questions' : 'key_questions', 1], ['EXPIRE', day, KEEP_COUNTS]]);
}

/** Undoes that, for a question no account can pay to finish: it can be given back. */
async function unanswer(store, id, q) {
  await store.run([['HDEL', K.question(id), 'answered'],
    ['HINCRBY', K.day(q.date), q.kind === 'free' ? 'free_questions' : 'key_questions', -1]]);
}

/** Before a turn: counts it, and a guess at its cost, on the question. A turn that then costs nothing is taken
 *  back with ``by`` -1. */
async function reserve(store, id, guess, by = 1) {
  await store.run([
    ['HINCRBY', K.question(id), 'spent', by * micros(guess)],
    ['HINCRBY', K.question(id), 'turns', by],
    ['EXPIRE', K.question(id), KEEP_QUESTION],
  ]);
}

/** After a turn: what it cost, on the question (in place of the guess) and on the day. */
async function charge(store, id, q, cost, guess) {
  const day = K.day(q.date);
  await store.run([
    ['HINCRBY', K.question(id), 'spent', micros(cost) - micros(guess)],
    ['EXPIRE', K.question(id), KEEP_QUESTION],
    ['HINCRBY', day, q.kind === 'free' ? 'free_spend' : 'key_spend', micros(cost)],
    ['HINCRBY', day, 'turns', 1],
    ['EXPIRE', day, KEEP_COUNTS],
  ]);
}

/** Whether Claude refused because of the account: its key, its credits or a spend limit. Another account can
 *  still answer. */
function accountCantPay(status, text) {
  if (status === 401 || status === 402 || status === 403) return true;
  return (status === 400 || status === 429) && /credit balance|API usage limits|enforced_spend_limit_reached/i.test(text);
}

const REPO = 'charleswest775/openextract-feedback';

/** Tells Charles, once a day, that an account can't pay: an issue where the app's reports go. It says nothing
 *  about who asked or what. */
async function tellCharles(store, env, fetchFn, what, status, text, now) {
  try {
    const [first] = await store.run([['SET', K.told(what, today(now)), 1, 'NX', 'EX', KEEP_NETWORK]]);
    if (first !== 'OK' || !env.GITHUB_FEEDBACK_TOKEN) return;
    const title = {
      free: 'Ask: free questions have stopped, their Claude account can’t pay',
      paid: 'Ask: the paid Claude account can’t pay, so paid questions are using a backup',
      all: 'Ask: PAID QUESTIONS HAVE STOPPED, no Claude account can pay for them',
    }[what];
    let said = '';
    try {
      said = String(JSON.parse(text)?.error?.message || '').slice(0, 300);
    } catch {
      said = '';
    }
    const res = await fetchFn(`https://api.github.com/repos/${env.FEEDBACK_REPO || REPO}/issues`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_FEEDBACK_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'openextract-ask',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title,
        body: `Claude's API answered ${status}: ${said || '(no message)'}\n\nAdd credits, or raise the limit, in that account's Claude Console. Filed by openextract.app's Ask relay, at most once a day.` }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error(`[ask] GitHub answered ${res.status} to the notice that an account can’t pay`);
  } catch (err) {
    console.error('[ask] couldn’t file the notice that an account can’t pay:', err && err.message);
  }
}

/** Claude's answer to a failed request, in a form the app can show: never anything about the relay's key. */
function upstreamFailure(status, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const message = String(body?.error?.message || '');
  if (status === 429 || status === 529 || status >= 500) {
    return { status, body: body || { type: 'error', error: { type: 'api_error', message: 'Claude is busy right now.' } }, retry: true };
  }
  console.error(`[ask] Claude refused a request (${status}): ${message.slice(0, 300)}`);
  return { status, body: body || { type: 'error', error: { type: 'api_error', message: 'Claude couldn’t answer.' } } };
}

/**
 * POST /api/ask/v1/messages. Streams Claude's answer straight through (server-sent events, as the API sends
 * them), and counts what it cost as it passes. ``res`` is Node's response, as Vercel gives it.
 */
async function relayMessages(req, res, env, deps = {}) {
  const send = (out) => {
    res.statusCode = out.status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    // The Claude SDK retries only what's worth retrying
    res.setHeader('x-should-retry', out.retry ? 'true' : 'false');
    res.end(JSON.stringify(out.body));
  };
  if (req.method !== 'POST') return send(apiError(405, 'invalid_request_error', 'Use POST.'));
  const seed = setUp(env);
  const fetchFn = deps.fetchFn || fetch;
  const store = deps.store || storeFrom(env, fetchFn);
  if (!seed || !store) return send(apiError(503, 'openextract_unavailable', 'Ask isn’t available right now. Please try again later.'));
  const now = deps.now ?? Date.now();
  const s = settings(env);
  const secret = passOf(req.headers);
  if (!secret) return send(ENDED);
  const id = sha256(secret);
  const read = async () => hashOf((await store.run([['HGETALL', K.question(id)]]))[0]);
  const asked = await read();
  if (!asked.kind) return send(ENDED);
  if (Number(asked.ends) * 1000 < now) {
    return send(apiError(401, 'openextract_question_ended', 'This question took too long and has ended. Ask it again.'));
  }
  if (!(await rateOk(store, 'turn', asked.net, RATE.turn, now))) {
    return send(apiError(429, 'rate_limit_error', 'Too many questions at once. Wait a minute and ask again.', true));
  }
  // One call at a time: only then do the question's limits hold
  if (!(await hold(store, id))) {
    return send(apiError(409, 'conflict_error', 'This question is still being answered.', true));
  }
  let out;
  try {
    out = await answerTurn({ req, res, env, store, fetchFn, now, s, id, q: await read(), allowed: deps.allowed });
  } finally {
    await letGo(store, id);
  }
  if (out) return send(out);
  if (res.headersSent && !res.writableEnded) res.end();
  return undefined;
}

/** One Claude call for a question that relayMessages holds: streams the answer to ``res``, or returns the
 *  apiError to send. */
async function answerTurn({ req, res, env, store, fetchFn, now, s, id, q, allowed }) {
  if (!q.kind) return ENDED; // given back a moment ago
  const turns = Number(q.turns) || 0;
  const spent = Number(q.spent) || 0;
  const cap = Number(q.cap) || 0;
  const turnsMax = Number(q.turns_max) || 0;
  if (turns >= turnsMax || spent >= cap) {
    return apiError(402, 'openextract_question_limit', 'This question reached its limit.');
  }
  const built = upstreamRequest(req.body, s, { lastTurn: turns + 1 >= turnsMax || spent >= cap * 0.8, allowed });
  if (!built.request) return built;
  const tokens = tokensIn(built.request);
  if (tokens > Number(q.tokens_max)) {
    return apiError(402, 'openextract_too_long', 'This conversation got too long for Ask to read again, so your next question starts a new one.');
  }
  const guess = (tokens * (PRICES[s.model] || DEAREST)[2]) / MICRO;
  await reserve(store, id, guess);

  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  const keys = apiKeys(env, q.kind);
  let upstream;
  let failed = null;
  let busy = null;
  for (let i = 0; i < keys.length; i++) {
    try {
      upstream = await fetchFn(s.apiUrl, {
        method: 'POST',
        headers: {
          'x-api-key': keys[i],
          'anthropic-version': '2023-06-01',
          'anthropic-beta': API_BETAS,
          'content-type': 'application/json',
        },
        body: JSON.stringify(built.request),
        signal: abort.signal,
      });
    } catch (err) {
      if (abort.signal.aborted) {
        // Stopped before Claude's first word, which may have been paid for: the turn still counts
        await store.run([['HSET', K.question(id), 'stopped', 1]]);
        return undefined;
      }
      console.error('[ask] couldn’t reach Claude:', err && err.message);
      await reserve(store, id, guess, -1);
      return apiError(502, 'api_error', 'Couldn’t reach Claude. Try again in a minute.', true);
    }
    if (upstream.ok) break;
    const text = await upstream.text().catch(() => '');
    failed = { status: upstream.status, text, cantPay: accountCantPay(upstream.status, text) };
    // Another account helps only with this one's money or its limits
    if (!failed.cantPay && failed.status !== 429) break;
    if (!failed.cantPay) {
      busy = failed;
    } else {
      console.error(`[ask] a Claude account (${q.kind} questions, number ${i + 1}) can't pay (${failed.status}): ${text.slice(0, 300)}`);
      const last = i === keys.length - 1 && !busy;
      if (last || (i === 0 && q.kind === 'key')) {
        await tellCharles(store, env, fetchFn, q.kind === 'free' ? 'free' : last ? 'all' : 'paid', failed.status, text, now);
      }
    }
  }
  if (!upstream?.ok) {
    await reserve(store, id, guess, -1);
    // An account that was only busy can pay in a moment
    if (failed?.cantPay && busy) failed = busy;
    if (!failed || failed.cantPay) {
      // Nobody should lose a question to this, even one that was half answered
      if (q.answered) await unanswer(store, id, q);
      return apiError(503, 'openextract_unavailable', cantPayWords(env, q.kind));
    }
    return upstreamFailure(failed.status, failed.text);
  }
  await answered(store, id, q);
  const m = meter();
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  const requestId = upstream.headers?.get?.('request-id');
  if (requestId) res.setHeader('request-id', requestId);
  try {
    for await (const chunk of upstream.body) {
      m.feed(chunk);
      res.write(chunk);
    }
  } catch (err) {
    if (!abort.signal.aborted) console.error('[ask] the answer stopped:', err && err.message);
  } finally {
    try {
      await charge(store, id, q, m.counted ? m.cost(s.model) : guess, guess);
    } catch (err) {
      console.error('[ask] couldn’t count a turn:', err && err.message);
    }
  }
  return undefined;
}

// ── Vercel's Node handlers ───────────────────────────────────────────────────

/** For status and question: JSON in, JSON out. */
function handler(action) {
  return async (req, res) => {
    let out;
    try {
      out = await action({ method: req.method, headers: req.headers, body: req.body }, process.env, {});
    } catch (err) {
      console.error('[ask] failed:', err && err.message);
      out = error(500, 'server_error', 'Something went wrong. Please try again.');
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(out.status).json(out.body);
  };
}

async function messagesHandler(req, res) {
  try {
    await relayMessages(req, res, process.env, {});
  } catch (err) {
    console.error('[ask] the relay failed:', err && err.message);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Something went wrong. Please try again.' } }));
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

module.exports = {
  DEFAULTS,
  PRICES,
  HAND_PUBLIC_KEYS,
  TOKEN_PREFIX,
  TOKEN_CONTEXT,
  FREE_PER_NETWORK,
  STOPPED_PER_NETWORK,
  NOT_OFFERED,
  TERM_FROM,
  monthsAfter,
  networkPart,
  apiKeys,
  tokensIn,
  canonical,
  toolForClaude,
  toolHash,
  sha256,
  settings,
  cleanKey,
  readKey,
  makeToken,
  storeFrom,
  standing,
  status,
  startQuestion,
  upstreamRequest,
  checkMessages,
  meter,
  relayMessages,
  handler,
  messagesHandler,
};
