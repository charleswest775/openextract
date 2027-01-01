// A stand-in for the Python engine (python/main.py), for scripts/sidecar.test.mjs.
// PythonSidecar spawns it as `node fake-engine.cjs <mode>`. It speaks the same
// JSON-RPC-over-stdio as the real engine; the request's method picks what it does,
// so a test can produce each situation the client has to cope with.
//
// Modes (argv[2]):
//   normal         announce {"status":"ready"} like the engine, then serve requests
//   crlf           the same, but end every line with \r\n (Windows text-mode stdout)
//   crash-on-start write to stderr and exit with code 7 before serving anything
//   library-missing, library-blocked
//                  exit as PyInstaller's launcher does when it can't load Python's library
//   close-stdin    close stdin straight away but keep running
'use strict';

const fs = require('fs');
const path = require('path');

const mode = process.argv[2] || 'normal';
const EOL = mode === 'crlf' ? '\r\n' : '\n';

// Stay alive until killed, even after stdin ends, so stop() has to really kill us.
setInterval(() => {}, 60_000);

const out = text => process.stdout.write(text);
const line = obj => out(JSON.stringify(obj) + EOL);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (mode === 'library-missing' || mode === 'library-blocked') {
  // In two writes, ending in the middle of the path, as OE-378's log had it.
  const why = mode === 'library-missing' ? 'The specified module could not be found.'
    : 'An Application Control policy has blocked this file.';
  process.stderr.write("[PYI-1:ERROR] Failed to load Python DLL 'C:\\OpenExtract\\resources\\python\\");
  setTimeout(() => {
    process.stderr.write(`_internal\\python311.dll'.\nLoadLibrary: ${why}\n`, () => process.exit(255));
  }, 30);
  return;
}

if (mode === 'crash-on-start') {
  process.stderr.write('Traceback (most recent call last):\nModuleNotFoundError: No module named fake\n');
  setTimeout(() => process.exit(7), 20);
  return;
}
if (mode === 'close-stdin') {
  process.stdin.destroy();
  try {
    fs.closeSync(0);
  } catch {
    // Already closed by destroy() on some platforms.
  }
  return;
}

process.stderr.write('fake engine starting\n');
line({ status: 'ready' });

const held = [];
const screens = [];
let saving = false;
let seq = 0;

