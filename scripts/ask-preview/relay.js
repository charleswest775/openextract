'use strict';

// Ask's relay inside OpenExtract Ask Preview, the test build that sits beside the regular app. It's the real
// relay (openextract.app's website/static/api/_lib/ask.js) run by the app itself, so open-weight models can be
// tried on one's own backup before openextract.app uses them, and without it: a question goes from this
// computer to Vercel's AI Gateway, which passes it to the one host that runs the model.
//
// scripts/package-ask-preview.mjs puts this file and what it needs in the app's resources/ask-relay/. Only that
// build has the folder, and electron/askPreview.ts loads it only in that build. Never in a release: whoever has
// the app has the seed its tokens are signed with, and uses the AI Gateway key in their own Keychain.
//
//   resources/ask-relay/relay.js, memory-store.js   this file and its counts (in memory, gone when the app quits)
//   resources/ask-relay/api/                        ask.js, ai-key.js and ask-allowed.json, as openextract.app has them
//   resources/ask-relay/seed.json                   {"seed": …}: signs the ask server's tokens. The test build's ask
//                                                   server takes its public key, and no other program does
//
// It listens on 127.0.0.1 only, on a port picked at each start, and answers only under a path that starts with a
// secret made at each start, so no web page or other program on the computer can use the gateway key through it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { memoryStore } = require('./memory-store.js');

/** Where the AI Gateway key is kept: Charles's Keychain, under the name his model tests use. */
const KEYCHAIN = 'OpenExtract ask-models AI Gateway';
const ADD_KEY = `security add-generic-password -U -a ask-models -s "${KEYCHAIN}" -w`;
const NO_KEY = 'Ask’s test build needs a Vercel AI Gateway key, and this Mac doesn’t have one. Make one in Vercel (AI Gateway, '
  + `API Keys). Then run this in Terminal, paste the key when it asks, and ask again: ${ADD_KEY}`;

/** What openextract.app's settings would be, for trying models: no real limits, and a choice of two. */
const SETTINGS = {
  ASK_MODEL: 'deepseek',
  ASK_MODELS: 'deepseek,mistral',
  ASK_FREE_QUESTIONS: '1000',
  ASK_FREE_PER_NETWORK: '1000',
  ASK_FREE_COMPUTERS: '0',
};

/** The most a request may hold: more than openextract.app takes (4.5 MB). */
const MOST = 32 * 1024 * 1024;

/** The gateway key, or null. Never logged, and kept only in memory. */
function gatewayKey(env = process.env, run = execFileSync) {
  if (env.AI_GATEWAY_API_KEY) return env.AI_GATEWAY_API_KEY;
  try {
    return String(run('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN, '-w'],
      { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] })).trim() || null;
  } catch {
    return null;
  }
}

/** The real relay's code: beside this file in the app, or in the repository. */
function relayFolder() {
  const packaged = path.join(__dirname, 'api');
  return fs.existsSync(packaged) ? packaged : path.join(__dirname, '../../website/static/api/_lib');
}

/**
 * The relay, not started yet. ``who`` is who answers and the choice, as /status says it, and ``start()`` starts
 * it (once) and gives its address, for the app to use in openextract.app's place.
 */
function createRelay({ seed, findKey = gatewayKey, fetchFn = fetch, settings = SETTINGS, log = () => {} } = {}) {
  const relay = require(path.join(relayFolder(), 'ask.js'));
  const signingSeed = seed || JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8')).seed;
  const secret = crypto.randomBytes(24).toString('base64url');
  const store = memoryStore();
  let key = null;
  let server = null;
  let started = null;

  const env = () => ({ ...settings, AI_KEY_SIGNING_SEED: signingSeed, AI_GATEWAY_API_KEY: key || '' });
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };

  async function answer(req, res, raw) {
    const at = `/${secret}/api/ask/`;
    const where = String(req.url).split('?')[0]; // the SDK adds ?beta=true
    if (!where.startsWith(at)) return send(res, 404, {});
    const what = where.slice(at.length);
    // Looked for again until there is one, so a key added while the app is open is found
    if (!key) key = findKey();
    if (!key) return send(res, 503, { error: { type: 'no_gateway_key', message: NO_KEY } });
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const request = { method: req.method, headers: { ...req.headers, 'x-forwarded-for': '127.0.0.1' }, body };
    const deps = { store, fetchFn, now: Date.now() };
    if (what === 'v1/messages') return relay.relayMessages(request, res, env(), deps);
    const action = { status: relay.status, question: relay.startQuestion }[what];
    if (!action) return send(res, 404, {});
    const out = await action(request, env(), deps);
    return send(res, out.status, out.body);
  }

  function start() {
    started ??= new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
          size += chunk.length;
          if (size > MOST) req.destroy();
          else chunks.push(chunk);
        });
        req.on('end', () => {
          answer(req, res, Buffer.concat(chunks).toString('utf8')).catch((err) => {
            log(`the test relay failed: ${err && err.message}`);
            if (!res.headersSent) send(res, 500, { error: { type: 'api_error', message: 'Ask’s test relay failed. Try again.' } });
            else res.end();
          });
        });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/${secret}/api/ask`));
      server.unref();
    });
    return started;
  }

  return { who: relay.whoAnswers(relay.settings({ ...env(), AI_GATEWAY_API_KEY: 'any' })), start, stop: () => server?.close() };
}

module.exports = { KEYCHAIN, ADD_KEY, NO_KEY, SETTINGS, gatewayKey, createRelay };
