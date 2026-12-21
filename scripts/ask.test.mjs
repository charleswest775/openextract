// Tests for Ask (electron/ask.ts, src/lib/ask.ts, src/components/ask/askRefs.ts): the questions it
// offers with their dates written out, what it tells Claude about today and the backup, when a build
// has Ask at all, what it says when the Claude API fails, the refs it turns into chips, and whole
// questions answered by a stand-in ask server and a stand-in Claude (no network, no Python).
// Run with: node --test scripts/ask.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { loadTs } from './test-helpers/load-ts.mjs';
import { loadElectronModule, freshDir, waitFor } from './test-helpers/electron-env.mjs';

// Ask's work folders go in the temp folder, and a new runner tidies old ones there: keep both here.
const tmp = freshDir('tmp');
process.env.TMPDIR = tmp;
process.env.TMP = tmp;
process.env.TEMP = tmp;
for (const name of ['OPENEXTRACT_ASK_SERVER', 'OPENEXTRACT_ASK_PYTHON', 'OPENEXTRACT_ASK_MODEL', 'OPENEXTRACT_ASK_QUESTION_CAP', 'OPENEXTRACT_ASK_TEST_API']) {
  delete process.env[name];
}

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
          else if (msg.method === 'tools/call') answer(onCall(msg.params));
          else reply({ jsonrpc: '2.0', id: msg.id, error: { message: `No ${msg.method} here` } });
        }
        return true;
      },
      end: exit,
    });
    proc.kill = exit;
    spawned.push({ command, args, options, lines, proc });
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

/** A runner for a build that carries the ask server, with the events it sends to the window. */
function runnerWith(module, { resourcesPath = resourcesWithServer().dir } = {}) {
  const events = [];
  const log = [];
  const runner = new module.AskRunner(
    { resourcesPath, isDev: false, aiHome: freshDir('ask-ai'), version: '1.2.3' },
    (id, event) => events.push({ id, ...event }),
    line => log.push(line),
  );
  return { runner, events, log };
}

const done = (events, n = 1) => waitFor(() => events.filter(e => e.type === 'done' || e.type === 'error').length >= n, { what: 'the answer to end' });
const textOf = events => events.filter(e => e.type === 'text').map(e => e.text).join('');

// ── Dates and suggestions ─────────────────────────────────────────────────

describe('the weekend in a suggestion', () => {
  const { lastWeekend, weekendWords } = askWith();
  const day = (y, m, d) => new Date(y, m - 1, d, 12, 0);
  const words = date => weekendWords(lastWeekend(date));

  test('on a weekday, the weekend just past', () => {
    assert.equal(words(day(2026, 12, 21)), 'Saturday 19 and Sunday 20 December 2026'); // a Monday
    assert.equal(words(day(2026, 12, 18)), 'Saturday 12 and Sunday 13 December 2026'); // a Friday
  });

  test('on a Saturday or Sunday, the weekend before', () => {
    assert.equal(words(day(2026, 12, 19)), 'Saturday 12 and Sunday 13 December 2026');
    assert.equal(words(day(2026, 12, 20)), 'Saturday 12 and Sunday 13 December 2026');
  });

  test('a weekend across two months or two years names both', () => {
    assert.equal(words(day(2026, 11, 2)), 'Saturday 31 October and Sunday 1 November 2026');
    assert.equal(words(day(2023, 1, 3)), 'Saturday 31 December 2022 and Sunday 1 January 2023');
  });
});

