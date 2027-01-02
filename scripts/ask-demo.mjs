#!/usr/bin/env node
// Makes the pictures and the film of Ask on openextract.app (website/static/img/ask) from the real app.
//
// The app runs hidden, with a throwaway profile, on a generated sample backup. Its Ask panel talks to the
// real relay code (website/static/api/_lib/ask.js) on this computer, where a stand-in for Claude plays back
// answers Claude really gave about that backup: their words untouched, at the speed they came, with the same
// look-ups, which the real ask server runs again. Nothing reaches Anthropic or openextract.app.
//
//   HOME=<an empty folder> node scripts/ask-demo.mjs --recordings <folder> --backup <backup folder> \
//     --server <openextract-ai>/tests/ask_token_server.py --python <python> --out <folder> [--film]
//
// Needs `npx vite build`, `npx tsc -p tsconfig.electron.json` and playwright-core first. A recording is a JSON
// file: question, answer, calls ([{stop_reason, seconds}], one per Claude turn), tools ([{tool, input}]).
// Recordings hold a backup's words, so they stay out of this repo. HOME must not be a real one: the app
// lists the iPhone backups it finds there. It writes ask-1..3.webp, or with --film demo.mp4
// and its poster (cwebp and ffmpeg make them).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fakeRedis } from './test-helpers/fake-redis.mjs';
import { serverShim } from './ask-relay-local.mjs';
import { launch } from './e2e/harness.mjs';

const require = createRequire(import.meta.url);
const relay = require('../website/static/api/_lib/ask.js');
const vector = require('./fixtures/ai-key-vector.json');
const args = process.argv.slice(2);
const flag = name => args[args.indexOf(`--${name}`) + 1];
const [RECORDINGS, BACKUP, SERVER, PYTHON, OUT] = ['recordings', 'backup', 'server', 'python', 'out'].map(flag);
const FILM = args.includes('--film');
const NICEST = 'maren-d-nicest';
const TRIPS = 'maren-f-trips';
const VIEW = { width: 1280, height: 800 };
/** The stills are 2000 x 1250, as the site's other screenshots; the film is 1920 x 1200. */
const SCALE = (FILM ? 1920 : 2000) / VIEW.width;
const FPS = 30;
/** Where the pointer rests: beside the tiles, so none of them lights up. */
const PARKED = [818, 600];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Claude's recorded answers, played back ──────────────────────────────────

const recordings = [NICEST, TRIPS].map(id => JSON.parse(fs.readFileSync(path.join(RECORDINGS, `${id}.json`), 'utf8')));

/** The recorded look-ups shared out over the turns that made them, the later turns getting what's over. */
function lookupsOf(rec, turn) {
  const turns = rec.calls.filter(c => c.stop_reason === 'tool_use').length;
  const at = i => Math.floor((i * rec.tools.length) / turns);
  return rec.tools.slice(at(turn), at(turn + 1));
}

