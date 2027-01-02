// Shared plumbing for the end-to-end suites in scripts/e2e/suites: launching OpenExtract under
// Playwright, finding things on screen, the shared Save dialog and in-app notices, and
// recording checks and timings. See scripts/e2e/run.mjs for how a run is put together.
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(ROOT, 'package.json'));

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const num = s => (s == null ? null : Number(String(s).replace(/,/g, '')));

// ── Results ──────────────────────────────────────────────────────────────────

export const results = { platform: `${process.platform}-${process.arch}`, started: new Date().toISOString(), checks: [], timings: [] };
let currentSuite = '';
export function setSuite(name) { currentSuite = name; }

// Checks that fail because of a known app bug, by full name ("suite: check"). Like the corpus's
// known_issues.json these are strict: a listed check that passes fails the run, so the entry
// gets removed in the PR that fixes the bug.
const KNOWN = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'e2e', 'known-issues.json'), 'utf-8'))
  .issues.filter(i => !i.platforms || i.platforms.includes(process.platform)).map(i => [i.check, i.reason]));

export function check(name, ok, detail) {
  const full = `${currentSuite}: ${name}`;
  const known = KNOWN[full];
  if (known !== undefined) {
    const entry = { name: full, ok: !ok, xfail: true, reason: known, detail };
    results.checks.push(entry);
    console.log(ok ? `FAIL ${full} — listed in scripts/e2e/known-issues.json but passes now: remove the entry` : `XFAIL ${full} (${known})`);
    return !!ok;
  }
  results.checks.push({ name: full, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${full}${detail !== undefined && !ok ? ' — ' + JSON.stringify(detail).slice(0, 1500) : ''}`);
  return !!ok;
}

// Timings feed the performance budgets in scripts/e2e/budgets.json. Budgets are per OS and
// generous enough for a slow CI runner; going over one fails the run. Every timing is kept in
// results.json, so slowdowns show up as a trend before they cross a budget.
const BUDGETS = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'e2e', 'budgets.json'), 'utf-8'));
export function timing(name, ms) {
  const budget = BUDGETS[name]?.[process.platform] ?? BUDGETS[name]?.default;
  results.timings.push({ name, ms: Math.round(ms), budget });
  console.log(`TIME ${name}: ${Math.round(ms)} ms${budget ? ` (budget ${budget})` : ''}`);
  if (budget) check(`${name} within ${budget} ms`, ms <= budget, { ms: Math.round(ms) });
}

/** Something counted rather than timed (how many cards are drawn), against its budget in budgets.json the same way. */
export function counted(name, n, unit) {
  const budget = BUDGETS[name]?.[process.platform] ?? BUDGETS[name]?.default;
  results.timings.push({ name, count: n, unit, budget });
  console.log(`COUNT ${name}: ${n} ${unit}${budget ? ` (budget ${budget})` : ''}`);
  if (budget) check(`${name} within ${budget} ${unit}`, n <= budget, { [unit]: n });
}

export async function timed(name, fn) {
  const t0 = performance.now();
  const value = await fn();
  timing(name, performance.now() - t0);
  return value;
}

/**
 * The Photos screen's title line, right under its title: "205 photos and videos", "40 photos from these dates",
 * "Portland: 20 photos", "Favorites in Portland: 3 photos".
 */
export const PHOTOS_HEADER = /\bPhotos\s*\n+\s*(?:[^\n]*: )?([\d,]+) (?:photos and videos|photo or video|photos?|videos?|Live Photos?|screenshots?)(?: from these dates)?\s*\n/;

// ── Launching ────────────────────────────────────────────────────────────────

/** The Electron executable for the unpackaged development build in node_modules. */
function devElectron() {
  if (process.platform === 'darwin') return path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  return path.join(ROOT, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
}

/**
 * Whether the packaged app under test carries the OpenExtract AI add-on (resources/ai-addon/*.mcpb,
 * beside the executable, or in Contents/Resources on a Mac), which turns Ask AI on. A development
 * build never does here: launch() leaves out the variables that would.
 */
export function carriesAddon(target) {
  if (!target.app) return false;
  const resources = process.platform === 'darwin'
    ? path.join(target.app, '..', '..', 'Resources')
    : path.join(path.dirname(target.app), 'resources');
  try {
    return fs.readdirSync(path.join(resources, 'ai-addon')).some(f => f.endsWith('.mcpb'));
  } catch {
    return false;
  }
}

/**
 * Starts OpenExtract with a throwaway profile (or `profile`, to test what a second launch
 * remembers). With `target.app` it starts that executable (a packaged or installed build);
 * otherwise the development build from this checkout, with the renderer from dist/ and the
 * engine from python/ (OPENEXTRACT_E2E=1, see electron/main.ts). `asksAboutUpdates`: "Keep
 * OpenExtract up to date?" comes up as it does for a person, in the development build too; any
 * other suite never sees it (openBackup).
 */
export async function launch(target, { profile, extraArgs = [], env = {}, asksAboutUpdates = false } = {}) {
  const { _electron: electron } = require('playwright-core');
  const userData = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'oe-e2e-profile-'));
  const args = [`--user-data-dir=${userData}`, ...extraArgs];
  if (process.platform === 'linux') args.push('--no-sandbox');
  const options = { args, timeout: 120_000, env: { ...process.env, ...env } };
  // The suites test the app without Ask AI (a development build, or a package built without the
  // add-on, as Pre-release check makes): a development build would turn it on from these variables
  // (electron/aiAddon.ts), so they're left out unless a suite asks for them.
  for (const name of ['OPENEXTRACT_AI_INDEX_URL', 'OPENEXTRACT_AI_BUNDLED_MCPB']) {
    if (!(name in env)) delete options.env[name];
  }
  if (target.app) {
    options.executablePath = target.app;
  } else {
    options.executablePath = devElectron();
    options.args.push(ROOT);
    options.cwd = ROOT;
    options.env.OPENEXTRACT_E2E = '1';
    if (asksAboutUpdates) options.env.OPENEXTRACT_E2E_UPDATES = '1';
  }
  const t0 = performance.now();
  const app = await electron.launch(options);
  // Links the app opens in the browser are recorded instead (globalThis.__opened, read with
  // App.opened()): a real browser would open on the tester's screen, and on Linux the one it
  // starts keeps the app from closing, so the run hangs.
  // Right after launch the main process can still swap its execution context, and an
  // evaluate that lands then fails with "Execution context was destroyed" (seen on GitHub's
  // macOS runners on the first launch of a run). Wait a moment and try again.
  for (let attempt = 1; ; attempt++) {
    try {
      await app.evaluate(({ shell }) => {
        globalThis.__opened = [];
        shell.openExternal = async url => { globalThis.__opened.push(['external', url]); };
      });
      break;
    } catch (e) {
      if (attempt >= 10 || !/Execution context was destroyed/.test(String(e?.message))) throw e;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  const page = await app.firstWindow();
  // Windows draws no frames for a window that was never shown, and a scroll by a key or the
  // scroll bar waits for one: a page with nothing on it. Each picture taken of it makes a frame.
  if (process.platform === 'win32' && target.background) {
    await app.evaluate(({ BrowserWindow }) => {
      let busy = false;
      setInterval(async () => {
        // The app's own window: not the hidden one that prints a PDF, which may hang over it
        const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && /\/dist\/index\.html/.test(w.webContents.getURL()));
        if (busy || !win || win.isDestroyed()) return;
        busy = true;
        try { await win.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }, { stayHidden: true }); } catch { /* closing */ }
        busy = false;
      }, 30);
    });
  }
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)); });
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.waitForLoadState('domcontentloaded');
  // The app is ready once the home screen offers to open a backup.
  // Interval polling, not requestAnimationFrame: a window that isn't painted (no display)
  // never fires animation frames.
  await page.waitForFunction(() => /Open a backup folder|All backups|Your backups/.test(document.body.innerText), null, { timeout: 120_000, polling: 250 });
  const launchMs = performance.now() - t0;
  return Object.assign(new App(app, page, errors, userData, launchMs), { asksAboutUpdates });
}

// ── Driving the app ──────────────────────────────────────────────────────────

export class App {
  constructor(app, page, errors, profile, launchMs) {
    Object.assign(this, { app, page, errors, profile, launchMs });
  }

  /** Errors from the renderer, minus Chromium noise that isn't the app's. */
  seriousErrors() {
    return this.errors.filter(e => !/Autofill|DevTools|favicon|Electron Security Warning/i.test(e));
  }

  async close() { await this.app.close().catch(() => {}); }

  /** What the app asked the shell to open since the last call, as [kind, target] pairs. */
  opened() { return this.app.evaluate(() => globalThis.__opened.splice(0)); }

  eval(fn, arg) { return this.page.evaluate(fn, arg); }

  /** The next folder and file pickers answer with `dir` (and `dir/<suggested name>` for files). */
  stubDialogs(dir) {
    // Runs in the main process, where `require` isn't in scope; path.sep comes from this side.
    return this.app.evaluate(({ dialog }, [dir, sep]) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: dir + sep + String((o && o.defaultPath) || 'export').split(/[\\/]/).pop() });
    }, [dir, path.sep]);
  }

  /**
   * The next pickers are cancelled, as if with Cancel in a chooser that opened. A real chooser takes
   * focus from the window, so the window hears 'blur' first: on Linux, a cancel without it is a
   * chooser that never appeared, and electron/main.ts runPicker says so in a message box that
   * nothing here would answer.
   */
  cancelDialogs() {
    return this.app.evaluate(({ dialog, BrowserWindow }) => {
      const cancel = (result) => async () => {
        for (const w of BrowserWindow.getAllWindows()) w.emit('blur');
        return result;
      };
      dialog.showOpenDialog = cancel({ canceled: true, filePaths: [] });
      dialog.showSaveDialog = cancel({ canceled: true, filePath: undefined });
    });
  }

  text() {
    // Ask's panel is open beside every screen in a build that carries Ask: its words aren't the screen's.
    return this.page.evaluate(() => {
      const ask = document.querySelector('[data-ask-panel]')?.innerText;
      return ask ? document.body.innerText.replace(ask, () => '') : document.body.innerText;
    });
  }

  /** Clicks the first button/link/tab whose text is `label` (or starts with it). */
  click(label, { within } = {}) {
    return this.page.evaluate(([label, within]) => {
      const root = within ? document.querySelector(within) : document;
      if (!root) return false;
      const els = [...root.querySelectorAll('button, a, [role="button"], [role="tab"], [role="radio"]')].filter(e => !e.disabled);
      const el = els.find(e => e.textContent?.trim() === label) ?? els.find(e => e.getAttribute('aria-label') === label)
        ?? els.find(e => e.textContent?.trim().startsWith(label));
      if (!el) return false;
      el.click();
      return true;
    }, [label, within ?? null]);
  }

  /** Clicks the screen's own Save, at the right end of its Save buttons (SaveButtons), whatever number it says. */
  saveShown() {
    return this.page.evaluate(() => {
      const save = [...document.querySelectorAll('[data-save-buttons] button')].at(-1);
      if (!save || save.disabled) return false;
      save.click();
      return true;
    });
  }

  /** Waits until `fn` (run in the page) returns something truthy; returns it, or null on timeout. */
  async waitFor(fn, arg, ms = 30_000) {
    try {
      const handle = await this.page.waitForFunction(fn, arg, { timeout: ms, polling: 100 });
      return await handle.jsonValue();
    } catch { return null; }
  }

  /**
   * Picks the screen's From and To (DateRange) in the calendar, as a person does, each 'YYYY-MM-DD' or
   * '' for none; `within`: the Save window's own. Throws when the calendar won't let a day be picked.
   */
  pickDates(from, to, { within = '' } = {}) {
    return this.page.evaluate(async ([from, to, within]) => {
      const $ = selector => document.querySelector(selector);
      const when = async (what, found) => {
        for (const end = Date.now() + 5000; Date.now() < end;) {
          const got = found();
          if (got) return got;
          await new Promise(r => setTimeout(r, 10));
        }
        throw new Error(`the calendar: no ${what}`);
      };
      const press = async selector => (await when(selector, () => $(selector))).click();
      const box = side => `${within} [data-date=${side}]`;
      const pick = async (side, day) => {
        if (!$(`[data-day-picker=${side}]`)) await press(box(side));
        await when(`calendar for ${side}`, () => $(`[data-day-picker=${side}]`));
        if (day) {
          if ($('[data-pick=months]')) await press('[data-pick=months]');
          await press(`[data-pick="${day.slice(0, 7)}"]:not(:disabled)`);
          await press(`[data-pick="${day}"]:not(:disabled)`);
        } else await press('[data-pick=none]');
        await when(`${day || 'empty'} in ${side}`, () => $(box(side))?.dataset.day === day);
      };
      // Without an end, any day can be the start
      if ($(box('to')).dataset.day) await pick('to', '');
      if ($(box('from')).dataset.day !== from) await pick('from', from);
      if (to || $('[data-day-picker]')) await pick('to', to);
      await when('closed calendar', () => !$('[data-day-picker]'));
    }, [from, to, within]);
  }

  /**
   * Every message of the open chat, oldest first, as {id, text, plays, starred}: only the ones near the screen
   * are in the page (ChatThread), so it scrolls through them all. Waits up to `ms` for there to be `want`.
   */
  async wholeThread(want, ms = 15_000) {
    for (const end = Date.now() + ms; ;) {
      const got = await this.page.evaluate(async () => {
        const pane = document.querySelector('[data-thread-scroll]');
        if (!pane?.querySelector('[data-message-id]')) return [];
        const seen = new Map(), wait = ms => new Promise(r => setTimeout(r, ms));
        const older = () => pane.dataset.more.includes('older');
        pane.scrollTop = pane.scrollHeight;
        for (let n = 0; n < 2000; n++) {
          await wait(30);
          for (const e of [...pane.querySelectorAll('[data-message-id]')].reverse()) {
            if (!seen.has(e.dataset.messageId)) {
              seen.set(e.dataset.messageId, { id: Number(e.dataset.messageId), text: e.textContent, starred: !!e.querySelector('[aria-label=Starred]'),
                plays: [...e.querySelectorAll('button')].filter(b => b.textContent.trim().startsWith('Play voice message')).length });
            }
          }
          if (pane.scrollTop <= 0 && !older()) break;
          pane.scrollTop -= pane.clientHeight;
        }
        pane.scrollTop = pane.scrollHeight;
        await wait(30);
        return [...seen.values()].reverse();
      });
      if (want === undefined || got.length === want || Date.now() > end) return got;
      await sleep(200);
    }
  }

  /** Brings one message of the open chat on screen, wherever it is; false if it isn't there. */
  showInThread(id) {
    return this.page.evaluate(async id => {
      const pane = document.querySelector('[data-thread-scroll]'), find = () => pane.querySelector(`[data-message-id="${id}"]`);
      pane.scrollTop = pane.scrollHeight;
      for (let n = 0; n < 2000; n++) {
        await new Promise(r => setTimeout(r, 30));
        if (find()) { find().scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 60)); return !!find(); }
        if (pane.scrollTop <= 0) return false;
        pane.scrollTop -= pane.clientHeight;
      }
      return false;
    }, id);
  }

  /**
   * Scrolls the Photos grid from its top to its end (or back up, `down: false`) as someone looking through
   * it would, most of a screen at a time: only the photos near the screen are in the page
   * (src/hooks/usePhotoWindow.ts). Waits at each stop for the pictures on screen, and at the end for the
   * next page of the list. Returns every photo seen (its place, `of` how many, what the tile shows, whether
   * it's a favorite or picked) and what went wrong on the way: out of order, moved by more than the scroll,
   * empty space on screen, pictures that never came. `steps`: no further than that many, from where it is.
   */
  async walkPhotos({ down = true, steps = Infinity } = {}) {
    await this.page.evaluate(installPhotoWalk);
    return this.page.evaluate(([down, steps]) => window.__photos.walk(down, steps), [down, steps]);
  }

  waitForText(re, ms = 30_000) {
    return this.waitFor((src) => {
      const ask = document.querySelector('[data-ask-panel]')?.innerText; // as text()
      const words = document.body.innerText;
      return new RegExp(src, 'i').test(ask ? words.replace(ask, () => '') : words);
    }, re.source, ms);
  }

  async home() {
    await this.page.evaluate(() => document.querySelector('.titlebar button[title=Home]')?.click());
    await this.waitFor(() => document.querySelector('button[aria-label^="Messages"], button[aria-label^="Timeline"]'), null, 15_000);
  }

  /** Closes the open backup ("All backups" is on its home page) and waits for the backups list. */
  async closeBackup() {
    await this.home();
    await this.click('All backups');
    return !!(await this.waitFor(() => !document.querySelector('.titlebar input[type=search]')
      && [...document.querySelectorAll('button')].some(b => b.textContent.includes('Open a backup')), null, 15_000));
  }

  /** The home page's tiles once their counts have loaded (they arrive after the page). */
  async homeTiles() {
    await this.home();
    await this.waitFor(() => /^Messages, [\d,]+$/.test(document.querySelector('button[aria-label^="Messages"]')?.getAttribute('aria-label') ?? ''), null, 30_000);
    return this.tiles();
  }

  /** The backup home page's tiles: { Messages: 1410, Photos: 170, Timeline: null, ... }. */
  tiles() {
    return this.page.evaluate(() => Object.fromEntries([...document.querySelectorAll('button[aria-label]')]
      .map(b => b.getAttribute('aria-label').split(', '))
      .filter(([n]) => !['Help', 'Settings', 'Dismiss', 'Close'].includes(n))
      .map(([n, c]) => [n, c == null ? null : Number(c.replace(/,/g, ''))])));
  }

  /** Opens a screen from the backup home page by its tile or link text; resolves once `ready` matches. */
  async open(name, ready) {
    await this.home();
    const clicked = await this.page.evaluate(n => {
      const tile = [...document.querySelectorAll('button[aria-label]')].find(b => b.getAttribute('aria-label').split(',')[0] === n);
      const el = tile ?? [...document.querySelectorAll('button, a')].find(b => b.textContent.trim().startsWith(n));
      if (!el) return false;
      el.click();
      return true;
    }, name);
    if (!clicked) return false;
    if (ready) return !!(await this.waitForText(ready, 60_000));
    await sleep(800);
    return true;
  }

  // In-app notices: role=status for "Saved …", role=alert for errors. A save's notice is on its own
  // or at the top of the card that follows the save (no role: the card has it). Successes fade after a
  // few seconds, so trackNotices() records each one as it appears and waitNotice() reads that.
  notices() {
    return this.page.evaluate(() => [...document.querySelectorAll('[data-save-notice]')]
      .map(n => ({ kind: n.getAttribute('role') ?? 'status', text: n.innerText.trim() })));
  }

  clearNotices() {
    return this.page.evaluate(() => document.querySelectorAll('[data-save-notice] button[aria-label=Dismiss]').forEach(b => b.click()));
  }

  /** From now on, record every notice that appears (window.__seenNotices). */
  trackNotices() {
    return this.page.evaluate(() => {
      window.__seenNotices = [];
      window.__noticeObserver?.disconnect();
      const seen = new Set();
      const scan = () => document.querySelectorAll('[data-save-notice]').forEach(n => {
        if (seen.has(n)) return;
        seen.add(n);
        window.__seenNotices.push({ kind: n.getAttribute('role') ?? 'status', text: n.innerText.trim() });
      });
      window.__noticeObserver = new MutationObserver(scan);
      window.__noticeObserver.observe(document.body, { childList: true, subtree: true });
    });
  }

  /** The first notice since trackNotices(), waiting up to `ms` for one. */
  async waitNotice(ms = 120_000) {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const n = await this.page.evaluate(() => window.__seenNotices ?? null);
      if (n === null) { const now = await this.notices(); if (now.length) return { ms: performance.now() - t0, notice: now[0] }; }
      else if (n.length) return { ms: performance.now() - t0, notice: n[0] };
      await sleep(100);
    }
    return { ms, notice: null };
  }

  /** The formats the open Save dialog offers. */
  saveFormats() {
    return this.waitFor(() => {
      const d = document.querySelector('[role=dialog]');
      return d && [...d.querySelectorAll('input[name=save-format]')].map(i => i.value);
    }, null, 10_000);
  }

  /**
   * In the open Save dialog: pick a format (and one file per conversation or all in one), then Save.
   * The first save of a run asks "What's this worth to you?" first (PriceStep): see passPriceStep.
   */
  async saveAs(format, mode) {
    const clicked = await this.pickAndSave(format, mode);
    if (!clicked) return clicked;
    // Either the step shows, or the dialog closes and the save starts.
    const step = await this.waitFor(() => document.querySelector('[data-price-step]') ? 'step'
      : document.querySelector('[role=dialog] input[name=save-format]') ? null : 'gone', null, 3_000);
    if (step === 'step') await this.passPriceStep();
    return clicked;
  }

  /** The price step is open: keep its main buttons, in order, in `priceSteps`, and save without paying. */
  async passPriceStep() {
    const buttons = await this.page.evaluate(() => {
      const s = document.querySelector('[data-price-step]');
      if (!s) return null;
      const seen = [...s.querySelectorAll('.hearth-primary-btn, .hearth-ghost-btn')].map(b => b.textContent.trim());
      [...s.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save without paying')?.click();
      return seen;
    });
    if (buttons) (this.priceSteps ??= []).push(buttons);
    return buttons;
  }

  /** Whether the open Save dialog's Save can be clicked: off for a moment while what it will save is counted. */
  saveReady(ms = 10_000) {
    return this.waitFor(() => [...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Save' && !b.disabled) || null, null, ms);
  }

  async pickAndSave(format, mode) {
    await this.saveFormats();
    const picked = await this.page.evaluate(([format, mode]) => {
      const d = document.querySelector('[role=dialog]');
      // No format (or 'only'): take the first, for screens that offer just one.
      const radio = format && format !== 'only' ? d?.querySelector(`input[name=save-format][value=${format}]`) : d?.querySelector('input[name=save-format]');
      if (!radio) return false;
      radio.click();
      if (mode) [...d.querySelectorAll('input[name=save-mode]')][mode === 'merged' ? 1 : 0]?.click();
      return true;
    }, [format, mode ?? null]);
    return picked && !!(await this.saveReady()) && this.click('Save', { within: '[role=dialog]' });
  }

  /** Clicks `button`, saves as `format` into a fresh folder (or, with `keep`, the folder as it is), and returns the notice and files. */
  async exportTo(dir, button, format, { mode, within, timeoutMs, keep, folders } = {}) {
    if (!keep) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    await this.stubDialogs(dir);
    await this.clearNotices();
    await this.trackNotices();
    const t0 = performance.now();
    const clicked = typeof button === 'function' ? await button() : await this.click(button, { within });
    if (!clicked) return { clicked: false, files: [] };
    // Kinds with one format skip the Save dialog and start right away, after the price step in
    // its own window on the first save of a run.
    const waitNext = () => this.waitFor(() => document.querySelector('[data-price-step]') ? 'price'
      : document.querySelector('[role=dialog] input[name=save-format]') ? 'dialog'
      : window.__seenNotices?.length ? 'notice' : null, null, 15_000);
    let next = await waitNext();
    if (next === 'price') {
      await this.passPriceStep();
      next = await waitNext();
    }
    // "Put them in", when the whole library is saved
    if (next === 'dialog' && folders) await this.page.selectOption('[role=dialog] select', folders);
    const saved = next === 'dialog' ? await this.saveAs(format, mode) : next === 'notice' ? 'no dialog' : false;
    const { notice } = await this.waitNotice(timeoutMs);
    // Some exports report before the last file is closed; give the folder a moment to settle.
    await sleep(300);
    return { clicked: true, saved, notice, ms: performance.now() - t0, files: listFiles(dir) };
  }

  /** Calls window.openextract.<path>(...args) in the renderer, through the preload bridge. */
  api(apiPath, ...args) {
    return this.page.evaluate(async ([apiPath, args]) => {
      const fn = apiPath.split('.').reduce((o, k) => o?.[k], window.openextract);
      if (typeof fn !== 'function') return { __missing: apiPath };
      try { return { value: await fn(...args) }; } catch (e) { return { __error: String(e?.message ?? e) }; }
    }, [apiPath, args]);
  }

  /** Opens the backup in `dir` from the welcome / backups screen; answers the password prompt if one appears. */
  async openBackup(dir, password) {
    // An installed app asks "Keep OpenExtract up to date?" after a save, in the corner the last photos and
    // messages are in, until it's answered: "Not now" before it comes up
    if (!this.asksAboutUpdates) {
      await this.page.evaluate(async () => {
        const updates = window.openextract.updates;
        const state = await updates?.getState().catch(() => null);
        if (state?.supported && state.autoCheck === null) await updates.askLater();
      });
    }
    await this.stubDialogs(dir);
    await this.waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Open a backup')), null, 15_000);
    const t0 = performance.now();
    if (!(await this.click('Open a backup folder')) && !(await this.click('Open a backup'))) {
      return { opened: false, error: 'no "Open a backup folder" button', screen: (await this.text()).slice(0, 300) };
    }
    let state;
    let unlockStarted = null;
    for (let i = 0; i < 1200; i++) {
      await sleep(100);
      state = await this.page.evaluate(() => ({
        password: !!document.querySelector('input[type=password]'),
        passwordError: document.querySelector('input[type=password]')?.closest('[role=dialog], form, div')?.querySelector('.text-apple-error')?.textContent.trim(),
        opened: !!document.querySelector('.titlebar input[type=search]'),
        error: [...document.querySelectorAll('[role=alert]')].map(e => e.textContent.trim()).filter(Boolean)[0],
      }));
      if (state.opened || state.error) break;
      if (state.password && password !== undefined) {
        if (state.passwordError && unlockStarted) break;
        if (!unlockStarted) {
          await this.page.fill('input[type=password]', password);
          await this.click('Unlock');
          unlockStarted = performance.now();
        }
      } else if (state.password) break;
    }
    return { ...state, ms: performance.now() - t0, unlockMs: unlockStarted ? performance.now() - unlockStarted : undefined };
  }
}

// ── The Photos grid ──────────────────────────────────────────────────────────

/** Runs in the page: window.__photos, for looking at the Photos grid and scrolling it. */
export function installPhotoWalk() {
  if (window.__photos) return;
  const GAP = 4; // between the photos
  const rect = e => e.getBoundingClientRect();
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const grid = () => document.querySelector('div.grid[role=list]');
  const pane = () => grid().parentElement;
  const drawn = () => grid().querySelectorAll('[data-photo]').length;
  /** The photos in the pane, in the page's order. */
  const onScreen = () => {
    const box = rect(pane());
    return [...grid().querySelectorAll('[data-photo]')].filter(t => rect(t).bottom > box.top + 1 && rect(t).top < box.bottom - 1);
  };
  const shows = t => {
    const img = t.querySelector('img');
    return img ? (img.complete && img.naturalWidth > 0 ? 'img' : 'spinner')
      : t.querySelector('.animate-spin') ? 'spinner' : t.querySelector('.bg-gray-800') ? 'video' : 'failed';
  };
  const about = t => ({
    key: t.dataset.photo, name: t.querySelector('button').getAttribute('aria-label').replace('Select ', ''), shows: shows(t),
    place: Number(t.getAttribute('aria-posinset')), of: Number(t.getAttribute('aria-setsize')),
    favorite: !!t.querySelector('[role=img][aria-label=Favorite]'), picked: t.querySelector('button').getAttribute('aria-pressed') === 'true',
  });
  /** Waits until every photo on screen has its picture (or is known to have none); how long that took, null when it didn't. */
  const pictures = async (ms = 15_000) => {
    const t0 = performance.now();
    while (onScreen().some(t => shows(t) === 'spinner')) {
      if (performance.now() - t0 > ms) return null;
      await wait(20);
    }
    return Math.round(performance.now() - t0);
  };
  /** The tallest stretch of the grid on screen with no photo in it, past the gap between two rows. */
  const emptiest = () => {
    const box = rect(pane()), g = rect(grid());
    let y = Math.max(box.top, g.top), most = 0;
    for (const r of [...grid().querySelectorAll('[data-photo]')].map(rect).filter(r => r.bottom > box.top && r.top < box.bottom)) { most = Math.max(most, r.top - y); y = Math.max(y, r.bottom); }
    return Math.max(0, Math.round(Math.max(most, Math.min(box.bottom, g.bottom) - y)) - GAP);
  };
  const atEnd = () => pane().scrollTop + pane().clientHeight >= pane().scrollHeight - 2;
  /** The next scroll event (the app has dealt with it by then), or half a second without one. */
  const scrolled = () => new Promise(done => {
    const p = pane();
    const end = () => { p.removeEventListener('scroll', end); clearTimeout(timer); setTimeout(done); };
    const timer = setTimeout(end, 500);
    p.addEventListener('scroll', end);
  });
  const go = async to => { pane().scrollTop = to; await scrolled(); };
  const error = () => document.body.innerText.match(/Couldn't load more photos[^\n]*/)?.[0] ?? null;

  async function walk(down, limit) {
    const out = { photos: [], steps: 0, most: 0, order: [], moved: [], empty: 0, blank: 0, error: null };
    // The first page of the list, or the words that say there's nothing
    for (let n = 0; n < 100 && !document.querySelector('[data-photo]') && !/None of this type here|No photos (in this backup|here)|Nothing from these dates|Couldn't load/.test(document.body.innerText); n++) await wait(100);
    if (!document.querySelector('[data-photo]')) return { ...out, error: error() };
    if (limit === Infinity) await go(down ? 0 : pane().scrollHeight);
    const seen = new Map();
    for (let last = null; ;) {
      out.most = Math.max(out.most, drawn());
      out.empty = Math.max(out.empty, emptiest());
      if (await pictures() === null) out.blank++;
      const now = onScreen();
      for (const t of down ? now : [...now].reverse()) {
        const photo = about(t);
        if (seen.has(photo.place)) continue;
        seen.set(photo.place, photo);
        if (last && photo.place !== last + (down ? 1 : -1)) out.order.push([last, photo.place]);
        last = photo.place;
      }
      // Side by side from the left, row under row
      for (let i = 1; i < now.length; i++) {
        const a = rect(now[i - 1]), b = rect(now[i]);
        if (!(Math.abs(a.top - b.top) < 1 ? b.left > a.left : b.top > a.top && Math.abs(b.left - rect(now[0]).left) < 1)) out.order.push([now[i - 1].dataset.photo, now[i].dataset.photo]);
      }
      if (out.steps >= limit || (!down && pane().scrollTop <= 0)) break;
      if (down && atEnd()) {
        // The end, or a page of the list still to come
        const { place, of } = about(now.at(-1)), tall = pane().scrollHeight;
        for (let n = 0; n < 100 && place !== of && !error() && pane().scrollHeight <= tall + 200; n++) await wait(100);
        if (atEnd()) break;
        continue; // the page came: its first photos fill up the last row, which is looked at again before going on
      }
      out.steps++;
      const step = Math.round(pane().clientHeight * 0.8) * (down ? 1 : -1);
      const held = down ? now.at(-1) : now[0], y = rect(held).top, from = pane().scrollTop;
      await go(from + step);
      // A photo still on screen has moved by the scroll and nothing else
      if (!held.isConnected) out.moved.push('gone');
      else if (Math.abs(rect(held).top - (y - (pane().scrollTop - from))) > 1) out.moved.push(Math.round(rect(held).top - (y - (pane().scrollTop - from))));
    }
    return { ...out, photos: [...seen.values()], error: error() };
  }
  window.__photos = { grid, pane, drawn, onScreen, about, pictures, emptiest, atEnd, go, walk, rect };
}

// ── Files ────────────────────────────────────────────────────────────────────

/** Every file under `dir`, as paths relative to it with forward slashes. */
export function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath ?? entry.path, entry.name);
    out.push(path.relative(dir, full).split(path.sep).join('/'));
  }
  return out.sort();
}

const MAGIC = {
  pdf: b => b.subarray(0, 5).toString() === '%PDF-',
  jpg: b => b[0] === 0xff && b[1] === 0xd8,
  jpeg: b => b[0] === 0xff && b[1] === 0xd8,
  png: b => b.subarray(1, 4).toString() === 'PNG',
  heic: b => b.subarray(4, 8).toString() === 'ftyp',
  mov: b => b.subarray(4, 8).toString() === 'ftyp' || b.subarray(4, 8).toString() === 'moov' || b.subarray(4, 8).toString() === 'wide',
  mp4: b => b.subarray(4, 8).toString() === 'ftyp',
  m4a: b => b.subarray(4, 8).toString() === 'ftyp',
  // Voice Memos' layered recordings: QuickTime ("ftyp qt  ")
  qta: b => b.subarray(4, 8).toString() === 'ftyp',
  ics: b => b.subarray(0, 64).toString('utf-8').replace(/^\uFEFF/, '').startsWith('BEGIN:VCALENDAR'),
  amr: b => b.subarray(0, 5).toString() === '#!AMR',
  html: b => /<html|<!doctype html/i.test(b.subarray(0, 2048).toString('utf-8')),
  vcf: b => b.subarray(0, 64).toString('utf-8').replace(/^﻿/, '').startsWith('BEGIN:VCARD'),
};

/** Whether `file` starts the way its extension says it should. Unknown extensions pass if non-empty. */
export function looksValid(file) {
  const b = fs.readFileSync(file);
  if (b.length === 0) return false;
  const ext = path.extname(file).slice(1).toLowerCase();
  return MAGIC[ext] ? MAGIC[ext](b) : true;
}

/** Rows in a CSV file (excluding the header), counting quoted newlines correctly. */
/** The answer key's messages (or `list`, some of them) that are messages: it lists the reactions among them, which no screen counts. */
export const noReactions = list => list.filter(m => !m.is_reaction);

/** The day of an answer key's date on this computer's clock, 'YYYY-MM-DD', as a date field takes it. */
export function localDay(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function csvRows(file) {
  const s = fs.readFileSync(file, 'utf-8').replace(/^﻿/, '');
  let rows = 0, inQuotes = false, sawContent = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === '\n' && !inQuotes) { if (sawContent) rows++; sawContent = false; continue; }
    if (ch !== '\r') sawContent = true;
  }
  if (sawContent) rows++;
  return Math.max(0, rows - 1);
}

/**
 * Embedded photos in a PDF: images with a side over 200 px. Chromium also embeds color emoji
 * as small bitmaps on Linux and macOS but draws them as vectors on Windows, so the raw image
 * count differs by OS while the photo count doesn't.
 */
export function pdfStats(file) {
  const d = fs.readFileSync(file);
  const s = d.toString('latin1');
  let photos = 0;
  for (const [, dict] of s.matchAll(/\d+\s+0\s+obj\s*<<([\s\S]*?)>>\s*stream/g)) {
    if (!/\/Subtype\s*\/Image/.test(dict)) continue;
    const side = Math.max(Number(dict.match(/\/Width\s+(\d+)/)?.[1] ?? 0), Number(dict.match(/\/Height\s+(\d+)/)?.[1] ?? 0));
    if (side > 200) photos++;
  }
  return {
    kb: Math.round(d.length / 1024),
    header: d.subarray(0, 5).toString() === '%PDF-',
    pages: (s.match(/\/Type\s*\/Page[^s]/g) || []).length,
    photos,
  };
}
