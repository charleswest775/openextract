'use strict';

// Ask's relay. OpenExtract's Ask panel (electron/ask.ts) asks Claude through here, so the app holds no API
// key and needs no Claude account, and OpenExtract can give each computer a few free questions and sell more.
// The app's copy of OpenExtract AI's tools (the ask server) reads the backup on the person's computer; only
// the question, and the parts of the backup Claude reads to answer it, pass through here on their way to
// Anthropic. None of that is kept. (Other models can answer in Claude's place: "Who answers", below.)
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
// The rules (Charles, 2026-12-21): only the number of questions is limited, with no limit by the day.
// Each is a Vercel setting, so it can change without a release:
//   ASK_FREE_QUESTIONS      3     free questions per computer (the app makes the computer's random id)
//   ASK_KEY_QUESTIONS       30    Ask questions with each $29 key for an iPhone (also with a week key while
//                                 it lasts, and a friends-and-family key); after that, another key
//   ASK_DEV_KEY_QUESTIONS   300   with one of Charles's development keys
//   ASK_FREE_COMPUTERS      75    how many computers get free questions at all, while Ask is only in the
//                                 limited Ask edition (its places are in ask-places.js): the first ones to
//                                 start a free question. A computer already counted keeps its own, and keys
//                                 always work. 0 is no limit: set it when a regular release has Ask
// And the relay's own limits, also settings:
//   ASK_FREE_QUESTION_CAP   0.75  dollars one free question may cost; ASK_KEY_QUESTION_CAP 1.50 one on a key
//   ASK_FREE_TURNS 25, ASK_KEY_TURNS 40   Claude calls in one question
//   ASK_FREE_PER_NETWORK 9  free questions one internet connection may have in a day
//   ASK_MODEL claude-opus-5-5, ASK_EFFORT medium (the effort is Claude's; the others have their own in MODELS)
//
// Who answers: Claude, unless ASK_MODEL says otherwise. It takes one of MODELS' short names (opus, deepseek,
// mistral) or any Claude model's own. The open-weight models run at the one host MODELS names for each, through
// Vercel's AI Gateway, which is told on every request to use only that host, to keep nothing and to train on
// nothing. ASK_MODELS ("deepseek,mistral") lets the app offer a choice of them. /status and /question say who
// answers, because the app must name whoever gets the question before it's sent; a question stays with the
// model it started with, whatever these settings become meanwhile. An app that can name them says so
// (names_model). An older one says "Anthropic" whatever happens, so its questions only ever go to Claude.
//
// Setup (Vercel project settings → Environment Variables):
//   ANTHROPIC_API_KEY       the Claude API key Ask is billed to, in its own Console workspace. Set a monthly
//                           spend limit there before Ask goes live: nothing here limits what Ask spends
//                           in all, only what each question may cost
//   AI_GATEWAY_API_KEY      only for the open-weight models: the Vercel AI Gateway key they're billed to
//                           (ANTHROPIC_API_KEY is then only needed if Claude is offered too)
//   AI_KEY_SIGNING_SEED     the store's signing seed, which /api/ai-key already has: it signs the tokens
//   UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or the KV_REST_API_URL and KV_REST_API_TOKEN that
//                           Vercel's Upstash integration makes): where the counts are kept
// Without them every endpoint says Ask isn't available right now (503).
//
// What's kept, in Redis: per computer id, its free questions used, and the ids of the computers counted for
// ASK_FREE_COMPUTERS; per key (by a hash of it), its questions used; per question, for two hours, its cost so
// far and turns; per day (UTC), free and paid spend, questions and turns (for the dashboard to read later; they
// limit nothing); per network, its rate-limit counts and free questions that day, under a keyed hash of its
// address that changes every day. Never a question, an answer or anything from a backup.

const crypto = require('node:crypto');
const aiKey = require('./ai-key');
const ALLOWED = require('./ask-allowed.json');

// ── Settings ─────────────────────────────────────────────────────────────────

const DEFAULTS = {
  ASK_FREE_QUESTIONS: 3,
  ASK_KEY_QUESTIONS: 30,
  ASK_DEV_KEY_QUESTIONS: 300,
  ASK_FREE_COMPUTERS: 75,
  ASK_FREE_QUESTION_CAP: 0.75,
  ASK_KEY_QUESTION_CAP: 1.5,
  ASK_FREE_TURNS: 25,
  ASK_KEY_TURNS: 40,
  ASK_FREE_PER_NETWORK: 9,
};

