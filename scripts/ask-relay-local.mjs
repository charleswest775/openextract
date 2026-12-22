#!/usr/bin/env node
// openextract.app's Ask relay on this computer, for trying Ask at no cost: the real relay code
// (website/static/api/_lib/ask.js) with its counts in memory and a stand-in Claude that looks one thing
// up with the backup's tools, then answers with what it found. Nothing reaches Anthropic.
//
//   node scripts/ask-relay-local.mjs [--port 8788]
//
// It signs tokens with the test seed from scripts/fixtures/ai-key-vector.json, so the ask server must take
// that key's tokens: the add-on's tests/ask_token_server.py (a test file, never shipped) runs ask_server.py
// with one more store key, given as its first argument. With --server <that file>, this writes a small
// Python file that runs it with the test key, and prints what to start the dev app with:
//
//   node scripts/ask-relay-local.mjs --server <openextract-ai>/tests/ask_token_server.py [--phone <code>]
//   OPENEXTRACT_ASK_RELAY=… OPENEXTRACT_ASK_SERVER=… OPENEXTRACT_ASK_PYTHON=<the add-on's Python> npm run dev
//
// With --phone it prints keys to paste into Ask (a $29 key for that iPhone, a development key for any
// iPhone), signed with test keys it alone takes.
//
//   node scripts/ask-relay-local.mjs --check --server <ask_token_server.py> --python <Python> --backup <dir> [--udid <id>]
//
// asks questions through the app's own Ask code (electron/ask.ts) with that ask server and this relay,
// and says whether each part held: a free question answered with a look-up, the count going down, a key
// taking over, and the free questions running out.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fakeRedis } from './test-helpers/fake-redis.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const relay = require(path.join(root, 'website/static/api/_lib/ask.js'));
const aiKey = require(path.join(root, 'website/static/api/_lib/ai-key.js'));
const vector = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));

const STORE_SEED = aiKey.seedFrom(vector.seed);
const HAND_SEED = Buffer.alloc(32, 7);
export const PUBLIC_KEY = aiKey.publicKeyOf(STORE_SEED);
const ENV = { ANTHROPIC_API_KEY: 'stand-in', AI_KEY_SIGNING_SEED: vector.seed };

// ── The stand-in Claude ─────────────────────────────────────────────────────

const sse = events => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

function streamOf(blocks, stop) {
  const events = [{ type: 'message_start', message: { id: `msg_local_${Date.now()}`, type: 'message', role: 'assistant',
    model: relay.MODEL || 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } }];
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
    } else {
      events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } },
        { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 80 } },
    { type: 'message_stop' });
  return sse(events);
}

/** What the stand-in says: a look-up for a new question, then an answer from what came back. */
function standInAnswer(request) {
  const last = request.messages[request.messages.length - 1];
  const results = (last?.content || []).filter(b => b.type === 'tool_result');
  if (results.length || request.tool_choice?.type === 'none') {
    const found = results.flatMap(r => r.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ').replace(/\s+/g, ' ');
    const text = results.some(r => r.is_error)
      ? `The look-up didn't work: ${found.slice(0, 200)}`
      : `(A stand-in for Claude, on this computer.) The backup's search found: ${found.slice(0, 300) || 'nothing'}`;
    return streamOf([{ type: 'text', text }], 'end_turn');
  }
  const question = (last?.content || []).find(b => b.type === 'text')?.text || '';
  const word = question.split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 3).sort((a, b) => b.length - a.length)[0] || 'birthday';
  return streamOf([{ type: 'tool_use', id: `toolu_local_${Date.now()}`, name: 'search', input: { query: word, limit: 3 } }], 'tool_use');
}

function standInClaude() {
  return async (url, init) => {
    const stream = standInAnswer(JSON.parse(init.body));
    const bytes = new TextEncoder().encode(stream);
    return {
      ok: true, status: 200, headers: new Headers({ 'request-id': 'req_local' }),
      body: (async function* chunks() { yield bytes; }()),
    };
  };
}

// ── The relay ───────────────────────────────────────────────────────────────