async function* playBack(request) {
  const event = e => new TextEncoder().encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  const isQuestion = m => m.role === 'user' && m.content.some(b => b.type === 'text');
  const from = request.messages.findLastIndex(isQuestion);
  const question = request.messages[from].content.find(b => b.type === 'text').text;
  const rec = recordings.find(r => r.question === question);
  if (!rec) throw new Error(`no recording of: ${question}`);
  const turn = (request.messages.length - 1 - from) / 2;
  const call = rec.calls[turn];
  const ms = call.seconds * 1000;
  yield event({ type: 'message_start', message: { id: `msg_demo_${Date.now()}`, type: 'message', role: 'assistant',
    model: rec.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  if (call.stop_reason === 'tool_use') {
    await sleep(ms);
    let index = 0;
    for (const t of lookupsOf(rec, turn)) {
      yield event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_demo_${turn}_${index}`, name: t.tool, input: {} } });
      yield event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) } });
      yield event({ type: 'content_block_stop', index: index++ });
    }
  } else {
    const words = rec.answer.match(/\s*\S+/g);
    const first = Math.min(1200, ms / 4);
    const started = Date.now();
    await sleep(first);
    yield event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    for (let i = 0; i < words.length; i += 3) {
      yield event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + 3).join('') } });
      await sleep(Math.max(0, started + first + ((ms - first) * (i + 3)) / words.length - Date.now()));
    }
    yield event({ type: 'content_block_stop', index: 0 });
  }
  yield event({ type: 'message_delta', delta: { stop_reason: call.stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } });
  yield event({ type: 'message_stop' });
}

/** The real relay with its counts in memory, as scripts/ask-relay-local.mjs runs it. */
function startRelay() {
  const env = { ANTHROPIC_API_KEY: 'stand-in', AI_KEY_SIGNING_SEED: vector.seed };
  const deps = { store: fakeRedis(), fetchFn: async (_url, init) => ({ ok: true, status: 200, headers: new Headers(),
    body: playBack(JSON.parse(init.body)) }) };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const ask = { method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') };
    const at = req.url.split('?')[0].split('/').pop();
    if (at === 'messages') return relay.relayMessages(ask, res, env, deps);
    const out = await (at === 'status' ? relay.status : relay.startQuestion)(ask, env, deps);
    return res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/ask` })));
}

// ── The app ─────────────────────────────────────────────────────────────────

const { server, url } = await startRelay();
const profile = fs.mkdtempSync(path.join(OUT, 'profile-'));
// The notice about Anthropic is shown once on a computer: this one has read it
fs.writeFileSync(path.join(profile, 'ask.json'), JSON.stringify({ install: '0'.repeat(32), keys: [], notice: new Date().toISOString() }));
const app = await launch({}, { profile,
  extraArgs: [`--force-device-scale-factor=${SCALE}`, '--use-mock-keychain', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost'],
  env: { OPENEXTRACT_E2E_HIDDEN: '1', OPENEXTRACT_ASK_RELAY: url, OPENEXTRACT_ASK_SERVER: serverShim(SERVER), OPENEXTRACT_ASK_PYTHON: PYTHON,
    OPENEXTRACT_PYTHON: PYTHON, OPENEXTRACT_ENGINE: path.resolve('python') } });
const { page } = app;
const cdp = await page.context().newCDPSession(page);
await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEW, deviceScaleFactor: SCALE, mobile: false });
const panel = page.locator('[data-ask-panel]');
const still = async (name) => {
  await sleep(400);
  const png = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: png, scale: 'device' });
  webp(png, name);
};
const answered = n => page.waitForFunction(k => (document.querySelector('[data-ask-panel]').innerText.match(/ s · \d+ look-up/g) || []).length === k, n, { timeout: 90_000 });
/** Scrolls what's in the panel so that `target` is `top` px below the panel's head. */
const scrollPanel = (target, top, ms = 0) => target.evaluate(async (el, [gap, time]) => {
  const box = document.querySelector('[data-ask-panel] .overflow-y-auto');
  const from = box.scrollTop;
  const by = el.getBoundingClientRect().top - box.getBoundingClientRect().top - gap;
  const start = performance.now();
  for (let t = 0; t < 1;) {
    t = time ? Math.min(1, (performance.now() - start) / time) : 1;
    box.scrollTop = from + by * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);
    await new Promise(r => setTimeout(r, 12));
  }
}, [top, ms]);
const webp = (from, name) => execFileSync('cwebp', ['-quiet', '-q', '84', '-m', '6', from, '-o', path.join(OUT, `${name}.webp`)]);
const card = text => panel.locator('[id^=ask-item-]').filter({ hasText: text });

await app.stubDialogs(BACKUP);
await page.getByText('Open a backup folder').first().click();
await page.locator('input[type=password]').fill('test');
await page.getByRole('button', { name: 'Unlock' }).click();
await page.locator('.titlebar input[type=search]').waitFor({ timeout: 120_000 });
await page.mouse.move(...PARKED);
await sleep(6000); // the whole backup is read, so every card is found at once

const openAsk = page.getByRole('button', { name: 'Ask', exact: true });
const closeAsk = panel.getByRole('button', { name: 'Close Ask' });
const box = panel.getByPlaceholder('Ask about this backup…');
const toThread = page.getByRole('button', { name: 'Open in Messages' });
/** The line of the answer that has these words. */
const line = text => panel.locator('p, li').filter({ hasText: text }).last();

async function stills() {
  await closeAsk.click();
  await openAsk.click();
  await panel.getByText('3 of 3 free').waitFor({ timeout: 60_000 });
  await page.mouse.move(...PARKED);
  await still('ask-1');

  await panel.getByRole('button', { name: recordings[0].question }).click();
  await answered(1);
  await card('Oh Maren').click();
  await toThread.click();
  await page.mouse.move(...PARKED);
  await sleep(2500);
  await scrollPanel(line('Friends'), 4);
  await still('ask-2');

  await box.fill(recordings[1].question);
  await box.press('Enter');
  await answered(2);
  await line('really this blue').getByRole('button').last().click();
  await sleep(1500);
  await card('really this blue').click();
  await toThread.click();
  await page.mouse.move(...PARKED);
  await box.blur();
  await sleep(2500);
  await scrollPanel(line('really this blue'), 6);
  await still('ask-3');
}

