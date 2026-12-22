// Tests for Ask (electron/ask.ts, src/lib/ask.ts, src/components/ask/askRefs.ts): the questions it
// offers with their dates written out, what it tells Claude about today and the backup, when a build
// has Ask at all, phone codes and keys, what it says when something fails, the refs it turns into chips,
// and whole questions answered by a stand-in ask server, a stand-in openextract.app and a stand-in
// Claude (no network, no Python).
// Run with: node --test scripts/ask.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadTs } from './test-helpers/load-ts.mjs';
import { loadElectronModule, freshDir, waitFor } from './test-helpers/electron-env.mjs';

// Ask's work folders go in the temp folder, and a new runner tidies old ones there: keep both here.
const tmp = freshDir('tmp');
process.env.TMPDIR = tmp;
process.env.TMP = tmp;
process.env.TEMP = tmp;
for (const name of ['OPENEXTRACT_ASK_SERVER', 'OPENEXTRACT_ASK_PYTHON', 'OPENEXTRACT_ASK_RELAY']) {
  delete process.env[name];
}

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const aiKey = require(path.join(root, 'website/static/api/_lib/ai-key.js'));
const keyVector = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));
const relayLib = require(path.join(root, 'website/static/api/_lib/ask.js'));
const allowed = JSON.parse(fs.readFileSync(path.join(root, 'website/static/api/_lib/ask-allowed.json'), 'utf8'));

const EXE = process.platform === 'win32' ? 'openextract-ask.exe' : 'openextract-ask';

/** A resources folder holding an ask server, as a build that carries Ask has. */
function resourcesWithServer() {
  const dir = freshDir('resources');
  fs.mkdirSync(path.join(dir, 'ask-server'));
  const exe = path.join(dir, 'ask-server', EXE);
  fs.writeFileSync(exe, '');
  fs.chmodSync(exe, 0o755);
  return { dir, exe };
}

// ── Stand-ins ─────────────────────────────────────────────────────────────

const OVERVIEW = {
  device: 'iPhone 15',
  owner: { name: 'Maren Lindqvist' },
  backup_date: '2026-12-09T10:00:00',
  messages_from: '2019-01-03T09:00:00',
  messages_to: '2026-12-20T18:00:00',
};

const TOOLS = [
  { name: 'backup_overview', description: "What's in the backup", inputSchema: { type: 'object', properties: {} } },
  { name: 'search', description: 'Search the backup', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'open_backup', description: 'Open another backup', inputSchema: { type: 'object' } },
  { name: 'save_photos', description: 'Save photos', inputSchema: { type: 'object' } },
];

/**
 * A stand-in for child_process.spawn running the ask server: it reads the hello line, then answers
 * MCP requests the way OpenExtract AI's ask server does.
 */
function fakeServer({ overview = { content: [{ type: 'text', text: JSON.stringify(OVERVIEW) }] }, onCall = () => ({ content: [] }) } = {}) {
  const spawned = [];
  function spawn(command, args, options) {
    const proc = new EventEmitter();
    proc.exitCode = null;
    proc.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    proc.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
    const lines = [];
    let buffer = '';
    const reply = msg => setImmediate(() => proc.stdout.emit('data', JSON.stringify(msg) + '\n'));
    const exit = () => {
      if (proc.exitCode !== null) return;
      proc.exitCode = 0;
      setImmediate(() => proc.emit('exit', 0));
    };
    proc.stdin = Object.assign(new EventEmitter(), {
      write(chunk) {
        buffer += chunk;
        for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 1);
          lines.push(line);
          if (lines.length === 1) continue; // the hello line
          const msg = JSON.parse(line);
          if (msg.id === undefined) continue; // a notification
          const answer = result => reply({ jsonrpc: '2.0', id: msg.id, result });
          if (msg.method === 'initialize') answer({ instructions: "The ask server's own instructions." });
          else if (msg.method === 'tools/list') answer({ tools: TOOLS });
          else if (msg.method === 'tools/call' && msg.params.name === 'backup_overview') answer(overview);
          else if (msg.method === 'tools/call') {
            let result;
            try {
              result = onCall(msg.params);
            } catch (err) {
              if (!err.rpc) throw err;
              reply({ jsonrpc: '2.0', id: msg.id, error: err.rpc }); // a JSON-RPC error, as the token check gives
              continue;
            }
            answer(result);
          }
          else reply({ jsonrpc: '2.0', id: msg.id, error: { message: `No ${msg.method} here` } });
        }
        return true;
      },
      end: exit,
    });
    proc.kill = exit;
    spawned.push({ command, args, options, lines, proc, say: msg => proc.stdout.emit('data', JSON.stringify(msg) + '\n') });
    return proc;
  }
  return { spawn, spawned };
}

/**
 * A stand-in for @anthropic-ai/sdk: records every request and answers each from `turns`, in order.
 * A turn with `hold` waits after its first event until `hold` settles or the request is stopped.
 */
