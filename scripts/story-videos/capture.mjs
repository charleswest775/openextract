// Takes the stills the story videos are made of, from the real dev app on a synthetic backup.
//
//   node scripts/story-videos/capture.mjs <wide|tall> <work folder> <backup folder>
//
// Each still is saved with the boxes of the things a video points at (shots.json), so the
// drawn cursor lands on the real button. The backup is copied into a throwaway HOME, so the
// start screen finds it and nothing real, and the profile is thrown away too.
// Vite must be serving this checkout on 127.0.0.1:5179. On Linux, run it under xvfb-run.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP = path.resolve(import.meta.dirname, '../..');
const require = createRequire(path.join(APP, 'package.json'));
const { _electron } = require('playwright-core');

const SHAPES = { wide: { width: 1120, height: 790 }, tall: { width: 760, height: 800 } };
const SCALE = 2.5;
const [, , shape, work, backup] = process.argv;
const size = SHAPES[shape];
if (!size || !work || !backup) throw new Error('usage: capture.mjs <wide|tall> <work folder> <backup folder>');

const out = path.join(work, 'shots', shape);
const saves = path.join(work, 'saves', shape);
const home = path.join(work, `home-${shape}`);
for (const d of [out, saves, home]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
const found = path.join(home, 'MobileSync/Backup', path.basename(backup));
fs.cpSync(backup, found, { recursive: true });

const app = await _electron.launch({
  executablePath: path.join(APP, 'node_modules/electron/dist/electron'),
  args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'oe-story-'))}`, APP],
  cwd: APP,
  env: { ...process.env, HOME: home, TZ: 'America/Los_Angeles' },
});
await app.firstWindow();
await new Promise(r => setTimeout(r, 2500));
const page = app.windows().find(w => !w.url().startsWith('devtools://'));
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.closeDevTools());
const cdp = await page.context().newCDPSession(page);
const metrics = (height = size.height) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width: size.width, height, deviceScaleFactor: SCALE, mobile: false });
await metrics();
const wait = ms => page.waitForTimeout(ms);

const shots = { size, scale: SCALE, shots: {} };
// Boxes: { name: text or aria-label the element starts with, or a CSS selector as 'css:…' }
async function ss(name, boxes = {}, clip) {
  await page.mouse.move(2, size.height - 2);
  await wait(120);
  const rects = await page.evaluate(boxes => {
    const all = [...document.querySelectorAll('button,a,[role=tab],[role=radio],label,input')];
    return Object.fromEntries(Object.entries(boxes).map(([k, q]) => {
      const el = q.startsWith('css:') ? document.querySelector(q.slice(4))
        : all.findLast(e => e.textContent.trim() === q)
          ?? all.find(e => (e.getAttribute('aria-label') || '').startsWith(q)) ?? all.find(e => e.textContent.trim().startsWith(q));
      if (!el) return [k, null];
      const r = el.getBoundingClientRect();
      return [k, [r.x, r.y, r.width, r.height]];
    }));
  }, boxes);
  for (const [k, v] of Object.entries(rects)) if (!v) console.log(`  ! ${name}: no box for ${k} (${boxes[k]})`);
  const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 94, ...(clip && { clip: { ...clip, scale: 1 } }) });
  fs.writeFileSync(path.join(out, `${name}.jpg`), Buffer.from(r.data, 'base64'));
  shots.shots[name] = { rects, ...(clip && { clip }) };
}
async function click(text) {
  const ok = await page.evaluate(t => {
    const els = [...document.querySelectorAll('button,a,[role=tab],[role=radio],label')];
    const el = els.findLast(e => e.textContent.trim() === t) ?? els.find(e => (e.getAttribute('aria-label') || '').startsWith(t)) ?? els.find(e => e.textContent.trim().startsWith(t));
    el?.click();
    return !!el;
  }, text);
  if (!ok) throw new Error(`nothing to click: ${text}`);
}
// The "Saved" notices stay up for a while; close them so they don't show in the next screen.
const closeNotices = async () => { await page.evaluate(() => { for (const b of document.querySelectorAll('button[aria-label^="Dismiss"], button[aria-label^="Close"]')) b.click(); }); await wait(400); };
const goHome = async () => { await page.evaluate(() => document.querySelector('.titlebar button[title=Home]')?.click()); await wait(900); await closeNotices(); };
const pickFolder = f => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, f);
const folder = name => { const f = path.join(saves, name); fs.mkdirSync(f, { recursive: true }); return f; };
// What scrolls, all at once: the window is made taller, so the list has more on screen.
async function long(name, height, selector) {
  await metrics(height); await wait(3500);
  const r = await page.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }, selector);
  await ss(name, {}, { x: r[0], y: r[1], width: r[2], height: r[3] });
  shots.shots[name].box = r;
  await metrics(); await wait(700);
}
// The scroll box that holds an element: marks it and gives a selector for it.
const markScroller = (key, inside) => page.evaluate(([key, inside]) => {
  let el = document.querySelector(inside);
  while (el && !(el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  el?.setAttribute('data-story', key);
  return el ? `[data-story="${key}"]` : null;
}, [key, inside]);

// Neither the ask nor "did it come out right?" is part of these videos: tell this throwaway
// profile they've been answered.
await page.evaluate(() => Promise.all([window.openextract.support.markPaid(), window.openextract.feedback.optOutOfExportCheck()]));
await page.reload(); await wait(2500);

await ss('start', { found: "Maren's iPhone", make: 'Back up my iPhone', open: 'Open a backup folder' });
await click("Maren's iPhone");
await page.waitForSelector('.titlebar input[type=search]', { timeout: 60_000 });
await page.waitForFunction(() => /1,410/.test(document.body.innerText), null, { timeout: 60_000 });
await wait(1500);
await ss('home', Object.fromEntries(['Messages', 'WhatsApp', 'Photos', 'Voicemail', 'Notes', 'Address book'].map(t => [t, t]).concat([['search', 'css:.titlebar input[type=search]']])));

// Voicemail
await click('Voicemail'); await wait(1300);
await ss('vm-list', { ingrid: 'Ingrid Lindqvist', save: 'Save' });
await click('Ingrid Lindqvist'); await wait(900);
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Ingrid')).scrollIntoView({ block: 'center' }));
await wait(300);
await ss('vm-open', { row: 'Ingrid Lindqvist', play: 'Play', save: 'Save' });
fs.writeFileSync(path.join(out, 'vm.html'), await page.evaluate(() => document.querySelector('audio')?.outerHTML ?? 'no <audio> in the page'));
await pickFolder(folder('voicemails')); await click('Save'); await wait(2500);
await ss('vm-saved', { save: 'Save' });
await goHome();

// Messages
await click('Messages'); await wait(1300);
await ss('msg-list', { ray: 'Ray Duarte', theo: 'Theo Navarro' });
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Ray Duarte'))?.scrollIntoView({ block: 'center' })); await wait(300);
await ss('msg-list-ray', { ray: 'Ray Duarte' });
await click('Ray Duarte'); await wait(1300);
await ss('ray', { save: 'Save conversation', ray: 'Ray Duarte' });
await pickFolder(folder('ray')); await click('Save conversation'); await wait(900);
await ss('ray-dialog', { pdf: 'Readable document', csv: 'Spreadsheet', save: 'Save' });
await click('Save'); await wait(6000);
await ss('ray-saved'); await closeNotices();
await pickFolder(folder('ray-csv')); await click('Save conversation'); await wait(700); await click('Spreadsheet'); await wait(300);
await ss('ray-dialog-csv', { csv: 'Spreadsheet', save: 'Save' });
await click('Save'); await wait(2500); await closeNotices();
await goHome();

// Photos
await click('Photos'); await wait(4000);
await ss('photos', { save: 'Save', yellowstone: 'Yellowstone 2025' });
const grid = await markScroller('grid', 'img');
if (grid) await long('photos-long', 3200, grid); else console.log('  ! no photo grid found');
await click('Yellowstone 2025'); await wait(3000);
await ss('album', { save: 'Save', yellowstone: 'Yellowstone 2025' });
await click('All Photos'); await page.waitForFunction(() => /170 photos/.test(document.body.innerText)); await wait(800);
await pickFolder(folder('photos')); await click('Save');
await page.waitForFunction(() => /Saved photos/.test(document.body.innerText), null, { timeout: 25_000 })
  .catch(async e => { await page.screenshot({ path: path.join(work, `stuck-${shape}.png`) }); throw e; });
await wait(500);
await ss('photos-saved');
await goHome();

// Notes, timeline, search
await click('Notes'); await wait(1500); await ss('notes'); await goHome();
await click('Timeline'); await wait(2000); await ss('timeline'); await goHome();
await wait(1500);
for (const [i, t] of ['wed', 'wedding'].entries()) { await page.fill('.titlebar input[type=search]', t); await wait(3500); await ss(`search-${i + 1}`, { search: 'css:.titlebar input[type=search]' }); }

fs.writeFileSync(path.join(out, 'shots.json'), JSON.stringify(shots, null, 1));
await app.close();
console.log(`${shape}: ${Object.keys(shots.shots).length} stills in ${out}`);