const MODEL = 'claude-opus-5-5';
const EFFORT = 'medium';
const MAX_TOKENS = 16000;
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_BETAS = 'server-side-fallback-2026-07-01';
/** Vercel's AI Gateway takes the same Messages API for other makers' models. */
const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/messages';
const KEY_PRICE = '$29';
const BUY_URL = 'https://www.openextract.app/ai/buy';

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
const FREE_PER_NETWORK = DEFAULTS.ASK_FREE_PER_NETWORK;
/** While only the first ASK_FREE_COMPUTERS get free questions: new computers one network may add to them in a
 *  day. Unlike the count above, a question given back doesn't lower it, or one person could fill them all. */
const NEW_PER_NETWORK = 3;

/** Dollars per million tokens: input, output, cache write (5 minutes), cache read. A model not listed (a
 *  server-side fallback to a newer one) is counted at the dearest. As in electron/ask.ts. */
const PRICES = {
  'claude-opus-5-5': [4, 20, 5, 0.2],
  'claude-opus-5': [5, 25, 6.25, 0.5],
  'claude-opus-4-8': [5, 25, 6.25, 0.5],
  'claude-sonnet-5-5': [2, 10, 2.5, 0.1],
};
const DEAREST = [5, 25, 6.25, 0.5];

/**
 * The models Ask can use, by the short names ASK_MODEL and ASK_MODELS take. ``label``, ``maker``, ``runs_on``
 * and ``through`` are what the app shows people: who made the model, the company whose computers run it (and so
 * get the question), and who passes it on. Without ``only``, it's Claude, straight from Anthropic. With it, it's
 * asked through Vercel's AI Gateway, which may use only that host; ``price`` is that host's (dollars per million
 * tokens, in PRICES' order, read 2026-12-22 from the gateway's catalog).
 */
const MODELS = {
  opus: { model: MODEL, label: 'Claude Opus 5.5', maker: 'Anthropic', runs_on: 'Anthropic', through: null },
  deepseek: { model: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', maker: 'DeepSeek', runs_on: 'Baseten', through: 'Vercel',
    only: ['baseten'], effort: 'high', price: [0.25, 1, 0.25, 0.005] },
  mistral: { model: 'mistral/mistral-5-flash', label: 'Mistral 5 Flash', maker: 'Mistral', runs_on: 'Mistral', through: 'Vercel',
    only: ['mistral'], effort: 'high', price: [0.21, 0.6, 0.21, 0.025] },
};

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

function number(env, name, otherwise = DEFAULTS[name]) {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : otherwise;
}

function settings(env) {
  const s = {};
  for (const name of Object.keys(DEFAULTS)) s[name] = number(env, name);
  s.model = String(env.ASK_MODEL || MODEL);
  s.effort = String(env.ASK_EFFORT || EFFORT);
  s.apiUrl = String(env.ASK_API_URL || API_URL);
  s.gatewayUrl = String(env.ASK_GATEWAY_URL || GATEWAY_URL);
  s.answering = modelNamed(s.model);
  // The choice, if there is one: each model named that this relay has a key for. The usual one is always in it
  const named = String(env.ASK_MODELS || '').split(',').map(n => n.trim()).filter(n => MODELS[n]).map(modelNamed);
  s.offered = (named.some(m => m.id === s.answering.id) ? named : [s.answering, ...named])
    .filter((m, i, all) => (m.id === s.answering.id || !!keyFor(m, env)) && all.findIndex(x => x.id === m.id) === i);
  return s;
}

/** "claude-opus-5-5" -> "Claude Opus 5.5". */
function claudeLabel(model) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  return m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : model;
}

/** The model a setting names: one of MODELS, by its short name or its own, or another Claude model. */
function modelNamed(name) {
  const id = MODELS[name] ? name : Object.keys(MODELS).find(k => MODELS[k].model === name);
  return id ? { id, ...MODELS[id] } : { id: name, ...MODELS.opus, model: name, label: claudeLabel(name) };
}

/** The key a model is billed to, if this relay has it. */
function keyFor(m, env) {
  return (m.only ? env.AI_GATEWAY_API_KEY : env.ANTHROPIC_API_KEY) || null;
}

/** What the app is told of a model. no_keeping and no_training are there when every request for it asks for them. */
function shownModel(m) {
  return { id: m.id, label: m.label, maker: m.maker, runs_on: m.runs_on, through: m.through,
    ...(m.only ? { no_keeping: true, no_training: true } : {}) };
}

