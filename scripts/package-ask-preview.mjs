#!/usr/bin/env node
// Builds OpenExtract Ask Preview: a test build with Ask that sits beside the regular OpenExtract, with its own
// name, id and settings folder, and never updates itself. Its Ask doesn't use openextract.app: a copy of the
// relay runs inside the app (scripts/ask-preview/relay.js) and asks open-weight models through Vercel's AI
// Gateway, with the key in this Mac's Keychain. For trying Ask on one's own Mac only: never publish it, since
// the app holds the seed that signs its tokens.
//
//   node scripts/package-ask-preview.mjs --ask-server <the built openextract-ask folder> --seed <seed.json>
//     --version <X.Y.Z-ask.N> --out <folder> [--check]
//
// First, as for any packaged build: `npm run python:bundle` and `npm run build`.
//
//   --ask-server  openextract-ai's packaging/build_ask.py output (build-ask/dist/openextract-ask), built to take
//                 the seed's public key: the usual program refuses tokens this app's relay signs
//   --seed        {"seed": "<32 bytes in base64url>"}. This prints its public key, for building the ask server
//   --check       only checks what's given and writes the configuration, without packaging
//
// It's signed with this Mac's Developer ID and the regular app's entitlements, and notarized if APPLE_ID,
// APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID are set (build/notarize.js). Without them it still opens on the
// Mac that built it, which is all it's for.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const aiKey = require(path.join(root, 'website/static/api/_lib/ai-key.js'));

/** What resources/ask-relay/ holds, besides seed.json. */
export const RELAY_FILES = [
  { from: 'scripts/ask-preview/relay.js', to: 'relay.js' },
  { from: 'scripts/ask-preview/memory-store.js', to: 'memory-store.js' },
  ...['ask.js', 'ai-key.js', 'ask-allowed.json'].map(f => ({ from: `website/static/api/_lib/${f}`, to: `api/${f}` })),
];

/** Writes the test relay's folder, as the app carries it. */
export function writeRelay(folder, { seed }) {
  for (const { from, to } of RELAY_FILES) {
    const file = path.join(folder, to);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(root, from), file);
  }
  fs.writeFileSync(path.join(folder, 'seed.json'), `${JSON.stringify({ seed })}\n`);
}

/** electron-builder's configuration: package.json's, with the preview's own name, id, flavour and resources. */
export function builderConfig({ version, out, askServer, relay }) {
  const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return {
    appId: 'com.openextract.askpreview',
    productName: 'OpenExtract Ask Preview',
    directories: { output: out },
    files: build.files,
    extraResources: [
      { from: 'python/dist/openextract-engine', to: 'python' },
      { from: askServer, to: 'ask-server' },
      { from: relay, to: 'ask-relay' },
    ],
    publish: null,
    afterSign: build.afterSign,
    extraMetadata: { openextractFlavor: 'ask-preview', version },
    mac: { ...build.mac, target: [{ target: 'dmg', arch: ['arm64'] }] },
    dmg: { title: 'OpenExtract Ask Preview' },
  };
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const stop = (message) => {
    console.error(message);
    process.exit(2);
  };
  const [askServer, seedFile, version, out] = ['ask-server', 'seed', 'version', 'out'].map(flag);
  if (!askServer || !seedFile || !version || !out) {
    stop('Usage: node scripts/package-ask-preview.mjs --ask-server <folder> --seed <seed.json> --version <X.Y.Z-ask.N> --out <folder> [--check]');
  }
  if (process.platform !== 'darwin') stop('OpenExtract Ask Preview is only made for the Mac.');
  if (!/^\d+\.\d+\.\d+-ask\.\d+$/.test(version)) stop(`--version must look like 0.28.0-ask.2, not ${version}`);
  const server = path.resolve(askServer);
  if (!fs.existsSync(path.join(server, 'openextract-ask'))) stop(`${server} has no openextract-ask program in it`);
  const { seed } = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  const bytes = aiKey.seedFrom(seed);
  if (!bytes) stop(`${seedFile} has no 32-byte seed in base64url`);
  console.log(`The ask server must take this public key: ${aiKey.publicKeyOf(bytes)}`);
  for (const [file, how] of [['python/dist/openextract-engine', 'npm run python:bundle'], ['dist/index.html', 'npm run build'], ['dist-electron/askPreview.js', 'npm run build']]) {
    if (!fs.existsSync(path.join(root, file)) && !args.includes('--check')) stop(`${file} isn't there: run ${how} first`);
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-preview-'));
  try {
    const relay = path.join(work, 'ask-relay');
    writeRelay(relay, { seed });
    const config = path.join(work, 'builder.json');
    fs.writeFileSync(config, JSON.stringify(builderConfig({ version, out: path.resolve(out), askServer: server, relay }), null, 2));
    if (args.includes('--check')) {
      console.log(fs.readFileSync(config, 'utf8'));
      return;
    }
    const built = spawnSync('npx', ['electron-builder', '--mac', '--arm64', '--config', config, '--publish', 'never'],
      { cwd: root, stdio: 'inherit' });
    if (built.status !== 0) process.exit(built.status ?? 1);
    console.log(`Built in ${path.resolve(out)}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
