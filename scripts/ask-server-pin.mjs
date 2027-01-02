// Ask's program (openextract-ask) that OpenExtract's Mac and Windows builds carry. Ask shows in the app
// only when resources/ask-server/openextract-ask(.exe) is there (electron/ask.ts, askServerCommand).
// ask-server.json (at the top of the repository) pins it: its version and, for each computer, the
// .tar.gz's name, size and SHA-256, as published on github.com/charleswest775/openextract-ai-releases
// beside the add-on of the same version. It's built in the private openextract-ai repository
// (packaging/build_ask.py --package); only the published files are used here. A pin with no version
// means releases carry no ask server, so Ask stays hidden in them. That's how regular releases are now:
// the Ask edition, a separate download, is the same code with ask-edition.json's pin instead (--pin).
//
//   node scripts/ask-server-pin.mjs fetch [--pin <file>] [--platform mac-arm64|win-x64] [--from <a local .tar.gz>]
//     Unpacks this computer's pinned program into build/ask-server/ (emptied first), after checking the
//     download against the pin, and prints the program's path (nothing when nothing is pinned). With
//     --from, a local copy, checked the same way, instead of the download. With --pin, that pin
//     (ask-edition.json) instead of ask-server.json.
//
//   node scripts/ask-server-pin.mjs check <the packaged app's resources folder> [--pin <file>]
//     After electron-builder: the app carries the pinned program (or, with nothing pinned, none).
//
// package.json's build.extraResources copies build/ask-server/ into the app's resources/ask-server/;
// with nothing there (Linux, a developer's build) the app carries nothing and Ask stays hidden.
// electron-builder signs it with the rest of the app (build/sign-windows.js and its own .exe signing on
// Windows, its Developer ID signing and build/notarize.js on the Mac). To move the pin: RELEASING.md,
// "Ask's program".
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PIN_FILE = path.join(root, 'ask-server.json');
export const EDITION_PIN_FILE = path.join(root, 'ask-edition.json');
export const STAGE_DIR = path.join(root, 'build', 'ask-server');
export const PLATFORMS = ['mac-arm64', 'win-x64'];
export const EXE = { 'mac-arm64': 'openextract-ask', 'win-x64': 'openextract-ask.exe' };
/** Written beside the program in build/ask-server/, so the packaged app says which build it carries. */
export const PINNED_NAME = 'pinned.json';
const RELEASES = 'https://github.com/charleswest775/openextract-ai-releases/releases/download/';
const FILE_NAME = /^openextract-ask-(\d{1,4}\.\d{1,4}\.\d{1,6})-(mac-arm64|win-x64)\.tar\.gz$/;

/** This computer's program, as ask-server.json names it (null: none is made for it). */
export function hostKey(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return 'mac-arm64';
  if (platform === 'win32' && arch === 'x64') return 'win-x64';
  return null;
}

/** ask-server.json, checked field by field: { version: null } or { version, files: { [platform]: { file, size, sha256, url } } }. */
export function parsePin(json) {
  if (json?.version === null) return { version: null, files: {} };
  const problems = [];
  const version = json?.version;
  if (typeof version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(version)) problems.push(`version must look like 0.3.0, or be null for no ask server, not ${JSON.stringify(version)}`);
  const files = {};
  for (const key of PLATFORMS) {
    const entry = json?.files?.[key];
    const m = FILE_NAME.exec(entry?.file ?? '');
    if (!m) {
      problems.push(`files.${key}.file must be openextract-ask-<version>-${key}.tar.gz`);
      continue;
    }
    if (m[1] !== version || m[2] !== key) problems.push(`files.${key}.file (${entry.file}) is not version ${version} for ${key}`);
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0) problems.push(`files.${key}.size must be the file's size in bytes`);
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) problems.push(`files.${key}.sha256 must be 64 lowercase hex digits`);
    files[key] = { file: entry.file, size: entry.size, sha256: entry.sha256, url: `${RELEASES}v${version}/${entry.file}` };
  }
  if (problems.length) throw new Error(`ask-server.json: ${problems.join('; ')}`);
  return { version, files };
}

export function readPin(file = PIN_FILE) {
  return parsePin(JSON.parse(fs.readFileSync(file, 'utf-8')));
}

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** The bytes are the pinned file's, or an error saying how they differ. */
export function checkBytes(bytes, entry, where) {
  if (bytes.length !== entry.size) throw new Error(`${where} is ${bytes.length} bytes, not the pinned ${entry.size}`);
  const got = sha256(bytes);
  if (got !== entry.sha256) throw new Error(`${where}'s SHA-256 is ${got}, not the pinned ${entry.sha256}`);
}