function fakeClaude({ turns = [], signIn = null } = {}) {
  const requests = [];
  const clients = [];
  class AnthropicError extends Error {}
  class APIError extends AnthropicError {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  class APIConnectionError extends APIError {}
  class Anthropic {
    static AnthropicError = AnthropicError;
    static APIError = APIError;
    static APIConnectionError = APIConnectionError;
    constructor(options) {
      this.options = options;
      clients.push(this);
      this.models = {
        retrieve: async id => {
          if (signIn) throw signIn;
          return { id };
        },
      };
      this.beta = { messages: { stream: (params, { signal } = {}) => {
        requests.push(structuredClone(params));
        const turn = turns.shift();
        if (!turn) throw new Error('the stand-in Claude has no answer left');
        return streamOf(turn, signal);
      } } };
    }
  }
  return { module: { default: Anthropic }, requests, clients, Anthropic };
}

function streamOf(turn, signal) {
  const events = [];
  for (const block of turn.content) {
    events.push({ type: 'content_block_start', content_block: block.type === 'text' ? { type: 'text', text: '' } : block });
    if (block.type === 'text') events.push({ type: 'content_block_delta', delta: { type: 'text_delta', text: block.text } });
  }
  const stopped = () => Object.assign(new Error('Request was aborted.'), { name: 'AbortError' });
  return {
    async *[Symbol.asyncIterator]() {
      for (const [i, event] of events.entries()) {
        if (signal?.aborted) throw stopped();
        yield event;
        if (i === 0 && turn.hold) {
          await new Promise(resolve => {
            signal?.addEventListener('abort', resolve, { once: true });
            turn.hold.then(resolve);
          });
        }
      }
      if (signal?.aborted) throw stopped();
    },
    finalMessage: async () => ({ model: turn.model ?? 'claude-opus-5-5', content: turn.content, stop_reason: turn.stop_reason, usage: turn.usage }),
  };
}

/** electron/ask.ts with the stand-ins in place of child_process and the SDK. */
function askWith({ server = fakeServer(), claude = fakeClaude() } = {}) {
  const { module } = loadElectronModule('ask', {
    child_process: { spawn: server.spawn },
    '@anthropic-ai/sdk': claude.module,
  });
  return module;
}

// Maren's iPhone, and its phone code
const UDID = '00008140-71766CB0FCFEEA02';
const PHONE = 'JN35Q4HN';
const MAREN = { backupDir: '/backups/maren', password: null, udid: UDID };

const standingOf = (extra = {}) => ({
  free: { left: 3, of: 3 }, keys: [], next: 'free', why: null, message: null,
  buy: 'https://www.openextract.app/ai/buy?phone=JN35-Q4HN', price: '$29', key_questions: 30, ...extra,
});

/**
 * A stand-in for openextract.app's relay (/api/ask/status and /question): records what's sent, and
 * answers from `standing` and `questions` (each a body for 200, or {status, body}).
 */
function fakeRelay({ standing = standingOf(), questions = [], unreachable = false, keyProblem = () => null } = {}) {
  const sent = [];
  let n = 0;
  const fetchFn = async (url, init) => {
    if (unreachable) throw new TypeError('fetch failed');
    const body = JSON.parse(init.body);
    sent.push({ url, body });
    const reply = (status, json) => ({ status, json: async () => json });
    if (url.endsWith('/status')) {
      const keys = body.keys.map(k => keyProblem(k) ? { problem: keyProblem(k) } : { id: 'k3f9x2', kind: 'phone', left: 30, of: 30 });
      return reply(200, { ...standing, ...(body.keys.length ? { keys, next: 'key' } : {}), gave_back: !!body.unanswered });
    }
    const next = questions.shift();
    if (next?.status) return reply(next.status, next.body);
    n++;
    return reply(200, next ?? { question: `pass-${n}-${'x'.repeat(40)}`, token: `OEAT1-token-${n}`, kind: 'free', left: { free: 3 - n }, ends: 1 });
  };
  return { fetchFn, sent };
}

/** A runner for a build that carries the ask server, with the events it sends to the window. */
function runnerWith(module, { resourcesPath = resourcesWithServer().dir, relay = fakeRelay(), statePath, testRelay } = {}) {
  const events = [];
  const log = [];
  const state = statePath ?? path.join(freshDir('settings'), 'ask.json');
  const runner = new module.AskRunner(
    { resourcesPath, isDev: false, aiHome: freshDir('ask-ai'), version: '1.2.3', statePath: state, fetchFn: relay.fetchFn, testRelay },
    (id, event) => events.push({ id, ...event }),
    line => log.push(line),
  );
  return { runner, events, log, relay, statePath: state };
}

const done = (events, n = 1) => waitFor(() => events.filter(e => e.type === 'done' || e.type === 'error').length >= n, { what: 'the answer to end' });
const textOf = events => events.filter(e => e.type === 'text').map(e => e.text).join('');

// ── Dates and suggestions ─────────────────────────────────────────────────

describe('the weekend in a suggestion', () => {
  const { lastWeekend, weekendWords } = askWith();
  const day = (y, m, d) => new Date(y, m - 1, d, 12, 0);
  const words = date => weekendWords(lastWeekend(date));

  test('on a weekday, the weekend just past', () => {
    assert.equal(words(day(2026, 12, 21)), 'December 19–20, 2026'); // a Monday
    assert.equal(words(day(2026, 12, 18)), 'December 12–13, 2026'); // a Friday
  });

  test('on a Saturday or Sunday, the weekend before', () => {
    assert.equal(words(day(2026, 12, 19)), 'December 12–13, 2026');
    assert.equal(words(day(2026, 12, 20)), 'December 12–13, 2026');
  });

  test('a weekend across two months or two years names both', () => {
    assert.equal(words(day(2026, 11, 2)), 'October 31 to November 1, 2026');
    assert.equal(words(day(2023, 1, 3)), 'December 31, 2022 to January 1, 2023');
  });
});

describe('suggestions', () => {
  const { suggestionsFor } = askWith();
  const now = new Date(2026, 11, 21, 9, 30); // Monday 21 December 2026

  const weekend = (overview, at = now) => suggestionsFor(overview, at).find(q => q.id === 'weekend').text;
  const year = (overview, at = now) => suggestionsFor(overview, at).find(q => q.id === 'year').text;

  test("three featured questions first, a year in review among them, and last weekend's with its dates", () => {
    const s = suggestionsFor(OVERVIEW, now);
    assert.deepEqual(s.filter(q => q.featured).map(q => q.id), ['nicest', 'year', 'most']);
    assert.deepEqual(s.slice(0, 3).map(q => q.id), ['nicest', 'year', 'most']);
    assert.equal(new Set(s.map(q => q.id)).size, s.length, 'each has its own id');
    assert.equal(weekend(OVERVIEW), 'What was I up to last weekend (December 19–20, 2026)?');
    assert.ok(s.some(q => q.text === "Show me all the addresses I've lived at."));
  });

  test("a backup whose messages end before last weekend gets its own last weekend", () => {
    const ended = { ...OVERVIEW, messages_to: '2026-06-30T18:00:00' }; // a Tuesday
    assert.equal(weekend(ended), 'What was I up to on the weekend of June 27–28, 2026?');
    const endedSunday = { ...OVERVIEW, messages_to: '2026-06-28T21:00:00' };
    assert.equal(weekend(endedSunday), 'What was I up to on the weekend of June 27–28, 2026?');
  });

  test('no message dates: last weekend', () => {
    assert.match(weekend({}), /^What was I up to last weekend \(December 19–20, 2026\)\?$/);
  });

  test("the year in review is the year up to today, or up to an older backup's last message", () => {
    assert.match(year(OVERVIEW), /last year in review: the highlights and happy moments, December 2025 to December 2026\.$/);
    assert.match(year({}), /December 2025 to December 2026\.$/);
    assert.match(year({ messages_to: '2021-03-08T12:00:00' }), /March 2020 to March 2021\.$/);
    assert.match(year({ messages_to: '2027-05-01T12:00:00' }), /December 2025 to December 2026\.$/, 'a clock set wrong on the iPhone');
  });

  test("the calendar's question only for a backup with events in its calendar", () => {
    const { forBackup } = loadTs('src/lib/ask.ts');
    const all = suggestionsFor(OVERVIEW, now);
    assert.deepEqual(forBackup(all, { calendar: true }), all);
    const without = forBackup(all, { calendar: false });
    assert.deepEqual(without.map(q => q.id), all.map(q => q.id).filter(id => id !== 'calendar'));
    assert.equal(without.length, all.length - 1);
  });

  test('after an answer, the ones not answered yet; one that failed, was stopped or was refused comes back', () => {
    const { notAnswered } = loadTs('src/lib/ask.ts');
    const s = suggestionsFor(OVERVIEW, now);
    const ids = turns => notAnswered(s, turns).slice(0, 3).map(q => q.id);
    const asked = suggestion => ({ role: 'user', suggestion });
    assert.deepEqual(ids([]), ['nicest', 'year', 'most']);
    assert.deepEqual(ids([asked('nicest'), { role: 'assistant' }]), ['year', 'most', 'weekend']);
    assert.deepEqual(ids([{ role: 'user' }, { role: 'assistant' }]), ['nicest', 'year', 'most'], 'a typed question uses none up');
    for (const how of [{ error: 'no' }, { stopped: true }, { limit: true }]) {
      assert.deepEqual(ids([asked('nicest'), { role: 'assistant', ...how }]), ['nicest', 'year', 'most'], JSON.stringify(how));
    }
    assert.deepEqual(ids(s.flatMap(q => [asked(q.id), { role: 'assistant' }])), []);
  });
});

describe('what Claude is told about today and the backup', () => {
  const { contextBlock } = askWith();
  const now = new Date(2026, 11, 21, 9, 5);

  test('the date and clock, the iPhone and its owner, when it was made and what its messages cover', () => {
    const text = contextBlock(OVERVIEW, now);
    assert.match(text, /^Today is Monday 21 December 2026, 09:05 \(.*UTC[+-]\d\d:\d\d\)\.\n/);
    assert.match(text, /The open backup is of iPhone 15 \(Maren Lindqvist\), made 9 December 2026\. Its messages run from 3 January 2019 to 20 December 2026\.$/);
  });

  test("a backup date after today, and a missing owner or device, are left out", () => {
    const text = contextBlock({ backup_date: '2027-01-01T10:00:00' }, now);
    assert.match(text, /The open backup is of an iPhone\.$/);
  });
});

// ── Whether a build has Ask ───────────────────────────────────────────────

describe('which builds have Ask', () => {
  const { askServerCommand } = askWith();

  test('a build without the ask server has none', () => {
    assert.equal(askServerCommand(freshDir('resources'), false), null);
    assert.equal(askServerCommand('', false), null);
  });

  test('a build that carries it runs it with no arguments', () => {
    const { dir, exe } = resourcesWithServer();
    assert.deepEqual(askServerCommand(dir, false), { command: exe, args: [] });
  });

  test('in development a named server is used, and a .py one only with its Python', () => {
    try {
      process.env.OPENEXTRACT_ASK_SERVER = '/dev/ask_server.py';
      assert.equal(askServerCommand('', true), null);
      process.env.OPENEXTRACT_ASK_PYTHON = '/dev/python';
      assert.deepEqual(askServerCommand('', true), { command: '/dev/python', args: ['/dev/ask_server.py'] });
      assert.equal(askServerCommand('', false), null, 'a packaged app ignores the development switch');
    } finally {
      delete process.env.OPENEXTRACT_ASK_SERVER;
      delete process.env.OPENEXTRACT_ASK_PYTHON;
    }
  });

  test("the runner of a build without it: not available, and starting says so", async () => {
    const { runner } = runnerWith(askWith(), { resourcesPath: freshDir('resources') });
    assert.equal(runner.available(), false);
    await assert.rejects(runner.start(MAREN), /doesn't include Ask/);
    assert.throws(() => runner.send('no-such-conversation', 'Hello?'), /has ended/);
    runner.cancel('no-such-conversation');
    runner.stop('no-such-conversation');
  });
});

// ── Phone codes and keys ──────────────────────────────────────────────────

describe('phone codes and keys', () => {
  const { phoneCode, showCode, keyIn, keyPhone, relayUrl } = askWith();

  test("an iPhone's phone code is the one OpenExtract AI and the store make", () => {
    for (const [udid, code] of [['00008140-71766CB0FCFEEA02', 'JN35Q4HN'], ['00008030-001259123e50802e', '7KQK9EK1'], [' 00008030-001259123E50802E ', '7KQK9EK1'], ['a'.repeat(40), 'T4N8Z5KG']]) {
      assert.equal(phoneCode(udid), code, udid);
    }
    assert.equal(phoneCode(''), null);
    assert.equal(phoneCode(null), null);
    assert.equal(showCode('JN35Q4HN'), 'JN35-Q4HN');
  });

  test('a key is found in what was pasted, and the iPhone it names read from it', () => {
    const key = keyVector.cases[0].key;
    assert.equal(keyIn(`Here is my OpenExtract AI key: ${key.slice(0, 30)}\n${key.slice(30)}.`), key);
    assert.equal(keyIn('hello'), null);
    assert.equal(keyPhone(key), '7F3KQ9M2');
    const anyPhone = aiKey.makeKey(aiKey.seedFrom(keyVector.seed), { name: 'Charles', kind: 'dev', issued: '2026-12-01', until: null, id: 'dev001' });
    assert.equal(keyPhone(anyPhone), null);
    assert.equal(keyPhone('OEAI1-!!!'), undefined);
  });

  test('questions go to openextract.app; in development a local relay can stand in', () => {
    assert.equal(relayUrl(false), 'https://www.openextract.app/api/ask');
    try {
      process.env.OPENEXTRACT_ASK_RELAY = 'http://127.0.0.1:8788/api/ask/';
      assert.equal(relayUrl(true), 'http://127.0.0.1:8788/api/ask');
      assert.equal(relayUrl(false), 'https://www.openextract.app/api/ask', 'a packaged app ignores it');
    } finally {
      delete process.env.OPENEXTRACT_ASK_RELAY;
    }
  });

  test("the date line and prompt are ones openextract.app's relay takes", () => {
    const { contextBlock, ASK_PROMPT } = askWith();
    assert.ok(allowed.prompts.includes(relayLib.sha256(ASK_PROMPT)),
      "Ask's prompt changed: add its hash to the relay's list with node scripts/ask-allowed.mjs (RELEASING.md)");
    assert.match(contextBlock({}), /^Today is [^\n]{8,120}\.\nThe open backup is of an iPhone\.$/);
  });
});

// ── Problems in words ─────────────────────────────────────────────────────

describe('what Ask says when something fails', () => {
  const { apiProblem } = askWith();
  const err = (status, message, type) => Object.assign(new Error(message), { status, ...(type ? { error: { type: 'error', error: { type, message } } } : {}) });

  test("openextract.app's own answers in its words, and the rest plainly", () => {
    assert.equal(apiProblem(err(503, 'Ask isn’t available right now. Please try again later.', 'openextract_unavailable')),
      'Ask isn’t available right now. Please try again later.');
    assert.equal(apiProblem(err(401, 'This question took too long and has ended. Ask it again.', 'openextract_question_ended')),
      'This question took too long and has ended. Ask it again.');
    assert.match(apiProblem(err(402, 'This question reached its limit.', 'openextract_question_limit')), /Try asking something narrower/);
    assert.match(apiProblem(err(413, 'FUNCTION_PAYLOAD_TOO_LARGE')), /fewer photos/);
    assert.match(apiProblem(err(429, 'rate_limit_error')), /too many questions/);
    assert.match(apiProblem(err(529, 'overloaded_error')), /busy/);
    assert.match(apiProblem(err(500, 'api_error')), /busy/);
    assert.match(apiProblem(new TypeError('fetch failed')), /Couldn't reach openextract\.app/);
  });

  test('anything else is quoted, cut short', () => {
    const said = apiProblem(err(400, 'x'.repeat(1000)));
    assert.match(said, /^Claude couldn't answer: x+$/);
    assert.ok(said.length < 340);
  });
});

// ── A whole question ──────────────────────────────────────────────────────

const lookUpTurns = () => [
  { content: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'birthday' } }],
    stop_reason: 'tool_use', usage: { input_tokens: 1000, output_tokens: 100 } },
  { content: [{ type: 'text', text: 'Theo wished you a happy birthday [msg:1:2].' }], stop_reason: 'end_turn',
    usage: { input_tokens: 2000, output_tokens: 50, cache_read_input_tokens: 1000 } },
];

describe('the panel open beside a backup, not used yet', () => {
  test("offers its questions from the backup's date, and starts, sends and writes nothing", async () => {
    const server = fakeServer();
    const claude = fakeClaude();
    const { runner, relay, statePath } = runnerWith(askWith({ server, claude }));
    const intro = runner.intro({ ...MAREN, made: '2026-06-30T10:00:00+00:00' }, new Date(2026, 11, 21, 9, 30));
    assert.equal(intro.model, 'claude-opus-5-5');
    assert.equal(intro.noticeRead, false);
    assert.match(intro.suggestions.find(q => q.id === 'year').text, /June 2025 to June 2026\.$/);
    assert.ok(runner.intro(null).suggestions.length > 3, 'a backup the app has no date for still gets questions');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(server.spawned.length, 0, "Ask's program isn't started");
    assert.equal(relay.sent.length, 0, "openextract.app isn't asked anything");
    assert.equal(claude.clients.length, 0);
    assert.ok(!fs.existsSync(statePath), "the computer gets no id until Ask is used");
    runner.stopAll();
  });
  test('two copies of the app open: neither loses a key, the notice or the card the other wrote', () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    const one = runnerWith(askWith(), { statePath }).runner;
    const two = runnerWith(askWith(), { statePath }).runner;
    one.readNotice(); // the first copy has read the file, and keeps what it said
    const saved = () => JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    const { install } = saved();
    const key = `OEAI1-${'A'.repeat(100)}`;
    fs.writeFileSync(statePath, JSON.stringify({ ...saved(), keys: [key], answered: 2 })); // a third added a key
    two.endSurvey('dismissed');
    one.readNotice();
    assert.deepEqual([saved().install, saved().keys, saved().answered, saved().survey], [install, [key], 2, 'dismissed']);
    assert.equal(typeof saved().notice, 'string');
  });


  test('knows when the notice was read on this computer, in an earlier run too', () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    const first = runnerWith(askWith(), { statePath }).runner;
    assert.equal(first.intro(MAREN).noticeRead, false);
    first.readNotice();
    assert.equal(first.intro(MAREN).noticeRead, true);
    assert.equal(runnerWith(askWith(), { statePath }).runner.intro(MAREN).noticeRead, true);
    fs.writeFileSync(statePath, '{ damaged');
    assert.equal(runnerWith(askWith(), { statePath }).runner.intro(MAREN).noticeRead, false);
  });

  test('knows when no question is left on this computer', () => {
    const { noneLeft } = loadTs('src/lib/ask.ts');
    const of = (left, keys = []) => noneLeft({ free: { left, of: 3 }, keys });
    assert.equal(of(1), false);
    assert.equal(of(0), true);
    assert.equal(of(0, [{ left: 4, of: 30 }]), false);
    assert.equal(of(0, [{ left: 0, of: 30 }]), true);
    assert.equal(of(0, [{ problem: 'That key has ended.', left: 4 }]), true);
  });
});