export function startRelay({ port = 8788, log = console.log } = {}) {
  const store = fakeRedis();
  const deps = { store, handKeys: [aiKey.publicKeyOf(HAND_SEED)], fetchFn: standInClaude() };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', async () => {
      try {
        req.body = raw ? JSON.parse(raw) : null;
      } catch {
        req.body = null;
      }
      // The SDK adds ?beta=true for beta endpoints
      const at = req.url.split('?')[0];
      const headers = { ...req.headers, 'x-forwarded-for': '127.0.0.1' };
      try {
        if (at === '/api/ask/v1/messages') {
          await relay.relayMessages({ ...req, method: req.method, headers, body: req.body, url: req.url }, res, ENV,
            { ...deps, now: Date.now() });
          log(`[relay] turn → ${res.statusCode}`);
          return;
        }
        const action = at === '/api/ask/status' ? relay.status : at === '/api/ask/question' ? relay.startQuestion : null;
        if (!action) {
          res.writeHead(404).end();
          return;
        }
        const out = await action({ method: req.method, headers, body: req.body }, ENV, { ...deps, now: Date.now() });
        log(`[relay] ${at.split('/').pop()} → ${out.status}${out.body?.error ? ` ${out.body.error.type}` : ''}`);
        res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
      } catch (err) {
        log(`[relay] failed: ${err.stack || err}`);
        if (!res.headersSent) res.writeHead(500).end();
      }
    });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ server, store, url: `http://127.0.0.1:${server.address().port}/api/ask` })));
}

/** A $29 key for one iPhone, as the store makes them, and a development key for any iPhone: this relay alone takes them. */
export function testKeys(phone) {
  return {
    phone: aiKey.makeKey(STORE_SEED, { name: 'Local Tester', kind: 'phone', issued: new Date().toISOString().slice(0, 10), until: null, id: 'local1', phone }),
    dev: aiKey.makeKey(HAND_SEED, { name: 'Local Tester', kind: 'dev', issued: new Date().toISOString().slice(0, 10), until: null, id: 'local2' }),
  };
}

/** A Python file that runs the add-on's tests/ask_token_server.py with this relay's test key. */
export function serverShim(tokenServer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-ask-local-'));
  const shim = path.join(dir, 'ask_server_local.py');
  fs.writeFileSync(shim, [
    '# Runs the add-on\'s tests/ask_token_server.py with the local relay\'s test key (scripts/ask-relay-local.mjs).',
    'import runpy, sys',
    `SERVER = ${JSON.stringify(path.resolve(tokenServer))}`,
    `sys.argv = [SERVER, ${JSON.stringify(PUBLIC_KEY)}, *sys.argv[1:]]`,
    'runpy.run_path(SERVER, run_name="__main__")',
    '',
  ].join('\n'));
  return shim;
}

// ── --check: questions through the app's own Ask code ───────────────────────