/** Who answers, for the app: ``model``, and ``models`` when there's a choice. */
function whoAnswers(s) {
  return { model: shownModel(s.answering), ...(s.offered.length > 1 ? { models: s.offered.map(shownModel) } : {}) };
}

/** What a sentence calls it: "Claude", or the other models' full names. */
function nameOf(m) {
  return m.only ? m.label : 'Claude';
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
  computers: 'ask:free:computers', // which computers
  computerCount: 'ask:free:computers:count', // how many
  key: hash => `ask:key:${hash}`,
  question: id => `ask:q:${id}`,
  day: date => `ask:day:${date}`,
  network: (net, date) => `ask:net:${net}:${date}`,
  newcomers: (net, date) => `ask:netnew:${net}:${date}`,
  rate: (what, who, window) => `ask:rl:${what}:${who}:${window}`,
};
/** How long a computer's or a key's count, and a day's totals, are kept (seconds). */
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

/** The network a request came from, as a keyed hash that changes every day: enough to rate-limit it,
 *  nothing to find it by. */
function networkOf(headers, seed, date) {
  const forwarded = String(headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || String(headers?.['x-real-ip'] || '') || 'unknown';
  return crypto.createHmac('sha256', seed).update(`openextract-ask network ${date} ${ip}`).digest('hex').slice(0, 24);
}

// ── What a computer and its keys may ask ─────────────────────────────────────

const ID_PATTERN = /^[0-9a-f]{32}$/;
const PASS_PATTERN = /^[A-Za-z0-9_-]{40,100}$/;
const UPDATE = 'Please update OpenExtract and try again.';

function error(status, type, message, extra = {}) {
  return { status, body: { error: { type, message }, ...extra } };
}

const NOT_SET_UP = error(503, 'unavailable', 'Ask isn’t available right now. Please try again later.');

function setUp(env) {
  const seed = aiKey.seedFrom(env.AI_KEY_SIGNING_SEED);
  return seed && keyFor(settings(env).answering, env) ? seed : null;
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
  const model = typeof body.model === 'string' && body.model ? body.model : null;
  return { install, phone, keys, unanswered, model, namesModel: body.names_model === true };
}

/** The settings for this app's request, or null if it can't be answered. Apps from before there was a choice
 *  tell people their questions go to Anthropic, so whatever ASK_MODEL says, theirs only ever go to Claude. */
function settingsFor(ask, env) {
  const s = settings(env);
  if (ask.namesModel) return s;
  if (s.answering.only) {
    if (!env.ANTHROPIC_API_KEY) return null;
    s.answering = modelNamed('opus');
  }
  s.offered = [s.answering];
  return s;
}

/**
 * Where this computer and these keys stand: free questions left, each key's questions left, and which a
 * new question would use: next is "key", "free" or null, and why says why not ("key_used", "free_used", or
 * "free_closed" when enough other computers have had free questions; a question refused for its network's
 * count says "free_network").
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
  const [freeUsedRaw, countedRaw, computers, ...keyUsed] = await store.run([
    ['GET', K.free(install)], ['SISMEMBER', K.computers, install], ['GET', K.computerCount],
    ...good.map(k => ['HGET', K.key(k.hash), 'used']),
  ]);
  const freeUsed = Math.max(0, Number(freeUsedRaw) || 0);
  const free = { left: Math.max(0, s.ASK_FREE_QUESTIONS - freeUsed), of: s.ASK_FREE_QUESTIONS };
  // (one that asked before computers were counted is no newcomer)
  const counted = Number(countedRaw) === 1 || freeUsed > 0;
  const closed = free.left > 0 && !counted && s.ASK_FREE_COMPUTERS > 0 && Number(computers) >= s.ASK_FREE_COMPUTERS;
  if (closed) free.left = 0; // so the app doesn't say it has questions it can't ask
  const withLeft = good.map((k, i) => {
    const of = k.kind === 'dev' ? s.ASK_DEV_KEY_QUESTIONS : s.ASK_KEY_QUESTIONS;
    const left = Math.max(0, of - (Number(keyUsed[i]) || 0));
    shown.push({ id: k.id, kind: k.kind, name: k.name, phone: k.phone && aiKey.showCode(k.phone), until: k.until, left, of });
    return { ...k, left, of };
  });
  const usable = withLeft.filter(k => k.left > 0);
  let next = null;
  let why = null;
  if (usable.length) next = 'key';
  else if (free.left > 0) next = 'free';
  else if (withLeft.length) why = 'key_used';
  else why = closed ? 'free_closed' : 'free_used';
  return { free, counted, keys: shown, next, why, usable, buy: phone ? `${BUY_URL}?phone=${aiKey.showCode(phone)}` : BUY_URL };
}

/** In words, why no question can be asked now. */
function whyWords(why, s) {
  switch (why) {
    case 'key_used':
      return `This iPhone’s key has used its ${questions(s.ASK_KEY_QUESTIONS)}. Another key for this iPhone (${KEY_PRICE}) gives ${s.ASK_KEY_QUESTIONS} more.`;
    case 'free_closed':
      return `The free questions for this first round have been used up. A key for this iPhone (${KEY_PRICE}) gives ${questions(s.ASK_KEY_QUESTIONS)}.`;
    case 'free_network':
      return `No more free questions can be asked from this internet connection right now. A key for this iPhone (${KEY_PRICE}) gives ${questions(s.ASK_KEY_QUESTIONS)}.`;
    default:
      return `The ${questions(s.ASK_FREE_QUESTIONS, 'free question')} on this computer have been used. A key for this iPhone (${KEY_PRICE}) gives ${questions(s.ASK_KEY_QUESTIONS)}.`;
  }
}

function publicStanding(st, s) {
  return { free: st.free, keys: st.keys, next: st.next, why: st.why, message: st.next ? null : whyWords(st.why, s),
    buy: st.buy, price: KEY_PRICE, key_questions: s.ASK_KEY_QUESTIONS, ...whoAnswers(s) };
}

/** Gives back a question Claude never answered: once, and only to the computer that asked it. */
async function giveBack(store, secret, install) {
  const id = sha256(secret);
  const [raw] = await store.run([['HGETALL', K.question(id)]]);
  const q = hashOf(raw);
  if (!q.kind || q.answered || q.install !== install) return false;
  const [gone] = await store.run([['DEL', K.question(id)]]);
  if (Number(gone) !== 1) return false;
  await store.run(q.kind === 'free'
    ? [['DECR', K.free(q.install)], ['DECR', K.network(q.net, q.date)]]
    : [['HINCRBY', K.key(q.key), 'used', -1]]);
  return true;
}

/** POST /api/ask/status: where this computer and its keys stand. */
async function status(req, env, deps = {}) {
  if (req.method !== 'POST') return error(405, 'bad_request', 'Use POST.');
  const seed = setUp(env);
  const store = deps.store || storeFrom(env, deps.fetchFn || fetch);
  if (!seed || !store) return NOT_SET_UP;
  const ask = readAsk(req.body);
  if (ask.fail) return ask.fail;
  const now = deps.now ?? Date.now();
  const s = settingsFor(ask, env);
  if (!s) return error(400, 'bad_request', UPDATE);
  if (!(await rateOk(store, 'status', networkOf(req.headers, seed, today(now)), RATE.status, now))) {
    return error(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
  }
  const gaveBack = ask.unanswered ? await giveBack(store, ask.unanswered, ask.install) : false;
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

/** Counts a computer about to have its first free question (ASK_FREE_COMPUTERS): null, or why it can't have one. */
async function countComputer(store, s, install, net, date) {
  if (s.ASK_FREE_COMPUTERS) {
    const [fromNetwork] = await store.run([['INCR', K.newcomers(net, date)], ['EXPIRE', K.newcomers(net, date), KEEP_NETWORK]]);
    if (Number(fromNetwork) > NEW_PER_NETWORK) return 'free_network';
  }
  const [added] = await store.run([['SADD', K.computers, install]]);
  if (!Number(added)) return null;
  // One counter, so each newcomer has a number of its own: however many ask at once, exactly the first
  // ASK_FREE_COMPUTERS get in
  const [computers] = await store.run([['INCR', K.computerCount]]);
  // Set once, so no computer's code is kept longer because others came after it
  if (Number(computers) === 1) await store.run([['EXPIRE', K.computers, KEEP_COUNTS], ['EXPIRE', K.computerCount, KEEP_COUNTS]]);
  if (!s.ASK_FREE_COMPUTERS || Number(computers) <= s.ASK_FREE_COMPUTERS) return null;
  await store.run([['DECR', K.computerCount], ['SREM', K.computers, install]]);
  return 'free_closed';
}

/** Holds one free question for this computer, if it and its network have one: true, or why not. ``counted``: the
 *  computer is one of ASK_FREE_COMPUTERS already. */
async function holdFree(store, s, install, net, date, counted) {
  const [used, , fromNetwork] = await store.run([
    ['INCR', K.free(install)], ['EXPIRE', K.free(install), KEEP_COUNTS],
    ['INCR', K.network(net, date)], ['EXPIRE', K.network(net, date), KEEP_NETWORK],
  ]);
  let why = null;
  if (Number(used) > s.ASK_FREE_QUESTIONS) why = 'free_used';
  else if (Number(fromNetwork) > s.ASK_FREE_PER_NETWORK) why = 'free_network';
  const undo = () => store.run([['DECR', K.free(install)], ['DECR', K.network(net, date)]]);
  if (!why && !counted) {
    try {
      why = await countComputer(store, s, install, net, date);
    } catch (err) {
      await undo().catch(() => {}); // the store failed, not the person: the question is theirs again
      throw err;
    }
  }
  if (!why) return true;
  await undo();
  return why;
}

/** Holds one question on the first of these keys that has one left. */
async function holdKey(store, keys) {
  for (const k of keys) {
    const at = K.key(k.hash);
    const [used] = await store.run([
      ['HINCRBY', at, 'used', 1], ['HSET', at, 'id', k.id, 'kind', k.kind], ['EXPIRE', at, KEEP_COUNTS],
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
  const ask = readAsk(req.body);
  if (ask.fail) return ask.fail;
  if (!ask.phone) return error(400, 'bad_request', UPDATE);
  const now = deps.now ?? Date.now();
  const s = settingsFor(ask, env);
  if (!s) return error(400, 'bad_request', UPDATE);
  const date = today(now);
  const net = networkOf(req.headers, seed, date);
  if (!(await rateOk(store, 'question', net, RATE.question, now))
    || !(await rateOk(store, 'question-computer', ask.install, RATE.questionPerComputer, now))) {
    return error(429, 'rate_limited', 'Too many questions at once. Wait a minute and ask again.');
  }
  const st = await standing(store, s, seed, ask, now, deps.handKeys || HAND_PUBLIC_KEYS);
  const model = ask.model ? s.offered.find(m => m.id === ask.model) : s.answering;
  if (!model) {
    return error(409, 'model_gone', 'That AI model isn’t offered any more. Ask again to use another.', { status: publicStanding(st, s) });
  }
  let held = null;
  let why = st.why;
  if (st.next === 'key') {
    held = await holdKey(store, st.usable);
    if (!held) why = 'key_used';
  } else if (st.next === 'free') {
    const free = await holdFree(store, s, ask.install, net, date, st.counted);
    if (free === true) held = 'free';
    else why = free;
  }
  if (!held) {
    const free = why === 'free_closed' ? { ...st.free, left: 0 } : st.free;
    return error(402, why, whyWords(why, s), { status: publicStanding({ ...st, free, next: null, why }, s) });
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
    model: model.id,
    net,
    date,
    ends,
    cap: micros(isFree ? s.ASK_FREE_QUESTION_CAP : s.ASK_KEY_QUESTION_CAP),
    turns_max: isFree ? s.ASK_FREE_TURNS : s.ASK_KEY_TURNS,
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
      // Who gets it. The app checks it has told the person so before it sends anything of theirs
      model: shownModel(model),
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
function upstreamRequest(body, s, { lastTurn, allowed = ALLOWED, answering = s.answering }) {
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
  // The other makers' models get the same without what only Claude takes (cache marks and the fallback)
  const request = answering.only ? {
    model: answering.model,
    max_tokens: MAX_TOKENS,
    system: [instructions, prompt, context].map(text => ({ type: 'text', text })),
    tools,
    messages,
    thinking: { type: 'adaptive' },
    output_config: { effort: answering.effort },
    providerOptions: { gateway: { only: answering.only, disallowPromptTraining: true, zeroDataRetention: true } },
    stream: true,
  } : {
    model: answering.model,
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
    /** Dollars. An answer cut off before its last count is counted from what it had written. ``price``: the
     *  one host's that could have answered (the gateway's models), whatever it calls the model. */
    cost(fallbackModel, price = null) {
      const rates = price ? [price] : [...(models.size ? models : [fallbackModel])].map(m => PRICES[m] || DEAREST);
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

/** After a turn: what it cost, on the question and on the day. */
async function charge(store, id, q, cost) {
  const spend = micros(cost);
  const day = K.day(q.date);
  await store.run([
    ['HINCRBY', K.question(id), 'spent', spend],
    ['HINCRBY', K.question(id), 'turns', 1],
    ['EXPIRE', K.question(id), KEEP_QUESTION],
    ['HINCRBY', day, q.kind === 'free' ? 'free_spend' : 'key_spend', spend],
    ['HINCRBY', day, 'turns', 1],
    ['EXPIRE', day, KEEP_COUNTS],
  ]);
}

/** Claude's (or another model's) answer to a failed request, in a form the app can show: never anything about
 *  the relay's key. ``name``: what to call it. */
function upstreamFailure(status, text, name = 'Claude') {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const message = String(body?.error?.message || '');
  if (status === 401 || status === 403 || (status === 402 && name !== 'Claude') || /credit balance/i.test(message)) {
    console.error(`[ask] ${name} refused the relay's key (${status}): ${message.slice(0, 200)}`);
    return apiError(503, 'openextract_unavailable', 'Ask isn’t available right now. Please try again later.');
  }
  if (status === 429 || status === 529 || status >= 500) {
    return { status, body: body || { type: 'error', error: { type: 'api_error', message: `${name} is busy right now.` } }, retry: true };
  }
  console.error(`[ask] ${name} refused a request (${status}): ${message.slice(0, 300)}`);
  return { status, body: body || { type: 'error', error: { type: 'api_error', message: `${name} couldn’t answer.` } } };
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
  const [raw] = await store.run([['HGETALL', K.question(id)]]);
  const q = hashOf(raw);
  if (!q.kind) return send(ENDED);
  if (Number(q.ends) * 1000 < now) {
    return send(apiError(401, 'openextract_question_ended', 'This question took too long and has ended. Ask it again.'));
  }
  if (!(await rateOk(store, 'turn', q.net, RATE.turn, now))) {
    return send(apiError(429, 'rate_limit_error', 'Too many questions at once. Wait a minute and ask again.', true));
  }
  const turns = Number(q.turns) || 0;
  const spent = Number(q.spent) || 0;
  const cap = Number(q.cap) || 0;
  const turnsMax = Number(q.turns_max) || 0;
  if (turns >= turnsMax || spent >= cap) {
    return send(apiError(402, 'openextract_question_limit', 'This question reached its limit.'));
  }
  // The model this question started with: the person was told who gets it, so a setting changed since can't move it
  const answering = q.model ? modelNamed(q.model) : s.answering;
  const name = nameOf(answering);
  const apiKey = keyFor(answering, env);
  if (!apiKey) return send(apiError(503, 'openextract_unavailable', 'Ask isn’t available right now. Please try again later.'));
  const built = upstreamRequest(req.body, s, { lastTurn: turns + 1 >= turnsMax || spent >= cap * 0.8, allowed: deps.allowed, answering });
  if (!built.request) return send(built);

  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  let upstream;
  try {
    upstream = await fetchFn(answering.only ? s.gatewayUrl : s.apiUrl, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        ...(answering.only ? {} : { 'anthropic-beta': API_BETAS }),
        'content-type': 'application/json',
      },
      body: JSON.stringify(built.request),
      signal: abort.signal,
    });
  } catch (err) {
    if (abort.signal.aborted) return undefined;
    console.error(`[ask] couldn’t reach ${name}:`, err && err.message);
    return send(apiError(502, 'api_error', `Couldn’t reach ${name}. Try again in a minute.`, true));
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return send(upstreamFailure(upstream.status, text, name));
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
      await charge(store, id, q, m.cost(answering.model, answering.price));
    } catch (err) {
      console.error('[ask] couldn’t count a turn:', err && err.message);
    }
    if (!res.writableEnded) res.end();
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
  MODELS,
  HAND_PUBLIC_KEYS,
  TOKEN_PREFIX,
  TOKEN_CONTEXT,
  FREE_PER_NETWORK,
  NEW_PER_NETWORK,
  canonical,
  toolForClaude,
  toolHash,
  sha256,
  b64url,
  today,
  number,
  error,
  settings,
  whoAnswers,
  cleanKey,
  readKey,
  makeToken,
  storeFrom,
  rateOk,
  networkOf,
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
