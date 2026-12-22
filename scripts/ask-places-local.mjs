#!/usr/bin/env node
// The website on this computer (website/static) with the Ask edition's places working, for trying the page:
//
//   node scripts/ask-places-local.mjs [--left 3] [--port 8790]
//
// The real code (website/static/api/_lib/ask-places.js) with its counts in memory, a made-up edition file, and a
// stand-in for the private feedback repo that prints each issue here. Nothing leaves this computer, except that a
// taken place's url is a GitHub address that doesn't exist, so the download itself is GitHub's "not found" page.
//
//   --left N         start with N places left (default: all of them); 0 is full, 1 shows the last one going
//   --places N       how many there are in all (default 50)
//   --soon           not out yet, as the committed ask-edition.json says until the release
//   --edition FILE   another edition file, such as website/static/api/_lib/ask-edition.json
//   --down           the store isn't set up (503)
//   --one-network    count every visit as one internet connection, so the 4th new place in a day is refused;
//                    otherwise each request is its own
//
// An email address that starts with "fail@" can't be saved (email_saved: false).
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fakeRedis } from './test-helpers/fake-redis.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'website', 'static');
const askPlaces = require(path.join(site, 'api/_lib/ask-places.js'));
const vector = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));

const madeUpFile = (file, size) => ({ file, size, sha256: '0'.repeat(64), url: `${askPlaces.RELEASES}app-v0.28.0-ask.1/${file}` });
/** An edition file as it will be once the Ask edition is out. */
export const MADE_UP_EDITION = {
  version: '0.28.0-ask.1',
  files: {
    mac: madeUpFile('OpenExtract-0.28.0-ask.1-arm64.dmg', 214_000_000),
    windows: madeUpFile('OpenExtract-Setup-0.28.0-ask.1.exe', 187_000_000),
  },
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};

/** The file for an address, with Vercel's cleanUrls (/support is support.html), or null. */
function fileFor(pathname) {
  let at;
  try {
    at = path.join(site, decodeURIComponent(pathname));
  } catch {
    return null;
  }
  if (at !== site && !at.startsWith(site + path.sep)) return null;
  const isFile = f => fs.statSync(f, { throwIfNoEntry: false })?.isFile();
  return [at, `${at.replace(/[\\/]+$/, '')}.html`, path.join(at, 'index.html')].find(isFile) || null;
}

/** The feedback repo's stand-in: says what would be filed. */
function standInGitHub(log) {
  let issues = 0;
  return async (url, init) => {
    const issue = JSON.parse(init.body);
    const ok = !issue.body.includes('`fail@');
    log(`[feedback repo] ${ok ? 'filed' : 'refused'}: ${issue.title} [${(issue.labels || []).join(', ')}]\n${issue.body.replace(/^/gm, '    ')}`);
    return { ok, status: ok ? 201 : 500, json: async () => ({ number: ++issues }) };
  };
}

export async function startSite({ port = 8790, places = 50, left = places, edition = MADE_UP_EDITION, down = false,
  oneNetwork = false, log = console.log } = {}) {
  const store = fakeRedis();
  await store.run([['SET', 'ask:places:taken', places - left]]);
  const env = { AI_KEY_SIGNING_SEED: vector.seed, ASK_EDITION_PLACES: String(places), GITHUB_FEEDBACK_TOKEN: 'stand-in' };
  const deps = { edition, fetchFn: standInGitHub(log), ...(down ? {} : { store }) };
  let visits = 0;
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/ask/places') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = undefined;
      }
      const headers = { ...req.headers, 'x-forwarded-for': oneNetwork ? '127.0.0.1' : `local-${++visits}` };
      const out = await askPlaces.places({ method: req.method, headers, body }, env, deps);
      log(`[places] ${req.method} → ${out.status} ${JSON.stringify(out.body)}`);
      res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': askPlaces.cacheFor(req.method, out.status) });
      res.end(JSON.stringify(out.body));
      return;
    }
    // The site's other functions aren't here
    const file = pathname.startsWith('/api/') ? null : fileFor(pathname);
    const shown = file || path.join(site, '404.html');
    res.writeHead(file ? 200 : 404, { 'content-type': TYPES[path.extname(shown)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(shown).pipe(res);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return { server, store, url: `http://127.0.0.1:${server.address().port}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const places = Number(flag('places') ?? 50);
  const left = Number(flag('left') ?? places);
  if (![places, left].every(Number.isInteger) || left < 0 || left > places) {
    console.error('--left and --places are whole numbers, with no more left than there are places.');
    process.exit(2);
  }
  const edition = args.includes('--soon') ? { version: null, files: {} }
    : flag('edition') ? JSON.parse(fs.readFileSync(path.resolve(flag('edition')), 'utf8')) : MADE_UP_EDITION;
  const { url } = await startSite({ port: Number(flag('port') ?? 8790), places, left, edition,
    down: args.includes('--down'), oneNetwork: args.includes('--one-network') });
  console.log(`The website, with ${edition.version ? `${left} of ${places} places left` : 'the Ask edition not out yet'}: ${url}`);
  console.log(`The count: ${url}/api/ask/places`);
}