async function check({ server, python, backup, udid }) {
  const { loadElectronModule, freshDir } = await import('./test-helpers/electron-env.mjs');
  const { server: http0, url, store } = await startRelay({ port: 0, log: () => {} });
  process.env.OPENEXTRACT_ASK_RELAY = url;
  process.env.OPENEXTRACT_ASK_SERVER = serverShim(server);
  process.env.OPENEXTRACT_ASK_PYTHON = python;
  // The real Claude SDK: its requests go to the relay at OPENEXTRACT_ASK_RELAY
  const { module: ask } = loadElectronModule('ask', { '@anthropic-ai/sdk': require('@anthropic-ai/sdk') });
  const events = [];
  const runner = new ask.AskRunner({ resourcesPath: '', isDev: true, aiHome: freshDir('ask-ai'), version: 'local',
    statePath: path.join(freshDir('settings'), 'ask.json') }, (id, e) => events.push(e), () => {});
  const results = [];
  const held = (what, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
  };
  const waitEnd = async (n) => {
    for (let i = 0; i < 600 && events.filter(e => ['done', 'error', 'limit'].includes(e.type)).length < n; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
  };
  try {
    const id0 = udid || path.basename(backup);
    const started = await runner.start({ backupDir: backup, password: null, udid: id0 });
    held('Ask opens the backup and asks the relay what is left', started.standing?.free?.left === 3, `${started.phone}, ${started.standing?.free?.left} free`);
    runner.readNotice();
    runner.send(started.id, 'When was the last birthday party?');
    await waitEnd(1);
    const tools = events.filter(e => e.type === 'tool').map(e => e.name);
    const text = events.filter(e => e.type === 'text').map(e => e.text).join('');
    const failed = events.find(e => e.type === 'error');
    held('a free question: the stand-in looked something up with the real ask server, using the token', !failed && tools.includes('search') && /search found/.test(text),
      failed ? failed.message : text.slice(0, 160));
    const after = events.filter(e => e.type === 'standing').pop()?.standing;
    held('the count went down', after?.free?.left === 2, `${after?.free?.left} free left`);
    const keys = testKeys(ask.phoneCode(id0));
    const other = testKeys('7KQK9EK1').phone;
    const wrong = await runner.addKey(started.id, other);
    held("another iPhone's key is refused", /another iPhone/.test(wrong.problem || ''), wrong.problem);
    const added = await runner.addKey(started.id, keys.phone);
    held('a key for this iPhone gives 30 questions', added.standing?.next === 'key' && added.standing.keys[0]?.left === 30);
    runner.send(started.id, 'And who came to the party?');
    await waitEnd(2);
    const onKey = events.filter(e => e.type === 'standing').pop()?.standing;
    held("the next question is the key's", onKey?.keys?.[0]?.left === 29, `${onKey?.keys?.[0]?.left} left on the key`);
    // Free questions run out on a computer without keys
    const runner2 = new ask.AskRunner({ resourcesPath: '', isDev: true, aiHome: freshDir('ask-ai'), version: 'local',
      statePath: path.join(freshDir('settings'), 'ask.json') }, (id, e) => events.push(e), () => {});
    runner2.readNotice();
    const s2 = await runner2.start({ backupDir: backup, password: null, udid: id0 });
    const before = events.length;
    for (let i = 0; i < 3; i++) {
      runner2.send(s2.id, `Question ${i + 1} about birthdays?`);
      await waitEnd(3 + i);
    }
    runner2.send(s2.id, 'One more?');
    await waitEnd(6);
    const limit = events.slice(before).find(e => e.type === 'limit');
    held('after 3 free questions, a fourth is refused with what a key gives', /\$29.*30 questions/.test(limit?.message || ''), limit?.message);
    runner2.stopAll();
    const day = Object.fromEntries(store.data.get(`ask:day:${new Date().toISOString().slice(0, 10)}`) || []);
    held("the relay counted the day's questions and spend", Number(day.free_questions) === 4 && Number(day.key_questions) === 1,
      JSON.stringify(day));
  } catch (err) {
    held('no errors', false, err.stack || String(err));
  } finally {
    runner.stopAll();
    http0.close();
  }
  return results.every(Boolean);
}

// ── Command line ────────────────────────────────────────────────────────────

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = name => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (args.includes('--check')) {
    const server = flag('server');
    const python = flag('python');
    const backup = flag('backup');
    if (!server || !python || !backup) {
      console.error('Usage: node scripts/ask-relay-local.mjs --check --server <ask_token_server.py> --python <Python> --backup <dir> [--udid <id>]');
      process.exit(2);
    }
    const ok = await check({ server, python, backup: path.resolve(backup), udid: flag('udid') });
    console.log(ok ? 'Everything held.' : 'Something failed.');
    process.exit(ok ? 0 : 1);
  } else {
    const { url } = await startRelay({ port: Number(flag('port') || 8788) });
    console.log(`Ask's relay, with a stand-in Claude, at ${url}. Start the dev app with:`);
    console.log(`OPENEXTRACT_ASK_RELAY=${url}`);
    if (flag('server')) console.log(`OPENEXTRACT_ASK_SERVER=${serverShim(flag('server'))}`);
    else console.log('OPENEXTRACT_ASK_SERVER=<from --server <openextract-ai>/tests/ask_token_server.py>');
    console.log('OPENEXTRACT_ASK_PYTHON=<a Python with the add-on\'s requirements>');
    const phone = flag('phone');
    if (phone) {
      const keys = testKeys(aiKey.cleanCode(phone));
      console.log(`A key for ${phone} (30 questions): ${keys.phone}`);
      console.log(`A development key (any iPhone, 300 questions): ${keys.dev}`);
    } else {
      console.log('Add --phone <phone code> to get keys to paste into Ask.');
    }
  }
}