const handlers = {
  echo: (id, params) => line({ id, result: { id, seq: ++seq, params } }),

  env: id =>
    line({
      id,
      result: { PYTHONUNBUFFERED: process.env.PYTHONUNBUFFERED, OPENEXTRACT_LOG_PATH: process.env.OPENEXTRACT_LOG_PATH },
    }),

  pid: id => line({ id, result: process.pid }),

  // The whole request, as the engine got it.
  request: (id, params, req) => line({ id, result: req }),

  // No answer until a `release` call.
  hold: (id, params) => held.push({ id, params }),

  // Answer every held call in reverse order, all in a single write, then this call.
  release: id => {
    const batch = held.splice(0).reverse();
    out(batch.map(h => JSON.stringify({ id: h.id, result: h.params }) + EOL).join(''));
    line({ id, result: { released: batch.length } });
  },

  delay: async (id, params) => {
    await sleep(params.ms);
    line({ id, result: params.result ?? 'late' });
  },

  // Block for params.ms, reading nothing else meanwhile, then answer. The real engine
  // works on one call at a time, so this is how a long export looks to the client.
  busy: (id, params) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, params.ms);
    line({ id, result: { busy: params.ms } });
  },

  error: (id, params) =>
    line({ id, error: params.message === undefined ? { code: -32000 } : { code: params.code ?? -32000, message: params.message } }),

  // One response written in several pieces with a pause between them.
  split: async (id, params) => {
    const bytes = Buffer.from(JSON.stringify({ id, result: params.payload }) + EOL, 'utf-8');
    const cuts = params.cuts ?? [];
    let start = 0;
    for (const cut of [...cuts, bytes.length]) {
      out(bytes.subarray(start, cut));
      start = cut;
      if (start < bytes.length) await sleep(params.gap ?? 30);
    }
  },

  // Answer with a big result; the pipe delivers it in many chunks on its own.
  big: (id, params) => line({ id, result: 'x'.repeat(params.size) }),

  notify: (id, params) => {
    for (let i = 1; i <= params.count; i++) {
      line({ jsonrpc: '2.0', method: 'backup.progress', params: { phase: 'backing_up', percent: i } });
    }
    line({ id, result: { notified: params.count } });
  },

  // Send params.count progress reports params.every ms apart, like a long backup
  // (after params.quiet ms of none, like a save stuck on one file for a while).
  // Then answer, or with params.stall go quiet without answering (a later
  // `release` answers it), like a backup that has stopped moving.
  progress: async (id, params) => {
    await sleep(params.quiet ?? 0);
    for (let i = 1; i <= params.count; i++) {
      await sleep(params.every);
      line({ jsonrpc: '2.0', method: 'backup.progress', params: { phase: 'backing_up', percent: i } });
    }
    if (params.stall) held.push({ id, params });
    else line({ id, result: { reports: params.count } });
  },

  // A long save: a progress report every params.every ms, params.count of them, and no answer till then. A
  // `screen` call that comes meanwhile is answered out of turn, as python/main.py does: it says which it's
  // on, and answers after params.ms with no progress sent (or never, with params.stall).
  save: async (id, params) => {
    saving = true;
    for (let i = 1; i <= params.count; i++) {
      await sleep(params.every);
      while (screens.length) {
        const screen = screens.shift();
        line({ jsonrpc: '2.0', method: 'engine.on', params: { id: screen.id } });
        if (screen.params.stall) return;
        await sleep(screen.params.ms);
        line({ id: screen.id, result: { screen: screen.params.n } });
      }
      line({ jsonrpc: '2.0', method: 'export.progress', params: { done: i } });
    }
    saving = false;
    line({ id, result: 'saved' });
  },
  screen: (id, params) => (saving ? screens.push({ id, params }) : line({ id, result: { screen: params.n } })),

  // Things a stray print, a library or a broken engine could put on stdout.
  noise: id => {
    out('WARN: decrypted 1234 bytes' + EOL);
    out(EOL + '   ' + EOL);
    out('{not json at all' + EOL);
    out('[1, 2' + EOL);
    out('null' + EOL);
    out('42' + EOL);
    line({ id: 999999, result: 'answer to a call nobody made' });
    line({ id: null, error: { code: -32700, message: 'Parse error' } });
    line({ status: 'info', message: 'debugpy listening' });
    line({ id, result: 'after the noise' });
  },

  stderr: (id, params) => {
    process.stderr.write(params.text);
    line({ id, result: 'ok' });
  },

  // A "Save all" PDF (electron/pdfExport.ts): no plan to split anything, then one call per
  // conversation that writes its print-ready page into the staging folder it's given.
  // params.slow[chat_id] ms first, reading nothing else meanwhile, like an engine stuck on
  // one conversation's picture (OE-351).
  plan_pdf_parts: id => line({ id, result: { groups: [] } }),
  export_conversation: (id, params) => {
    const ms = params.slow?.[params.chat_id];
    if (ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    try {
      const file = path.join(params.output_dir, `${params.display_name}.html`);
      fs.writeFileSync(file, '<html><body>a conversation</body></html>');
      line({ id, result: { file, message_count: 1 } });
    } catch (err) {
      line({ id, error: { code: -32000, message: err.message } }); // the app gave up and took its folder back
    }
  },

  // Die mid-line, like a crash in native code.
  crash: (id, params) => {
    out('{"id": 424242, "resu');
    setTimeout(() => process.exit(params.code ?? 3), 10);
  },
};

let buffer = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const raw of lines) {
    if (!raw.trim()) continue;
    let req;
    try {
      req = JSON.parse(raw);
    } catch (err) {
      line({ id: null, error: { code: -32700, message: `Parse error: ${err.message}` } });
      continue;
    }
    const handler = handlers[req.method];
    if (!handler) line({ id: req.id, error: { code: -32601, message: `Unknown method: ${req.method}` } });
    else handler(req.id, req.params ?? {}, req);
  }
});