async function download(url, { attempts = 3 } = {}) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      if (i < attempts) await new Promise(r => setTimeout(r, 5000 * i));
    }
  }
  throw new Error(`Couldn't download ${url} (${last?.message ?? last}). Is openextract-ask ${path.basename(path.dirname(url))} published on openextract-ai-releases?`);
}

/**
 * The archive's files into `dest`. tar is run in the archive's own folder with a bare name, so
 * Windows' tar and Git for Windows' GNU tar (which reads "C:" as a host name) both take it. The
 * program may be at the top of the archive or in an openextract-ask folder: either way it ends up at
 * the top of `dest`.
 */
export function unpack(bytes, dest, exe) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-ask-server-'));
  try {
    fs.writeFileSync(path.join(work, 'program.tar.gz'), bytes);
    const out = path.join(work, 'out');
    fs.mkdirSync(out);
    const tar = spawnSync('tar', ['-xzf', 'program.tar.gz', '-C', 'out'], { cwd: work, encoding: 'utf-8' });
    if (tar.status !== 0) throw new Error(`tar couldn't unpack the ask server: ${(tar.stderr || tar.error?.message || '').trim()}`);
    // On the Mac the program and its folder have the same name: look for a file
    const isFile = file => fs.existsSync(file) && fs.statSync(file).isFile();
    const nested = path.join(out, 'openextract-ask');
    const top = isFile(path.join(out, exe)) ? out : isFile(path.join(nested, exe)) ? nested : null;
    if (!top) throw new Error(`The ask server's archive has no ${exe}`);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(top, dest, { recursive: true, verbatimSymlinks: true });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** build/ask-server/, from the download or a local copy: the program's path, or null when nothing is pinned. */
export async function fetchPinned({ platform = hostKey(), from = null, pin = readPin(), stageDir = STAGE_DIR, get = download } = {}) {
  fs.rmSync(stageDir, { recursive: true, force: true });
  if (!pin.version) return null;
  if (!platform || !pin.files[platform]) throw new Error(`No ask server is made for ${platform ?? `${process.platform}-${process.arch}`}`);
  const entry = pin.files[platform];
  const bytes = from ? fs.readFileSync(from) : await get(entry.url);
  checkBytes(bytes, entry, from ?? entry.url);
  unpack(bytes, stageDir, EXE[platform]);
  fs.writeFileSync(path.join(stageDir, PINNED_NAME), `${JSON.stringify({ version: pin.version, file: entry.file, sha256: entry.sha256 }, null, 2)}\n`);
  return path.join(stageDir, EXE[platform]);
}

/** The packaged app carries the pinned program, ready to run; or, with nothing pinned, no ask server at all. */
export function checkCarried(resourcesDir, { pin = readPin(), platform = hostKey() } = {}) {
  const dir = path.join(resourcesDir, 'ask-server');
  if (!pin.version) {
    if (fs.existsSync(dir)) throw new Error(`Nothing is pinned, but the app carries ${dir}`);
    return null;
  }
  const entry = pin.files[platform];
  if (!entry) throw new Error(`No ask server is made for ${platform}`);
  const exe = path.join(dir, EXE[platform]);
  if (!fs.existsSync(exe)) throw new Error(`The app doesn't carry ${exe}`);
  if (process.platform !== 'win32') fs.accessSync(exe, fs.constants.X_OK);
  if (!fs.existsSync(path.join(dir, '_internal'))) throw new Error(`${dir} has no _internal folder: it isn't the PyInstaller folder build`);
  const carried = JSON.parse(fs.readFileSync(path.join(dir, PINNED_NAME), 'utf-8'));
  if (carried.file !== entry.file || carried.sha256 !== entry.sha256) {
    throw new Error(`The app carries ${carried.file} (${carried.sha256}), not the pinned ${entry.file}`);
  }
  return entry;
}

function option(argv, name) {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  if (!argv[i + 1]) throw new Error(`${name} needs a value`);
  return argv[i + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    const pinFile = option(rest, '--pin') ?? PIN_FILE;
    const pinName = path.basename(pinFile);
    if (command === 'fetch') {
      const exe = await fetchPinned({ platform: option(rest, '--platform') ?? hostKey(), from: option(rest, '--from'), pin: readPin(pinFile) });
      if (exe) console.log(exe);
      else console.error(`${pinName} pins no ask server: this build has no Ask.`);
    } else if (command === 'check' && rest[0] && !rest[0].startsWith('--')) {
      const entry = checkCarried(rest[0], { pin: readPin(pinFile) });
      console.log(entry ? `The app carries ${entry.file} (sha256 ${entry.sha256})` : `The app carries no ask server, as ${pinName} says.`);
    } else {
      throw new Error('Usage: ask-server-pin.mjs fetch [--pin <file>] [--platform mac-arm64|win-x64] [--from <file>] | check <resources folder> [--pin <file>]');
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
