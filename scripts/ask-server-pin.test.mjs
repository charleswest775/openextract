// Tests for scripts/ask-server-pin.mjs: reading ask-server.json, checking and unpacking the pinned
// ask server into build/ask-server/, and checking a packaged app carries it (or, with nothing pinned,
// carries none). No download: the archive is made here with tar.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parsePin, readPin, checkBytes, fetchPinned, checkCarried, hostKey, EXE, PINNED_NAME, EDITION_PIN_FILE } from './ask-server-pin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-ask-pin-test-'));
let n = 0;
const fresh = label => {
  const dir = path.join(tmp, `${label}-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** A .tar.gz like build_ask.py --package makes: the program and its _internal folder, in an openextract-ask folder or at the top. */
function archive(platform, { nested = true } = {}) {
  const dir = fresh('src');
  const top = nested ? path.join(dir, 'openextract-ask') : dir;
  fs.mkdirSync(path.join(top, '_internal'), { recursive: true });
  fs.writeFileSync(path.join(top, EXE[platform]), '#!/bin/sh\necho ask\n', { mode: 0o755 });
  fs.writeFileSync(path.join(top, '_internal', 'build_info.json'), '{"app_version":"0.28.0"}\n');
  const tar = spawnSync('tar', ['-czf', 'out.tar.gz', ...(nested ? ['openextract-ask'] : [EXE[platform], '_internal'])], { cwd: dir });
  assert.equal(tar.status, 0, String(tar.stderr));
  return fs.readFileSync(path.join(dir, 'out.tar.gz'));
}

function pinFor(bytesByPlatform, version = '0.3.0') {
  const files = {};
  for (const [key, bytes] of Object.entries(bytesByPlatform)) {
    files[key] = { file: `openextract-ask-${version}-${key}.tar.gz`, size: bytes.length, sha256: sha(bytes) };
  }
  return { version, files };
}

describe('ask-server.json', () => {
  test('regular releases pin no ask server; the Ask edition pins one, which asks through openextract.app', () => {
    // Ask is a separate, limited download (RELEASING.md, "The Ask edition"): a regular release that
    // carried it would give Ask to everyone
    assert.equal(readPin().version, null, 'ask-server.json must pin nothing while Ask is only in the Ask edition');
    const edition = readPin(EDITION_PIN_FILE);
    assert.ok(edition.version, 'ask-edition.json pins the ask server');
    assert.ok(edition.files['mac-arm64'] && edition.files['win-x64']);
    assert.match(fs.readFileSync(path.join(root, 'electron/ask.ts'), 'utf-8'), /RELAY_URL/);
  });

  test('--pin chooses the pin the command line uses', () => {
    const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts/ask-server-pin.mjs'), ...args], { encoding: 'utf-8' });
    const resources = fresh('resources');
    const regular = run('check', resources);
    assert.equal(regular.status, 0, regular.stderr);
    assert.match(regular.stdout, /carries no ask server, as ask-server\.json says/);
    const edition = run('check', resources, '--pin', EDITION_PIN_FILE);
    assert.equal(edition.status, 1);
    assert.match(edition.stderr, /doesn't carry|No ask server is made for/);
  });

  test('null pins nothing; a pin names each computer\'s file with its size and hash', () => {
    assert.deepEqual(parsePin({ version: null }), { version: null, files: {} });
    const bytes = { 'mac-arm64': Buffer.from('m'), 'win-x64': Buffer.from('w') };
    const pin = parsePin(pinFor(bytes));
    assert.equal(pin.files['win-x64'].url,
      'https://github.com/charleswest775/openextract-ai-releases/releases/download/v0.3.0/openextract-ask-0.3.0-win-x64.tar.gz');
  });

  test('a pin that is wrong says what is wrong', () => {
    const good = pinFor({ 'mac-arm64': Buffer.from('m'), 'win-x64': Buffer.from('w') });
    assert.throws(() => parsePin({}), /version must look like 0\.3\.0/);
    assert.throws(() => parsePin({ ...good, version: '0.3' }), /version must look like/);
    assert.throws(() => parsePin({ ...good, files: { 'mac-arm64': good.files['mac-arm64'] } }), /files\.win-x64\.file must be/);
    assert.throws(() => parsePin({ ...good, files: { ...good.files, 'win-x64': { ...good.files['win-x64'], file: 'openextract-ask-0.2.0-win-x64.tar.gz' } } }), /is not version 0\.3\.0 for win-x64/);
    assert.throws(() => parsePin({ ...good, files: { ...good.files, 'win-x64': { ...good.files['win-x64'], sha256: 'ABC' } } }), /sha256 must be 64 lowercase hex/);
    assert.throws(() => parsePin({ ...good, files: { ...good.files, 'win-x64': { ...good.files['win-x64'], size: 0 } } }), /size must be/);
  });

  test("bytes that aren't the pinned file are refused", () => {
    const entry = { size: 3, sha256: sha(Buffer.from('abc')) };
    checkBytes(Buffer.from('abc'), entry, 'x');
    assert.throws(() => checkBytes(Buffer.from('abcd'), entry, 'x'), /4 bytes, not the pinned 3/);
    assert.throws(() => checkBytes(Buffer.from('abd'), entry, 'x'), /SHA-256 is/);
  });

  test('the computers releases are built on', () => {
    assert.equal(hostKey('darwin', 'arm64'), 'mac-arm64');
    assert.equal(hostKey('win32', 'x64'), 'win-x64');
    assert.equal(hostKey('darwin', 'x64'), null);
    assert.equal(hostKey('linux', 'x64'), null);
  });
});

describe('fetch and check', () => {
  for (const platform of ['mac-arm64', 'win-x64']) {
    test(`${platform}: the pinned program is unpacked at the top of build/ask-server, and the packaged app is checked`, async () => {
      const bytes = archive(platform);
      const pin = parsePin(pinFor({ 'mac-arm64': platform === 'mac-arm64' ? bytes : Buffer.from('m'), 'win-x64': platform === 'win-x64' ? bytes : Buffer.from('w') }));
      const stageDir = path.join(fresh('build'), 'ask-server');
      fs.mkdirSync(stageDir, { recursive: true });
      fs.writeFileSync(path.join(stageDir, 'left-over'), 'x');
      const urls = [];
      const exe = await fetchPinned({ platform, pin, stageDir, get: async url => { urls.push(url); return bytes; } });
      assert.deepEqual(urls, [pin.files[platform].url]);
      assert.equal(exe, path.join(stageDir, EXE[platform]));
      assert.deepEqual(fs.readdirSync(stageDir).sort(), ['_internal', EXE[platform], PINNED_NAME].sort(), 'emptied first');
      if (process.platform !== 'win32') fs.accessSync(exe, fs.constants.X_OK);

      // electron-builder copies build/ask-server/ to resources/ask-server/
      const resources = fresh('resources');
      fs.cpSync(stageDir, path.join(resources, 'ask-server'), { recursive: true });
      assert.equal(checkCarried(resources, { pin, platform }).file, `openextract-ask-0.3.0-${platform}.tar.gz`);
      fs.writeFileSync(path.join(resources, 'ask-server', PINNED_NAME), JSON.stringify({ file: 'openextract-ask-0.2.9-win-x64.tar.gz', sha256: 'old' }));
      assert.throws(() => checkCarried(resources, { pin, platform }), /not the pinned/);
      fs.rmSync(path.join(resources, 'ask-server', '_internal'), { recursive: true });
      assert.throws(() => checkCarried(resources, { pin, platform }), /no _internal folder/);
      fs.rmSync(path.join(resources, 'ask-server'), { recursive: true });
      assert.throws(() => checkCarried(resources, { pin, platform }), /doesn't carry/);
    });
  }

  test('an archive with the program at its top works too; one without it, or not the pinned bytes, is refused', async () => {
    const flat = archive('win-x64', { nested: false });
    const pin = parsePin(pinFor({ 'mac-arm64': Buffer.from('m'), 'win-x64': flat }));
    const stageDir = path.join(fresh('build'), 'ask-server');
    assert.equal(await fetchPinned({ platform: 'win-x64', pin, stageDir, get: async () => flat }), path.join(stageDir, 'openextract-ask.exe'));

    const macBytes = archive('mac-arm64');
    const wrong = parsePin(pinFor({ 'mac-arm64': Buffer.from('m'), 'win-x64': macBytes }));
    await assert.rejects(fetchPinned({ platform: 'win-x64', pin: wrong, stageDir, get: async () => macBytes }), /has no openextract-ask\.exe/);
    await assert.rejects(fetchPinned({ platform: 'win-x64', pin, stageDir, get: async () => macBytes }), /not the pinned/);
    await assert.rejects(fetchPinned({ platform: null, pin, stageDir, get: async () => flat }), /No ask server is made for/);
  });

  test('a local copy is checked like the download', async () => {
    const bytes = archive('mac-arm64');
    const file = path.join(fresh('local'), 'openextract-ask-0.3.0-mac-arm64.tar.gz');
    fs.writeFileSync(file, bytes);
    const pin = parsePin(pinFor({ 'mac-arm64': bytes, 'win-x64': Buffer.from('w') }));
    const stageDir = path.join(fresh('build'), 'ask-server');
    const exe = await fetchPinned({ platform: 'mac-arm64', from: file, pin, stageDir, get: async () => { throw new Error('no download'); } });
    assert.ok(fs.existsSync(exe));
  });

  test('nothing pinned: build/ask-server is emptied, nothing is fetched, and a packaged app must carry none', async () => {
    const pin = parsePin({ version: null });
    const stageDir = path.join(fresh('build'), 'ask-server');
    fs.mkdirSync(stageDir, { recursive: true });
    assert.equal(await fetchPinned({ platform: 'mac-arm64', pin, stageDir, get: async () => { throw new Error('no download'); } }), null);
    assert.equal(fs.existsSync(stageDir), false);
    const resources = fresh('resources');
    assert.equal(checkCarried(resources, { pin, platform: 'win-x64' }), null);
    fs.mkdirSync(path.join(resources, 'ask-server'));
    assert.throws(() => checkCarried(resources, { pin, platform: 'win-x64' }), /pins nothing|Nothing is pinned/);
  });
});