describe('a question, answered', () => {
  test('the backup opens in the ask server with its password on the first line, and nothing of Claude reaches it', async () => {
    const server = fakeServer();
    const claude = fakeClaude();
    const { runner, relay, statePath } = runnerWith(askWith({ server, claude }));
    process.env.ANTHROPIC_API_KEY = 'sk-ant-not-a-real-key';
    let started;
    try {
      started = await runner.start({ ...MAREN, password: 'the backup password' });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
    assert.equal(started.model, 'claude-opus-5-5');
    assert.equal(started.suggestions.length, 9);
    assert.equal(started.phone, 'JN35-Q4HN');
    assert.deepEqual(started.standing.free, { left: 3, of: 3 });
    assert.equal(started.noticeRead, false);
    const [{ command, args, options, lines }] = server.spawned;
    assert.match(command, /openextract-ask(\.exe)?$/);
    assert.deepEqual(args, []);
    assert.deepEqual(JSON.parse(lines[0]), { backup_dir: '/backups/maren', password: 'the backup password' });
    assert.deepEqual(Object.keys(options.env).filter(k => k.startsWith('ANTHROPIC_')), []);
    assert.ok(!Object.values(options.env).includes('the backup password'), 'the password is never in the environment');
    assert.equal(options.env.TMPDIR, options.cwd, 'the server works in its own folder');
    assert.ok(fs.existsSync(options.cwd));
    assert.equal(claude.clients.length, 0, 'no Claude until a question is asked');
    // openextract.app is asked what's left, with this computer's id and the iPhone's code: nothing else
    assert.equal(relay.sent.length, 1);
    assert.equal(relay.sent[0].url, 'https://www.openextract.app/api/ask/status');
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.match(saved.install, /^[0-9a-f]{32}$/);
    assert.deepEqual(relay.sent[0].body, { install: saved.install, phone: PHONE, keys: [], names_model: true });
    runner.stopAll();
    assert.ok(!fs.existsSync(options.cwd), "quitting deletes the server's folder at once");
  });

  test('the notice is read once on each computer, and the computer keeps its id', async () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    const first = runnerWith(askWith(), { statePath });
    assert.equal((await first.runner.start(MAREN)).noticeRead, false);
    first.runner.readNotice();
    first.runner.stopAll();
    const again = runnerWith(askWith(), { statePath });
    assert.equal((await again.runner.start(MAREN)).noticeRead, true);
    assert.equal(again.relay.sent[0].body.install, first.relay.sent[0].body.install);
    again.runner.stopAll();
  });

  test("a backup whose iPhone isn't known can't be asked about", async () => {
    const { runner } = runnerWith(askWith());
    await assert.rejects(runner.start({ backupDir: '/backups/maren', password: null }), /can't tell which iPhone/);
  });

  test("openextract.app out of reach: Ask still opens, and the question says what's wrong", async () => {
    const claude = fakeClaude();
    const { runner, events, log } = runnerWith(askWith({ claude }), { relay: fakeRelay({ unreachable: true }) });
    runner.readNotice();
    const started = await runner.start(MAREN);
    assert.equal(started.standing, null);
    assert.ok(log.some(l => /Couldn't reach openextract\.app/.test(l)));
    runner.send(started.id, 'Hello?');
    await done(events);
    assert.match(events.find(e => e.type === 'error').message, /Couldn't reach openextract\.app/);
    assert.equal(claude.requests.length, 0);
    runner.stopAll();
  });

  test('a look-up, then the answer: the question started at openextract.app, its pass for Claude, its token for the tools', async () => {
    const calls = [];
    const server = fakeServer({ onCall: params => {
      calls.push(params);
      return { content: [{ type: 'text', text: 'msg:1:2 Theo: Happy birthday!' }, { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] };
    } });
    const claude = fakeClaude({ turns: lookUpTurns() });
    const { runner, events, relay } = runnerWith(askWith({ server, claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, '  When was my birthday?  ');
    await done(events);

    assert.deepEqual(relay.sent.map(r => r.url.split('/').pop()), ['status', 'question'], 'nothing given back: it was answered');
    assert.deepEqual(relay.sent[1].body, relay.sent[0].body);
    assert.equal(claude.clients.length, 1);
    assert.deepEqual(claude.clients[0].options, { baseURL: 'https://www.openextract.app/api/ask', apiKey: null,
      authToken: `pass-1-${'x'.repeat(40)}`, maxRetries: 3 });
    assert.deepEqual(calls, [{ name: 'search', arguments: { query: 'birthday' }, _meta: { 'openextract/token': 'OEAT1-token-1' } }]);
    const [first, second] = claude.requests;
    assert.equal(first.model, 'claude-opus-5-5');
    assert.equal(first.max_tokens, 16000);
    assert.deepEqual(first.thinking, { type: 'adaptive' });
    assert.deepEqual(first.output_config, { effort: 'medium' });
    assert.deepEqual(first.cache_control, { type: 'ephemeral' });
    assert.deepEqual(first.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(first.fallbacks, 'default');
    assert.deepEqual(first.tools.map(t => t.name), ['backup_overview', 'search'], 'tools that open, save or show things are left out');
    assert.deepEqual(first.tools[1], relayLib.toolForClaude(TOOLS[1]), "the tool as the relay's list hashes it");
    assert.equal(first.system.length, 3);
    assert.equal(first.system[0].text, "The ask server's own instructions.");
    assert.deepEqual(first.system[1].cache_control, { type: 'ephemeral' });
    assert.match(first.system[2].text, /^Today is .*\nThe open backup is of iPhone 15 \(Maren Lindqvist\)/);
    assert.deepEqual(first.messages, [{ role: 'user', content: [{ type: 'text', text: 'When was my birthday?' }] }]);
    assert.deepEqual(second.messages.slice(1), [
      { role: 'assistant', content: lookUpTurns()[0].content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [
        { type: 'text', text: 'msg:1:2 Theo: Happy birthday!' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      ] }] },
    ], 'every block goes back as it came, and the look-up result follows it');

    assert.ok(events.some(e => e.type === 'tool' && e.name === 'search' && e.label === 'Searching'));
    assert.equal(textOf(events), 'Theo wished you a happy birthday [msg:1:2].');
    assert.deepEqual(events.find(e => e.type === 'standing').standing.free, { left: 2, of: 3 });
    const end = events.find(e => e.type === 'done');
    assert.equal(end.id, id);
    assert.deepEqual({ tools: end.tools, turns: end.turns, isError: end.isError, model: end.model },
      { tools: 1, turns: 2, isError: false, model: 'claude-opus-5-5' });
    runner.stopAll();
  });

  test("no question left: the panel is told why, and nothing is asked", async () => {
    const used = standingOf({ free: { left: 0, of: 3 }, next: null, why: 'free_used',
      message: 'The 3 free questions on this computer have been used. A key for this iPhone ($29) gives 30 questions.' });
    const claude = fakeClaude({ turns: [{ content: [{ type: 'text', text: 'Hi.' }], stop_reason: 'end_turn', usage: {} }] });
    const relay = fakeRelay({ questions: [{ status: 402, body: { error: { type: 'free_used', message: used.message }, status: used } }] });
    const { runner, events } = runnerWith(askWith({ claude }), { relay });
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'One more?');
    await waitFor(() => events.some(e => e.type === 'limit'), { what: 'the limit' });
    const limit = events.find(e => e.type === 'limit');
    assert.equal(limit.message, used.message);
    assert.equal(limit.standing.why, 'free_used');
    assert.equal(claude.requests.length, 0);
    // With a key, the next question starts with nothing left of the refused one
    runner.send(id, 'With a key.');
    await done(events);
    assert.deepEqual(claude.requests[0].messages, [{ role: 'user', content: [{ type: 'text', text: 'With a key.' }] }]);
    runner.stopAll();
  });

  test('a stopped answer is given back, and leaves nothing behind for the next question', async () => {
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const claude = fakeClaude({ turns: [
      { content: [{ type: 'text', text: 'Let me think about that for a long time' }], stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 10 }, hold },
      { content: [{ type: 'text', text: 'Short answer.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events, relay } = runnerWith(askWith({ claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'A long one.');
    await waitFor(() => events.some(e => e.type === 'text_start'), { what: 'the answer to begin' });
    runner.cancel(id);
    runner.send(id, 'A short one.');
    await done(events);
    release();
    assert.equal(events.filter(e => e.type === 'done').length, 1, 'the stopped answer reports nothing');
    assert.ok(!events.some(e => e.type === 'error'));
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'A short one.' }] }]);
    await waitFor(() => relay.sent.some(r => r.body.unanswered), { what: 'the stopped question to be given back' });
    assert.equal(relay.sent.find(r => r.body.unanswered).body.unanswered, `pass-1-${'x'.repeat(40)}`);
    assert.equal(relay.sent.filter(r => r.body.unanswered).length, 1, 'only the stopped one');
    runner.stopAll();
  });

  test('Claude refusing a question: said plainly, and the next question starts from before it', async () => {
    const claude = fakeClaude({ turns: [
      { content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 } },
      { content: [{ type: 'text', text: 'Sure.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'Something it will not answer.');
    await done(events);
    assert.match(textOf(events), /won't answer that one/);
    runner.send(id, 'Something else.');
    await done(events, 2);
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'Something else.' }] }]);
    runner.stopAll();
  });

  test("the ask server refusing the question's token ends the question", async () => {
    const server = fakeServer({ onCall: () => { throw Object.assign(new Error('refused'), { rpc: { code: -32010, message: "Ask's token was refused: the question has ended." } }); } });
    const claude = fakeClaude({ turns: lookUpTurns() });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'When was my birthday?');
    await done(events);
    assert.equal(events.find(e => e.type === 'error').message, 'This question took too long and has ended. Ask it again.');
    assert.equal(claude.requests.length, 1);
    runner.stopAll();
  });

  test('a conversation too long to send starts afresh at the next question', async () => {
    const server = fakeServer({ onCall: () => ({ content: [{ type: 'image', mimeType: 'image/jpeg', data: 'A'.repeat(2_600_000) }] }) });
    const claude = fakeClaude({ turns: [...lookUpTurns(), { content: [{ type: 'text', text: 'Fine.' }], stop_reason: 'end_turn', usage: {} }] });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'Show me everything.');
    await done(events);
    runner.send(id, 'And now?');
    await done(events, 2);
    assert.ok(events.some(e => e.type === 'fresh'));
    assert.deepEqual(claude.requests[2].messages, [{ role: 'user', content: [{ type: 'text', text: 'And now?' }] }]);
    runner.stopAll();
  });

  test("a look-up's text is cut to what openextract.app takes", async () => {
    const server = fakeServer({ onCall: () => ({ content: [{ type: 'text', text: 'y'.repeat(500_000) }] }) });
    const claude = fakeClaude({ turns: lookUpTurns() });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'Everything?');
    await done(events);
    const sent = claude.requests[1].messages[2].content[0].content[0].text;
    assert.ok(sent.length < 400_000);
    assert.match(sent, /cut short here/);
    runner.stopAll();
  });

  test("an encrypted backup the ask server couldn't open: says to open it again with its password", async () => {
    const server = fakeServer({ overview: { isError: true, content: [{ type: 'text', text: "This backup is encrypted and wasn't opened: no password." }] } });
    const { runner } = runnerWith(askWith({ server }));
    await assert.rejects(runner.start({ ...MAREN, backupDir: '/backups/locked' }), /open it again with its password/);
  });

  test('a look-up that fails goes back to Claude as an error, and the answer goes on', async () => {
    const server = fakeServer({ onCall: () => ({ isError: true, content: [{ type: 'text', text: 'Search needs at least two letters.' }] }) });
    const claude = fakeClaude({ turns: [
      { content: [{ type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'x' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } },
      { content: [{ type: 'text', text: 'Nothing found.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'x?');
    await done(events);
    assert.deepEqual(claude.requests[1].messages[2].content[0],
      { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Search needs at least two letters.' }], is_error: true });
    assert.equal(textOf(events), 'Nothing found.');
    runner.stopAll();
  });

  test('an empty question is refused before anything is asked', async () => {
    const claude = fakeClaude();
    const { runner, relay } = runnerWith(askWith({ claude }));
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    assert.throws(() => runner.send(id, '   '), /Ask something/);
    assert.equal(claude.requests.length, 0);
    assert.equal(relay.sent.length, 1, 'no question started');
    runner.stopAll();
  });
});

// ── Who answers, and who the person is told gets their questions ──────────

const said = (id, label, maker, runs_on) => ({ id, label, maker, runs_on, through: 'Vercel', no_keeping: true, no_training: true });
const DEEPSEEK = said('deepseek', 'DeepSeek V4.1 Flash', 'DeepSeek', 'Baseten');
const MISTRAL = said('mistral', 'Mistral 5 Flash', 'Mistral', 'Mistral');
const OPUS = { id: 'opus', label: 'Claude Opus 5.5', maker: 'Anthropic', runs_on: 'Anthropic', through: null };
const CHOICE = { model: DEEPSEEK, models: [DEEPSEEK, MISTRAL] };
const passFor = (model, n = 1) => ({ question: `pass-${n}-${'x'.repeat(40)}`, token: `OEAT1-token-${n}`, kind: 'free', left: { free: 2 }, ends: 1, model });
const short = (text = 'Fine.') => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: {} });

describe('who answers', () => {
  test("a relay that doesn't say: Claude Opus 5.5, from Anthropic", async () => {
    const { runner } = runnerWith(askWith());
    const started = await runner.start(MAREN);
    assert.deepEqual(started.who, { ...OPUS, to: 'Anthropic' });
    assert.deepEqual([started.choices, started.direct, started.problem, started.meaning], [[], false, null, null]);
    assert.deepEqual(runner.intro(MAREN).who, started.who);
    runner.stopAll();
  });

  test("nothing is asked until the notice was read for the company that gets it, and Anthropic's doesn't count for another", async () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    // Read before the app kept whom it was about: that was Anthropic
    fs.writeFileSync(statePath, JSON.stringify({ install: 'ab'.repeat(16), keys: [], notice: '2026-12-22T09:00:00.000Z', answered: 0 }));
    const claude = fakeClaude({ turns: [short()] });
    const relay = fakeRelay({ standing: standingOf({ model: DEEPSEEK }), questions: [passFor(DEEPSEEK)] });
    const { runner, events } = runnerWith(askWith({ claude }), { relay, statePath });
    assert.equal(runner.intro(MAREN).noticeRead, true);
    const started = await runner.start(MAREN);
    assert.deepEqual([started.who.label, started.who.to, started.noticeRead], ['DeepSeek V4.1 Flash', 'Baseten through Vercel', false]);
    runner.send(started.id, 'Who came?');
    await waitFor(() => events.some(e => e.type === 'notice'), { what: 'the notice' });
    assert.equal(events.find(e => e.type === 'notice').who.to, 'Baseten through Vercel');
    assert.deepEqual([relay.sent.length, claude.requests.length], [1, 0], 'no question was even started');
    runner.readNotice('Baseten through Vercel');
    runner.send(started.id, 'Who came?');
    await done(events);
    assert.equal(claude.requests.length, 1);
    runner.stopAll();
    // Kept, with who answers, for the panel's first look next time
    const later = runnerWith(askWith(), { statePath }).runner.intro(MAREN);
    assert.deepEqual([later.who.to, later.noticeRead], ['Baseten through Vercel', true]);
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')).noticeFor, ['Anthropic', 'Baseten through Vercel']);
  });

  test('the relay changing models under an open conversation: the question goes back unsent until the new notice is read', async () => {
    const claude = fakeClaude({ turns: [short()] });
    const relay = fakeRelay({ standing: standingOf({ model: OPUS }), questions: [passFor(DEEPSEEK), passFor(DEEPSEEK, 2)] });
    const { runner, events } = runnerWith(askWith({ claude }), { relay });
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'Who came?');
    await waitFor(() => events.some(e => e.type === 'notice') && relay.sent.some(r => r.body.unanswered), { what: 'the question to be given back' });
    assert.equal(claude.requests.length, 0);
    assert.equal(relay.sent.find(r => r.body.unanswered).body.unanswered, passFor(DEEPSEEK).question);
    runner.readNotice('Baseten through Vercel');
    runner.send(id, 'Who came?');
    await done(events);
    assert.equal(claude.requests.length, 1);
    runner.stopAll();
  });

  test('a choice: kept on this computer, sent with each question, and a new one starts the conversation over', async () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    const claude = fakeClaude({ turns: [short('One.'), short('Two.')] });
    const server = fakeServer();
    const relay = fakeRelay({ standing: standingOf(CHOICE), questions: [passFor(DEEPSEEK), passFor(MISTRAL, 2)] });
    const { runner, events } = runnerWith(askWith({ claude, server }), { relay, statePath });
    runner.readNotice('Baseten through Vercel');
    const { id, choices } = await runner.start(MAREN);
    assert.deepEqual(choices.map(c => c.id), ['deepseek', 'mistral']);
    runner.send(id, 'First');
    await done(events);
    assert.equal('model' in relay.sent[1].body, false, "the relay's usual one, until another is chosen");
    const now = await runner.setModel(id, 'mistral');
    assert.deepEqual([now.who.label, now.noticeRead], ['Mistral 5 Flash', false]);
    runner.readNotice(now.who.to);
    runner.send(id, 'Second');
    await done(events, 2);
    assert.equal(relay.sent.at(-1).body.model, 'mistral');
    assert.deepEqual(claude.requests[1].messages.map(m => m.content[0].text), ['Second'], "without the other model's conversation");
    assert.equal(server.spawned.length, 1, 'the backup stays open');
    await assert.rejects(runner.setModel(id, 'opus'), /isn't offered/);
    runner.stopAll();
    const again = runnerWith(askWith(), { statePath, relay: fakeRelay({ standing: standingOf(CHOICE) }) }).runner;
    assert.equal((await again.start(MAREN)).who.id, 'mistral');
    again.stopAll();
    // No longer offered: whichever the relay uses
    const gone = runnerWith(askWith(), { statePath }).runner;
    assert.equal((await gone.start(MAREN)).who.id, 'opus');
    gone.stopAll();
  });

  test('what goes wrong names who was asked', () => {
    const { apiProblem, whoFrom } = askWith();
    const err = (status, message) => Object.assign(new Error(message), { status, error: { error: { type: 'api_error', message } } });
    assert.match(apiProblem(err(503, 'x'), whoFrom(DEEPSEEK)), /^DeepSeek V4\.1 Flash is busy/);
    assert.match(apiProblem(err(400, 'x'), whoFrom(DEEPSEEK)), /^DeepSeek V4\.1 Flash couldn't answer: x/);
    assert.equal(apiProblem(err(502, 'Couldn’t reach Mistral 5 Flash. Try again in a minute.')), 'Couldn’t reach Mistral 5 Flash. Try again in a minute.');
    for (const bad of [null, {}, { ...DEEPSEEK, label: '' }, { ...DEEPSEEK, runs_on: 5 }]) assert.equal(whoFrom(bad), null);
  });

  test('the words: who made it, whose computers run it, who passes it on, and only what the relay asks for', () => {
    const { noticeWords, footerWords, CLAUDE } = loadTs('src/lib/ask.ts');
    const { whoFrom, CLAUDE: MAIN } = askWith();
    assert.deepEqual(CLAUDE, MAIN, 'the window and the app fall back to the same one');
    const claude = noticeWords(CLAUDE).join(' ');
    assert.match(claude, /^Claude, an AI made by Anthropic, answers your questions\. .* goes to Anthropic through openextract\.app\./);
    assert.match(claude, /only counts questions\. Anthropic doesn't use them to train its models\. Nothing else/);
    assert.equal(footerWords(CLAUDE), 'Your question and the parts of the backup Claude reads to answer it go to Anthropic through openextract.app, which keeps none of it.');
    const open = noticeWords(whoFrom(DEEPSEEK)).join(' ');
    assert.match(open, /^DeepSeek V4\.1 Flash, an AI model made by DeepSeek, .* goes to Baseten, the company whose computers run it, through openextract\.app and Vercel\./);
    assert.match(open, /Every request asks that none of it be kept or used for training\. DeepSeek gets none of it\./);
    assert.doesNotMatch(open, /Anthropic|Claude/);
    const { no_keeping, no_training, ...unsaid } = DEEPSEEK;
    assert.doesNotMatch(noticeWords(whoFrom(unsaid)).join(' '), /kept or used|training/, 'no promise the relay did not make');
    const direct = noticeWords(whoFrom(MISTRAL), true).join(' ');
    assert.match(direct, /goes to Mistral through Vercel\./);
    assert.doesNotMatch(direct + footerWords(whoFrom(MISTRAL), true), /openextract\.app/);
  });
});

describe("the test build's own relay (OpenExtract Ask Preview)", () => {
  test('a whole question: the real SDK, the relay as packaged, and the gateway; nothing goes to openextract.app', async t => {
    const { writeRelay } = await import('./package-ask-preview.mjs');
    const folder = path.join(freshDir('resources'), 'ask-relay');
    writeRelay(folder, { seed: keyVector.seed });
    // The stand-in ask server's own instructions and tools, as ask-allowed.mjs would list them
    fs.writeFileSync(path.join(folder, 'api', 'ask-allowed.json'), JSON.stringify({ prompts: allowed.prompts,
      instructions: [relayLib.sha256("The ask server's own instructions.")], tools: TOOLS.map(x => relayLib.toolHash(relayLib.toolForClaude(x))) }));
    const asked = [];
    const sse = events => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
    const reply = (block, delta, stop) => sse([
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'deepseek/deepseek-v4.1-flash-1214', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }]);
    const replies = [
      reply({ type: 'tool_use', id: 'call_1', name: 'search', input: {} }, { type: 'input_json_delta', partial_json: '{"query":"party"}' }, 'tool_use'),
      reply({ type: 'text', text: '' }, { type: 'text_delta', text: 'Theo came.' }, 'end_turn')];
    const relay = createRequire(path.join(folder, 'x.js'))('./relay.js').createRelay({ findKey: () => 'vck-test', fetchFn: async (url, init) => {
      asked.push({ url, key: init.headers['x-api-key'], body: JSON.parse(init.body) });
      return new Response(replies.shift(), { status: 200 });
    } });
    t.after(relay.stop);
    const calls = [];
    const server = fakeServer({ onCall: params => { calls.push(params); return { content: [{ type: 'text', text: 'msg:1:2 Theo: On my way!' }] }; } });
    const { module } = loadElectronModule('ask', { child_process: { spawn: server.spawn }, '@anthropic-ai/sdk': require('@anthropic-ai/sdk') });
    const fetched = [];
    const { runner, events } = runnerWith(module, { testRelay: relay, relay: { fetchFn: (url, init) => { fetched.push(url); return fetch(url, init); } } });
    const intro = runner.intro(MAREN);
    assert.deepEqual([intro.who.label, intro.choices.length, intro.direct, intro.noticeRead], ['DeepSeek V4.1 Flash', 2, true, false]);
    runner.readNotice(intro.who.to);
    const started = await runner.start(MAREN);
    assert.deepEqual([started.who.id, started.standing.free.of], ['deepseek', 1000]);
    runner.send(started.id, 'Who came to the party?');
    await done(events);
    assert.equal(events.find(e => e.type === 'error'), undefined);
    assert.equal(textOf(events), 'Theo came.');
    assert.match(calls[0]._meta['openextract/token'], /^OEAT1-/);
    assert.deepEqual(asked.map(a => [a.url, a.key, a.body.model, a.body.providerOptions.gateway.only]),
      Array(2).fill(['https://ai-gateway.vercel.sh/v1/messages', 'vck-test', 'deepseek/deepseek-v4.1-flash-1214', ['baseten']]));
    assert.ok(fetched.length >= 2 && fetched.every(u => u.startsWith('http://127.0.0.1:')));
    runner.stopAll();
  });
});

describe('searching by meaning: how far the backup has been read', () => {
  const meaning = params => ({ jsonrpc: '2.0', method: 'notifications/openextract/meaning', params });

  test("the ask server's word reaches the panel; anything else it says unasked is left alone", async () => {
    const server = fakeServer();
    const { runner, events } = runnerWith(askWith({ server }));
    const starting = runner.start(MAREN);
    server.spawned[0].say(meaning({ state: 'reading', done: 5, total: 100 }));
    const started = await starting;
    assert.deepEqual(started.meaning, { state: 'reading', done: 5, total: 100 }, 'said while the backup was opening');
    server.spawned[0].say({ jsonrpc: '2.0', method: 'notifications/progress', params: { state: 'reading' } });
    server.spawned[0].say(meaning({ state: 'nonsense' }));
    server.spawned[0].say(meaning({ state: 'reading', done: 43, total: 'many' }));
    server.spawned[0].say(meaning({ state: 'ready', done: 100, total: 100 }));
    assert.deepEqual(events.filter(e => e.type === 'meaning').slice(1).map(({ id, ...e }) => [id === started.id, e]), [
      [true, { type: 'meaning', state: 'reading', done: 43, total: 0 }], [true, { type: 'meaning', state: 'ready', done: 100, total: 100 }]]);
    runner.stopAll();
  });

  test('in words, only while it reads', () => {
    const { meaningWords } = loadTs('src/lib/ask.ts');
    assert.equal(meaningWords({ state: 'reading', done: 43, total: 100 }), "Learning what this backup's messages mean: 43%. Ask works meanwhile.");
    assert.match(meaningWords({ state: 'reading', done: 0, total: 0 }), / 0%/);
    assert.match(meaningWords({ state: 'reading', done: 100, total: 100 }), / 99%/, "not done until it says it's ready");
    for (const m of [null, { state: 'ready', done: 1, total: 1 }, { state: 'off', done: 0, total: 0 }]) assert.equal(meaningWords(m), null);
  });
});

describe('counting answers for "Was Ask useful?"', () => {
  const fine = () => ({ content: [{ type: 'text', text: 'Fine.' }], stop_reason: 'end_turn', usage: {} });
  const surveys = events => events.filter(e => e.type === 'survey').length;
  const kept = file => JSON.parse(fs.readFileSync(file, 'utf8'));

  test('due at the third answer, across restarts, and then nothing more is counted', async () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    const first = runnerWith(askWith({ claude: fakeClaude({ turns: [fine(), fine()] }) }), { statePath });
    first.runner.readNotice();
    const one = await first.runner.start(MAREN);
    for (const n of [1, 2]) {
      first.runner.send(one.id, `Question ${n}`);
      await done(first.events, n);
    }
    assert.equal(surveys(first.events), 0);
    assert.equal(first.runner.intro(MAREN).survey, false);
    assert.equal(kept(statePath).answered, 2);
    first.runner.stopAll();

    const again = runnerWith(askWith({ claude: fakeClaude({ turns: [fine(), fine()] }) }), { statePath });
    assert.equal(again.runner.intro(MAREN).survey, false);
    const two = await again.runner.start(MAREN);
    again.runner.send(two.id, 'Question 3');
    await done(again.events);
    assert.deepEqual(again.events.slice(-2).map(e => e.type), ['done', 'survey'], 'after the answer has ended');
    again.runner.send(two.id, 'Question 4');
    await done(again.events, 2);
    assert.equal(surveys(again.events), 1);
    assert.equal(kept(statePath).answered, 3);
    again.runner.stopAll();
    // Neither sent nor closed: still waiting next time
    assert.equal(runnerWith(askWith(), { statePath }).runner.intro(MAREN).survey, true);
  });

  for (const how of ['sent', 'dismissed']) {
    test(`${how}: it never comes back, and the keys and notice kept here stay`, async () => {
      const statePath = path.join(freshDir('settings'), 'ask.json');
      const install = 'ab'.repeat(16);
      fs.writeFileSync(statePath, JSON.stringify({ install, keys: [keyVector.cases[0].key], notice: '2026-12-22T09:00:00.000Z', answered: 3 }));
      const { runner } = runnerWith(askWith(), { statePath });
      assert.equal(runner.intro(MAREN).survey, true);
      runner.endSurvey(how);
      assert.equal(runner.intro(MAREN).survey, false);
      const later = runnerWith(askWith({ claude: fakeClaude({ turns: [fine()] }) }), { statePath });
      assert.equal(later.runner.intro(MAREN).survey, false);
      const { id } = await later.runner.start(MAREN);
      later.runner.send(id, 'One more');
      await done(later.events);
      assert.equal(surveys(later.events), 0);
      later.runner.stopAll();
      assert.deepEqual(kept(statePath), { install, keys: [keyVector.cases[0].key], notice: '2026-12-22T09:00:00.000Z', answered: 3, survey: how });
    });
  }

  test("stopped, failed, refused and never-started questions don't count", async () => {
    const statePath = path.join(freshDir('settings'), 'ask.json');
    fs.writeFileSync(statePath, JSON.stringify({ install: 'ab'.repeat(16), keys: [], notice: '2026-12-22T09:00:00.000Z', answered: 2 }));
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const claude = fakeClaude({ turns: [
      { content: [], stop_reason: 'refusal', usage: {} },
      { ...fine(), hold },
      // then none left: the stand-in Claude fails
    ] });
    const used = standingOf({ free: { left: 0, of: 3 }, next: null, why: 'free_closed', message: 'The free questions for this first round are used up.' });
    const relay = fakeRelay({ questions: [undefined, undefined, undefined, { status: 402, body: { error: { type: 'free_closed', message: used.message }, status: used } }] });
    const { runner, events } = runnerWith(askWith({ claude }), { relay, statePath });
    runner.readNotice();
    const { id } = await runner.start(MAREN);
    runner.send(id, 'Refused');
    await done(events);
    runner.send(id, 'Stopped');
    await waitFor(() => events.filter(e => e.type === 'text_start').length >= 2, { what: 'the answer to begin' });
    runner.cancel(id);
    release();
    runner.send(id, 'Failed');
    await waitFor(() => events.some(e => e.type === 'error'), { what: 'the failure' });
    runner.send(id, 'None left');
    await waitFor(() => events.some(e => e.type === 'limit'), { what: 'the limit' });
    const limit = events.find(e => e.type === 'limit');
    assert.equal(limit.message, used.message);
    assert.equal(limit.standing.why, 'free_closed', 'a reason newer than the app reaches the panel as it came');
    assert.equal(surveys(events), 0);
    assert.equal(kept(statePath).answered, 2);
    runner.stopAll();
  });
});

describe('keys entered in Ask', () => {
  const seed = aiKey.seedFrom(keyVector.seed);
  const keyFor = (phone, id = 'k3f9x2') => aiKey.makeKey(seed, { name: 'Sarah Jones', kind: 'phone', issued: '2026-12-21', until: null, id, phone });

  test("a good key is kept on this computer and sent with this iPhone's questions; another iPhone's isn't", async () => {
    const mine = keyFor(PHONE);
    const theirs = keyFor('7KQK9EK1', 'zz9y8x');
    const relay = fakeRelay({ keyProblem: k => (k === theirs ? 'That key is for another iPhone. Each iPhone needs its own key.' : null) });
    const { runner, events, statePath } = runnerWith(askWith({ claude: fakeClaude({ turns: lookUpTurns().slice(1) }) }), { relay });
    runner.readNotice();
    const { id } = await runner.start(MAREN);

    assert.deepEqual(await runner.addKey(id, 'hello'), { problem: "That isn't an OpenExtract AI key: those start with OEAI1-. Copy the whole key again." });
    assert.match((await runner.addKey(id, theirs)).problem, /another iPhone/);
    const added = await runner.addKey(id, `Here is my OpenExtract AI key: ${mine}`);
    assert.equal(added.standing.next, 'key');
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')).keys, [mine]);
    // It was checked on its own first, then kept
    assert.deepEqual(relay.sent.slice(-2).map(r => r.body.keys), [[mine], [mine]]);

    runner.send(id, 'With my key.');
    await done(events);
    assert.deepEqual(relay.sent.find(r => r.url.endsWith('/question')).body.keys, [mine]);
    runner.stopAll();

    // On another iPhone's backup, this key isn't sent
    const other = runnerWith(askWith(), { statePath });
    await other.runner.start({ ...MAREN, udid: '00008030-001259123e50802e' });
    assert.deepEqual(other.relay.sent[0].body.keys, []);
    other.runner.stopAll();
  });
});

// ── The window's side ─────────────────────────────────────────────────────

describe("the window's Ask bridge (src/lib/ask.ts)", () => {
  test("what's left, in a few words", () => {
    const { leftWords } = loadTs('src/lib/ask.ts');
    const st = (extra = {}) => ({ free: { left: 3, of: 3 }, keys: [], next: 'free', why: null, ...extra });
    assert.equal(leftWords(null), null);
    assert.equal(leftWords(st()), '3 of 3 free questions left');
    assert.equal(leftWords(st({ keys: [{ id: 'a', left: 29, of: 30 }], next: 'key' })), '29 questions left on your key');
    assert.equal(leftWords(st({ keys: [{ id: 'a', left: 0, of: 30 }], free: { left: 2, of: 3 } })), '2 of 3 free questions left');
    assert.equal(leftWords(st({ keys: [{ id: 'a', left: 0, of: 30 }], free: { left: 0, of: 3 }, next: null, why: 'key_used' })), 'No questions left on your key');
    // Refused for the network's count: this computer's own free questions are still there
    assert.equal(leftWords(st({ free: { left: 2, of: 3 }, next: null, why: 'free_network' })), '2 of 3 free questions left');
    assert.equal(leftWords(st({ free: { left: 0, of: 3 }, next: null, why: 'free_used' })), 'Free questions used');
  });

  test('is the preload bridge when there is one, else nothing', () => {
    const bridge = { available: async () => false };
    globalThis.window = { openextract: { ask: bridge } };
    assert.equal(loadTs('src/lib/ask.ts').askApi(), bridge);
    globalThis.window = { openextract: {} };
    assert.equal(loadTs('src/lib/ask.ts').askApi(), null);
    delete globalThis.window;
  });
});

describe('refs in an answer become chips (src/components/ask/askRefs.ts)', () => {
  const { findRefs, parseRef } = loadTs('src/components/ask/askRefs.ts');

  test('bare, bracketed and back-quoted refs, each record once, in order', () => {
    const refs = findRefs('Theo wrote [msg:17:4521, msg:17:4522] and called `call:4`; see also msg:17:4521 and vm:A-1B2C.9.');
    assert.deepEqual(refs.map(r => r.key), ['message:4521', 'message:4522', 'call:4', 'voicemail:A-1B2C.9']);
  });

  test("a WhatsApp person key isn't an item; conversations and contacts open their screens", () => {
    assert.equal(parseRef('wa:15551234567'), null);
    assert.equal(parseRef('wa:3:88').key, 'whatsapp:88');
    assert.deepEqual(parseRef('chat:12').opens, { tab: 'messages', chatId: 12 });
    assert.deepEqual(parseRef('contact:7').opens, { tab: 'contacts', contactId: 7 });
    assert.equal(parseRef('event:3').card, false);
    assert.deepEqual(findRefs('No refs here: msg:abc, (just words), [1, 2].'), []);
  });
});
