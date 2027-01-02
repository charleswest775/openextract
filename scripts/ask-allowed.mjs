#!/usr/bin/env node
// What Ask's relay lets through: the ask server's instructions, Ask's prompt and the ask server's tools,
// kept as sha256 hashes in website/static/api/_lib/ask-allowed.json (the instructions and tools are
// OpenExtract AI's, a private add-on: only their hashes are in this repo). The relay refuses a request
// whose system prompt or tools aren't listed there, so a release that changes them must add theirs first.
//
// Runs an ask server on a test backup, reads its instructions and tools as the Ask panel does, and adds
// their hashes (and Ask's prompt's) to the list, or with --check says whether they're all there.
//
//   node scripts/ask-allowed.mjs --server <openextract-ask, or ask_server.py> [--python <python>] \
//        --backup <a test backup's folder> [--check]
//
// ask_server.py from source also needs OPENEXTRACT_ENGINE (this repo's python folder) unless the add-on's
// vendor/openextract submodule is checked out. Use synthetic or public test backups only.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadElectronModule } from './test-helpers/electron-env.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const relay = require(path.join(root, 'website', 'static', 'api', '_lib', 'ask.js'));
export const ALLOWED_FILE = path.join(root, 'website', 'static', 'api', '_lib', 'ask-allowed.json');

/** Ask's prompt, as electron/ask.ts sends it. */
export function askPrompt() {
  return loadElectronModule('ask').module.ASK_PROMPT;
}

/** The ask server's instructions and tools, read the way the Ask panel reads them. */
export async function readServer({ server, python, backup, timeoutMs = 120_000 }) {
  const [command, args] = server.endsWith('.py') ? [python || 'python3', [server]] : [server, []];
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const answers = new Map();
  let buffer = '';
  child.stdout.on('data', (d) => {
    buffer += d;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id != null) answers.set(msg.id, msg);
      } catch { /* not a message */ }
    }
  });
  const send = msg => child.stdin.write(`${JSON.stringify(msg)}\n`);
  const wait = id => new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (answers.has(id)) {
        clearInterval(tick);
        const msg = answers.get(id);
        if (msg.error) reject(new Error(`the ask server: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (child.exitCode !== null || Date.now() - started > timeoutMs) {
        clearInterval(tick);
        reject(new Error(`the ask server didn't answer (${child.exitCode === null ? 'timed out' : `exit ${child.exitCode}`}):\n${stderr.slice(-2000)}`));
      }
    }, 50);
  });
  try {
    child.stdin.write(`${JSON.stringify({ backup_dir: backup })}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'OpenExtract', version: 'ask-allowed' } } });
    const init = await wait(1);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const listed = await wait(2);
    return { instructions: String(init?.instructions ?? ''), tools: (listed?.tools ?? []).filter(t => t?.name) };
  } finally {
    child.kill();
  }
}

/** The hashes for one ask server and Ask's prompt. Every tool is listed, the ones the panel hides too. */
export function hashesOf({ instructions, tools }, prompt) {
  return {
    instructions: [relay.sha256(instructions)],
    prompts: [relay.sha256(prompt)],
    tools: tools.map(t => relay.toolHash(relay.toolForClaude(t))),
  };
}

/** The list with these hashes added (each list sorted, nothing repeated). */
export function withHashes(list, hashes) {
  const out = { ...list };
  for (const name of ['instructions', 'prompts', 'tools']) {
    out[name] = [...new Set([...(list[name] || []), ...hashes[name]])].sort();
  }
  return out;
}

/** The hashes the list lacks. */
export function missing(list, hashes) {
  const out = {};
  for (const name of ['instructions', 'prompts', 'tools']) {
    const lack = hashes[name].filter(h => !(list[name] || []).includes(h));
    if (lack.length) out[name] = lack;
  }
  return out;
}

async function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opt.check = true;
    else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i];
  }
  if (!opt.server || !opt.backup) {
    console.error('Usage: node scripts/ask-allowed.mjs --server <openextract-ask or ask_server.py> [--python <python>] --backup <test backup folder> [--check]');
    return 2;
  }
  const read = await readServer(opt);
  if (!read.instructions || !read.tools.length) {
    console.error('The ask server gave no instructions or no tools.');
    return 1;
  }
  const hashes = hashesOf(read, askPrompt());
  const list = JSON.parse(fs.readFileSync(ALLOWED_FILE, 'utf8'));
  const lack = missing(list, hashes);
  if (opt.check) {
    if (!Object.keys(lack).length) {
      console.log(`Ask's relay lets this ask server through (${read.tools.length} tools).`);
      return 0;
    }
    console.error(`Ask's relay would refuse this ask server: ${JSON.stringify(lack)}.\nAdd them with: node scripts/ask-allowed.mjs --server ... --backup ...`);
    return 1;
  }
  fs.writeFileSync(ALLOWED_FILE, `${JSON.stringify(withHashes(list, hashes), null, 2)}\n`);
  const added = Object.values(lack).reduce((n, l) => n + l.length, 0);
  console.log(added ? `Added ${added} hash${added === 1 ? '' : 'es'} to ${path.relative(root, ALLOWED_FILE)}.` : 'Nothing to add: the list has them all.');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), (err) => {
    console.error(err.message);
    process.exit(1);
  });
}