/** The film: frames as the window draws them, with a pointer drawn over the page (the window is hidden, so it has none). */
async function film() {
  const frames = [];
  const marks = {};
  const mark = (name) => { marks[name] = Date.now() / 1000; };
  await closeAsk.click();
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'demo-pointer';
    el.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5v17l4.4-4.2 2.9 6.5 3-1.3-2.9-6.4h6.1z" fill="#1c1a17" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    el.style.cssText = 'position:fixed;left:-5px;top:-2px;z-index:2147483647;pointer-events:none;transform:translate(560px,470px)';
    document.documentElement.append(el);
  });
  let at = [560, 470];
  const glide = async (x, y, ms = 700) => {
    const [x0, y0] = at;
    const start = Date.now();
    for (let t = 0; t < 1;) {
      t = Math.min(1, (Date.now() - start) / ms);
      const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      const [px, py] = [x0 + (x - x0) * e, y0 + (y - y0) * e];
      await page.evaluate(([a, b]) => { document.getElementById('demo-pointer').style.transform = `translate(${a}px,${b}px)`; }, [px, py]);
      await page.mouse.move(px, py);
      await sleep(8);
    }
    at = [x, y];
  };
  const press = async (target, { ms = 700, dx = 0.5 } = {}) => {
    const b = await target.boundingBox();
    await glide(b.x + b.width * dx, b.y + b.height / 2, ms);
    await sleep(250);
    await page.evaluate(([x, y]) => {
      const ring = document.createElement('div');
      ring.style.cssText = `position:fixed;left:${x - 18}px;top:${y - 18}px;width:36px;height:36px;border-radius:50%;background:rgba(181,82,46,.35);z-index:2147483646;pointer-events:none`;
      document.documentElement.append(ring);
      ring.animate([{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1.2)', opacity: 0 }], 450).finished.then(() => ring.remove());
    }, at);
    await page.mouse.click(...at);
  };

  fs.mkdirSync(path.join(OUT, 'frames'), { recursive: true });
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const name = `${String(frames.length).padStart(5, '0')}.jpg`;
    frames.push({ name, at: metadata.timestamp });
    fs.writeFileSync(path.join(OUT, 'frames', name), Buffer.from(data, 'base64'));
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  await sleep(300);
  mark('start');
  await sleep(500);
  await press(openAsk);
  mark('opened');
  await panel.getByText('3 of 3 free').waitFor({ timeout: 60_000 });
  mark('ready');
  await sleep(700);
  await press(panel.getByRole('button', { name: recordings[0].question }));
  mark('asked1');
  await glide(...PARKED, 800);
  await panel.getByText('warmest things').waitFor({ timeout: 60_000 });
  mark('answering1');
  await answered(1);
  mark('answered1');
  await sleep(400);
  await scrollPanel(line('Friends'), 4, 1100);
  await sleep(900);
  await press(card('Oh Maren'), { dx: 0.35 });
  await sleep(1000);
  await press(toThread, { ms: 600 });
  await sleep(400);
  await glide(...PARKED, 700);
  await sleep(1300);
  await press(box, { dx: 0.3 });
  await box.pressSequentially(recordings[1].question, { delay: 45 });
  await sleep(300);
  await press(panel.getByRole('button', { name: 'Ask', exact: true }), { ms: 450 });
  mark('asked2');
  await glide(...PARKED, 800);
  await panel.getByText('I found seven trips').waitFor({ timeout: 60_000 });
  mark('answering2');
  await answered(2);
  mark('answered2');
  await sleep(400);
  await scrollPanel(line('really this blue'), 120, 1200);
  await sleep(600);
  await press(line('really this blue').getByRole('button').last());
  await sleep(1000);
  await press(card('really this blue'), { ms: 600, dx: 0.35 });
  await sleep(1100);
  await press(toThread, { ms: 600 });
  await sleep(500);
  await glide(...PARKED, 700);
  await sleep(2200);
  mark('end');
  await cdp.send('Page.stopScreencast');
  // Only waiting is cut, and never all of it: the backup opening for Ask, and Claude looking things up. The
  // answers themselves come at the speed they came.
  const cuts = [[marks.opened + 0.8, marks.ready], [marks.asked1 + 1.3, marks.answering1 - 1.2], [marks.asked2 + 1.3, marks.answering2 - 1.2]]
    .filter(([from, to]) => to > from);
  const seconds = marks.end - marks.start - cuts.reduce((n, [from, to]) => n + to - from, 0);
  const shown = [];
  for (let k = 0, i = 0; k < seconds * FPS; k++) {
    let t = marks.start + k / FPS;
    for (const [from, to] of cuts) if (t >= from) t += to - from;
    while (frames[i + 1]?.at <= t) i++;
    shown.push(path.join(OUT, 'frames', frames[i].name));
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-an',
    '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int+full_chroma_inp,'
      + 'format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', '23', '-movflags', '+faststart', path.join(OUT, 'demo.mp4')],
  { input: Buffer.concat(shown.map(f => fs.readFileSync(f))), maxBuffer: 1 << 26 });
  webp(shown[shown.length - 1], 'demo-poster');
  console.log(Object.entries(marks).map(([k, v]) => `${k} ${(v - marks.start).toFixed(1)}`).join(', '), `; ${seconds.toFixed(1)} s`);
}

try {
  await (FILM ? film() : stills());
} catch (err) {
  await page.screenshot({ path: path.join(OUT, 'stuck.png') });
  console.error(err);
  process.exitCode = 1;
}
console.log(app.seriousErrors());
await app.close();
server.close();