describe('suggestions', () => {
  const { suggestionsFor } = askWith();
  const now = new Date(2026, 11, 21, 9, 30); // Monday 21 December 2026

  test("three featured questions first, last weekend's with its dates", () => {
    const s = suggestionsFor(OVERVIEW, now);
    assert.equal(s.length, 8);
    assert.deepEqual(s.map(q => !!q.featured), [true, true, true, false, false, false, false, false]);
    assert.equal(s[2].text, 'What was I up to last weekend (Saturday 19 and Sunday 20 December 2026)?');
    assert.ok(s.some(q => q.text === "Show me all the addresses I've lived at."));
  });

  test("a backup whose messages end before last weekend gets its own last weekend", () => {
    const ended = { ...OVERVIEW, messages_to: '2026-06-30T18:00:00' }; // a Tuesday
    assert.equal(suggestionsFor(ended, now)[2].text, 'What was I up to on the weekend of Saturday 27 and Sunday 28 June 2026?');
    const endedSunday = { ...OVERVIEW, messages_to: '2026-06-28T21:00:00' };
    assert.equal(suggestionsFor(endedSunday, now)[2].text, 'What was I up to on the weekend of Saturday 27 and Sunday 28 June 2026?');
  });

  test('no message dates: last weekend', () => {
    assert.match(suggestionsFor({}, now)[2].text, /^What was I up to last weekend \(Saturday 19 and Sunday 20 December 2026\)\?$/);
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
    await assert.rejects(runner.start({ backupDir: '/backups/one', password: null }), /doesn't include Ask/);
    assert.throws(() => runner.send('no-such-conversation', 'Hello?'), /has ended/);
    runner.cancel('no-such-conversation');
    runner.stop('no-such-conversation');
  });
});

// ── The Claude API's problems in words ────────────────────────────────────

describe('what Ask says when the Claude API fails', () => {
  const { apiProblem } = askWith();
  const err = (status, message) => Object.assign(new Error(message), { status });

  test('no credits, no sign-in, busy, too many questions, no connection', () => {
    assert.match(apiProblem(err(400, 'Your credit balance is too low to access the Anthropic API.')), /no API credits left/);
    assert.match(apiProblem(err(401, 'invalid x-api-key')), /ant auth login/);
    assert.match(apiProblem(new Error('Could not resolve authentication method. Expected either apiKey or authToken to be set.')), /ant auth login/);
    assert.match(apiProblem(err(429, 'rate_limit_error')), /too many questions/);
    assert.match(apiProblem(err(529, 'overloaded_error')), /busy/);
    assert.match(apiProblem(err(500, 'api_error')), /busy/);
    assert.match(apiProblem(new TypeError('fetch failed')), /Couldn't reach Claude/);
  });

  test('anything else is quoted, cut short', () => {
    const said = apiProblem(err(400, 'x'.repeat(1000)));
    assert.match(said, /^Claude couldn't answer: x+$/);
    assert.ok(said.length < 340);
  });
});

// ── A whole question ──────────────────────────────────────────────────────

describe('a question, answered', () => {
  test('the backup opens in the ask server with its password on the first line, and nothing of Claude reaches it', async () => {
    const server = fakeServer();
    const claude = fakeClaude();
    const { runner } = runnerWith(askWith({ server, claude }));
    process.env.ANTHROPIC_API_KEY = 'sk-ant-not-a-real-key';
    let started;
    try {
      started = await runner.start({ backupDir: '/backups/maren', password: 'the backup password' });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
    assert.equal(started.model, 'claude-opus-5-5');
    assert.equal(started.suggestions.length, 8);
    const [{ command, args, options, lines }] = server.spawned;
    assert.match(command, /openextract-ask(\.exe)?$/);
    assert.deepEqual(args, []);
    assert.deepEqual(JSON.parse(lines[0]), { backup_dir: '/backups/maren', password: 'the backup password' });
    assert.deepEqual(Object.keys(options.env).filter(k => k.startsWith('ANTHROPIC_')), []);
    assert.ok(!Object.values(options.env).includes('the backup password'), 'the password is never in the environment');
    assert.equal(options.env.TMPDIR, options.cwd, 'the server works in its own folder');
    assert.ok(fs.existsSync(options.cwd));
    assert.equal(claude.clients.length, 1);
    assert.equal(claude.clients[0].options.maxRetries, 3);
    runner.stopAll();
    assert.ok(!fs.existsSync(options.cwd), "quitting deletes the server's folder at once");
  });

  test('a look-up, then the answer: what Claude is sent each time, the events, and the cost', async () => {
    const calls = [];
    const server = fakeServer({ onCall: params => {
      calls.push(params);
      return { content: [{ type: 'text', text: 'msg:1:2 Theo: Happy birthday!' }, { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] };
    } });
    const thinking = { type: 'thinking', thinking: '', signature: 'sig-1' };
    const lookUp = { type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'birthday' } };
    const claude = fakeClaude({ turns: [
      { content: [thinking, lookUp], stop_reason: 'tool_use', usage: { input_tokens: 1000, output_tokens: 100 } },
      { content: [{ type: 'text', text: 'Theo wished you a happy birthday [msg:1:2].' }], stop_reason: 'end_turn',
        usage: { input_tokens: 2000, output_tokens: 50, cache_read_input_tokens: 1000 } },
    ] });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    runner.send(id, '  When was my birthday?  ');
    await done(events);

    assert.deepEqual(calls, [{ name: 'search', arguments: { query: 'birthday' } }]);
    const [first, second] = claude.requests;
    assert.equal(first.model, 'claude-opus-5-5');
    assert.equal(first.max_tokens, 16000);
    assert.deepEqual(first.thinking, { type: 'adaptive' });
    assert.deepEqual(first.output_config, { effort: 'medium' });
    assert.deepEqual(first.cache_control, { type: 'ephemeral' });
    assert.deepEqual(first.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(first.fallbacks, 'default');
    assert.deepEqual(first.tools.map(t => t.name), ['backup_overview', 'search'], 'tools that open, save or show things are left out');
    assert.deepEqual(first.tools[1].input_schema, TOOLS[1].inputSchema);
    assert.equal(first.system[0].text, "The ask server's own instructions.");
    assert.deepEqual(first.system[1].cache_control, { type: 'ephemeral' });
    assert.match(first.system[2].text, /^Today is .*\nThe open backup is of iPhone 15 \(Maren Lindqvist\)/);
    assert.deepEqual(first.messages, [{ role: 'user', content: [{ type: 'text', text: 'When was my birthday?' }] }]);
    assert.deepEqual(second.messages.slice(1), [
      { role: 'assistant', content: [thinking, lookUp] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [
        { type: 'text', text: 'msg:1:2 Theo: Happy birthday!' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      ] }] },
    ], 'every block goes back as it came, and the look-up result follows it');

    assert.ok(events.some(e => e.type === 'tool' && e.name === 'search' && e.label === 'Searching'));
    assert.equal(textOf(events), 'Theo wished you a happy birthday [msg:1:2].');
    const end = events.find(e => e.type === 'done');
    assert.equal(end.id, id);
    assert.deepEqual({ tools: end.tools, turns: end.turns, isError: end.isError, model: end.model },
      { tools: 1, turns: 2, isError: false, model: 'claude-opus-5-5' });
    // Opus 5.5: $4 in, $20 out, $0.20 cache reads a million tokens
    assert.equal(end.cost, 0.0152);
    runner.stopAll();
  });

  test("a question that reaches the cost limit stops, and the next one starts from before it", async () => {
    const server = fakeServer({ onCall: () => ({ content: [{ type: 'text', text: 'found it' }] }) });
    const claude = fakeClaude({ turns: [
      { content: [{ type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'x' } }], stop_reason: 'tool_use',
        usage: { input_tokens: 1000, output_tokens: 150_000 } }, // $3
      { content: [{ type: 'text', text: 'Fine.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    runner.send(id, 'Everything, please.');
    await done(events);
    assert.match(textOf(events), /reached the test build's limit of \$2\.00/);
    assert.equal(events.find(e => e.type === 'done').isError, true);
    assert.equal(claude.requests.length, 1, 'no second request after the limit');

    runner.send(id, 'Something small.');
    await done(events, 2);
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'Something small.' }] }]);
    runner.stopAll();
  });

  test('a stopped answer leaves nothing behind for the next question', async () => {
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const claude = fakeClaude({ turns: [
      { content: [{ type: 'text', text: 'Let me think about that for a long time' }], stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 10 }, hold },
      { content: [{ type: 'text', text: 'Short answer.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    runner.send(id, 'A long one.');
    await waitFor(() => events.some(e => e.type === 'text_start'), { what: 'the answer to begin' });
    runner.cancel(id);
    runner.send(id, 'A short one.');
    await done(events);
    release();
    assert.equal(events.filter(e => e.type === 'done').length, 1, 'the stopped answer reports nothing');
    assert.ok(!events.some(e => e.type === 'error'));
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'A short one.' }] }]);
    runner.stopAll();
  });

  test('Claude refusing a question: said plainly, and the next question starts from before it', async () => {
    const claude = fakeClaude({ turns: [
      { content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 } },
      { content: [{ type: 'text', text: 'Sure.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    runner.send(id, 'Something it will not answer.');
    await done(events);
    assert.match(textOf(events), /won't answer that one/);
    runner.send(id, 'Something else.');
    await done(events, 2);
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: [{ type: 'text', text: 'Something else.' }] }]);
    runner.stopAll();
  });

  test('no sign-in: starting says how to sign in, and the ask server ends', async () => {
    const server = fakeServer();
    const claude = fakeClaude({ signIn: Object.assign(new Error('Could not resolve authentication method.'), { status: undefined }) });
    const { runner } = runnerWith(askWith({ server, claude }));
    await assert.rejects(runner.start({ backupDir: '/backups/maren', password: null }), /ant auth login/);
    const [{ proc, options }] = server.spawned;
    assert.notEqual(proc.exitCode, null, 'the ask server was told to end');
    await waitFor(() => !fs.existsSync(options.cwd), { what: "the server's folder to go" });
  });

  test("an encrypted backup the ask server couldn't open: says to open it again with its password", async () => {
    const server = fakeServer({ overview: { isError: true, content: [{ type: 'text', text: "This backup is encrypted and wasn't opened: no password." }] } });
    const { runner } = runnerWith(askWith({ server }));
    await assert.rejects(runner.start({ backupDir: '/backups/locked', password: null }), /open it again with its password/);
  });

  test('a look-up that fails goes back to Claude as an error, and the answer goes on', async () => {
    const server = fakeServer({ onCall: () => ({ isError: true, content: [{ type: 'text', text: 'Search needs at least two letters.' }] }) });
    const claude = fakeClaude({ turns: [
      { content: [{ type: 'tool_use', id: 'toolu_1', name: 'search', input: { query: 'x' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } },
      { content: [{ type: 'text', text: 'Nothing found.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } },
    ] });
    const { runner, events } = runnerWith(askWith({ server, claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    runner.send(id, 'x?');
    await done(events);
    assert.deepEqual(claude.requests[1].messages[2].content[0],
      { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Search needs at least two letters.' }], is_error: true });
    assert.equal(textOf(events), 'Nothing found.');
    runner.stopAll();
  });

  test('an empty question is refused before anything is asked', async () => {
    const claude = fakeClaude();
    const { runner } = runnerWith(askWith({ claude }));
    const { id } = await runner.start({ backupDir: '/backups/maren', password: null });
    assert.throws(() => runner.send(id, '   '), /Ask something/);
    assert.equal(claude.requests.length, 0);
    runner.stopAll();
  });
});

// ── The window's side ─────────────────────────────────────────────────────

describe("the window's Ask bridge (src/lib/ask.ts)", () => {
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
