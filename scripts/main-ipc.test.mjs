// Tests for electron/main.ts: the IPC handlers it registers inside app.whenReady,
// the JSON state file behind them, and a guard that every IPC channel is wired
// through electron/preload.ts. Electron is stubbed (test-helpers/electron-env.mjs);
// so are ./sidecar, ./pdfExport and ./feedback* unless a test loads the real ones.
// Run with: node --test scripts/main-ipc.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {
  root,
  electronDir,
  createElectron,
  loadElectronModule,
  captureLongTimers,
  withInstantTimers,
  freshDir,
  quietConsole,
  waitFor,
  flush,
} from './test-helpers/electron-env.mjs';

// The channels the renderer relies on today. New ones are fine; the guard tests below
// make sure they're wired through preload.
const EXPECTED_CHANNELS = [
  'add-session', 'app:get-version', 'app:relaunch', 'clipboard:writeText', 'dialog:saveFile',
  'dialog:saveFolder', 'dialog:selectFolder', 'export:pdf', 'export:pdf-html', 'feedback:export-check-opt-out',
  'feedback:fixed-reports', 'feedback:get-diagnostics', 'feedback:mark-announced', 'feedback:saved-email',
  'everything:folder', 'everything:page',
  'feedback:send', 'fs:writeFile', 'fs:writeNewFile', 'get-app-state', 'get-recent-sessions', 'increment-export-count',
  'remove-session', 'set-first-launch-completed', 'shell:openExternal', 'shell:openPath',
  'shell:showItemInFolder', 'sidecar:call', 'support:business-answer', 'support:offer-share', 'support:paid', 'support:share-opt-out', 'support:snooze', 'support:status', 'text-size:get', 'text-size:set', 'updates:check',
  'updates:download', 'updates:get-state', 'updates:install', 'updates:set-auto-check',
  // Media in the window (electron/localMedia.ts)
  'media:thumbnail',
  // An older backup to the Trash, and any backup on the home screen's list (electron/olderBackups.ts)
  'backup:trashOlder', 'backup:trash',
  // Nicknames for iPhones (electron/nicknames.ts)
  'nicknames:get', 'nicknames:set',
  // Whether a chosen backup folder is in OneDrive or the like (electron/syncedFolder.ts)
  'folder:syncedService',
  // Ask AI (electron/askAi.ts): registered in every build, answering "off" in most
  'ask-ai:state', 'ask-ai:status', 'ask-ai:install', 'ask-ai:connect-claude', 'ask-ai:connect-chatgpt',
  'ask-ai:set-hidden', 'ask-ai:note-seen', 'ask-ai:open-full-disk-access',
  // Where a backup goes, and the room there (electron/backupPlace.ts)
  'backup:place',
  // Conversations whose reading ran out of time before (electron/slowReads.ts)
  'slow-reads:get',
];

// Development-only switches in main.ts that a developer's shell might have set.
// So are Ask AI's switch and the folders it uses.
for (const name of ['OPENEXTRACT_E2E', 'OPENEXTRACT_PYTHON', 'OPENEXTRACT_FEEDBACK_SITE', 'OPENEXTRACT_AI_INDEX_URL', 'OPENEXTRACT_AI_BUNDLED_MCPB', 'OPENEXTRACT_AI_HOME', 'CODEX_HOME']) {
  delete process.env[name];
}

const quiet = quietConsole([
  'Python sidecar started', 'Failed to start Python sidecar', '[shell:openExternal]', 'Sidecar call failed',
  'PDF export failed', 'Failed to write app state', '[local-media]', '[pdf-export]',
  'Checking an older backup failed', 'Moving a backup to the Trash failed',
]);
process.on('exit', () => quiet.restore());

// ── Fakes for main.ts's own modules ─────────────────────────────────────────

function fakeModules() {
  const f = { sidecars: [], updaterInits: [], pdfCalls: [], pageCalls: [], staleCleanups: 0, recorders: [], reports: [] };
  f.pdfAnswer = async () => ({ files: ['Mom.pdf'], message_count: 3 });
  f.pageAnswer = async (_html, dir, base) => ({ file: `${dir}/${base}.pdf` });

  class PythonSidecar {
    constructor(pythonPath, pythonArgs, logPath) {
      Object.assign(this, { pythonPath, pythonArgs, logPath, calls: [], starts: 0, stops: 0, running: false, notificationHandler: null });
      this.answer = async method => ({ answered: method });
      f.sidecars.push(this);
    }
    async start() {
      this.starts++;
      this.running = true;
    }
    async call(method, params, timeoutMs) {
      this.calls.push({ method, params, timeoutMs });
      // Like the real one: once stopped, calls fail.
      if (!this.running) throw new Error('Python sidecar is not running');
      return this.answer(method, params, timeoutMs);
    }
    stop() {
      if (this.running) this.stops++;
      this.running = false;
    }
  }

  class FeedbackRecorder {
    constructor(logPath, version) {
      Object.assign(this, { logPath, version, recorded: [], sessionsBegun: [] });
      f.recorders.push(this);
    }
    beginSession() {
      // How many times the engine had been started by then.
      this.sessionsBegun.push(f.sidecars.reduce((n, s) => n + s.starts, 0));
    }
    recordCall(method, params, outcome, ms) {
      this.recorded.push({ method, params, outcome });
      this.times = [...(this.times ?? []), ms];
    }
    recordAppError(where, message) {
      this.appErrors = [...(this.appErrors ?? []), [where, message]];
    }
    lastTimeCrashed() {
      return f.lastTimeCrashed ?? null;
    }
    environment(appDataDir, synced) {
      return { appDataDir, synced: typeof synced };
    }
    diagnostics(reportedError, environment) {
      return { reportedError, appVersion: this.version, ...(environment ? { environment } : {}) };
    }
  }

  class FeedbackReports {
    constructor(store, fetch, version, site) {
      Object.assign(this, { store, fetch, version, site, sent: [], announced: [], due: false });
      f.reports.push(this);
    }
    async send(input) {
      this.sent.push(input);
      return { ok: true, reference: 'OE-7' };
    }
    fixedToAnnounce() {
      return [{ reference: 'OE-7' }];
    }
    markAnnounced(reference) {
      this.announced.push(reference);
    }
    async checkIfDue() {
      return this.due;
    }
  }

  f.stubs = {
    './sidecar': { PythonSidecar },
    './updater': { initUpdater: options => f.updaterInits.push(options) },
    './pdfExport': {
      exportMessagesPdf: async (sidecar, method, params, onStep) => {
        f.pdfCalls.push({ sidecar, method, params, onStep });
        return f.pdfAnswer(method, params);
      },
      exportHtmlToPdf: async (html, outputDir, baseName) => {
        f.pageCalls.push({ html, outputDir, baseName });
        return f.pageAnswer(html, outputDir, baseName);
      },
      removeStaleStagingDirs: () => f.staleCleanups++,
    },
    // appErrorLine as in feedback.ts: one line per error.
    './feedback': { FeedbackRecorder, appErrorLine: (where, message) => `[APP ERROR] ${where}: ${String(message).replace(/\s+/g, ' ').trim()}` },
    './feedbackReports': { FeedbackReports, fixesUpTo: version => version },
  };
  return f;
}

function fakeAutoUpdater() {
  const au = new EventEmitter();
  au.isUpdaterActive = () => true;
  au.checkForUpdates = async () => {
    throw new Error('no network in tests');
  };
  return au;
}

/**
 * Load a fresh main.ts and wait for app.whenReady's handler to finish. `state` is
 * written to the state file first (an object as JSON, a string as is). With
 * `real`, the real updater, pdfExport and feedback modules are used (only the
 * engine is faked). `files` are written beside main.js, as a build writes build-info.json.
 */
async function loadMain({ userData = freshDir('main-userdata'), state, isPackaged = true, real = false, paths = {}, nativeImage, files = {} } = {}) {
  const stateFile = path.join(userData, 'openextract-state.json');
  if (state !== undefined) fs.writeFileSync(stateFile, typeof state === 'string' ? state : JSON.stringify(state));
  const env = createElectron({ paths: { userData, temp: freshDir('main-temp'), ...paths }, isPackaged });
  // electron.nativeImage, for media:thumbnail (the shared stub has none)
  if (nativeImage) env.electron.nativeImage = nativeImage;
  const fakes = fakeModules();
  const stubs = { electron: env.electron, 'electron-updater': { autoUpdater: fakeAutoUpdater() } };
  Object.assign(stubs, real ? { './sidecar': fakes.stubs['./sidecar'] } : fakes.stubs);

  const { timers } = await captureLongTimers(async () => {
    loadElectronModule('main', stubs, files);
    // clipboard:writeText is the last handler main.ts registers.
    await waitFor(() => env.handlers.has('clipboard:writeText'), { what: 'main.ts to finish starting' });
  });
  return {
    env,
    invoke: env.invoke,
    fakes,
    sidecar: fakes.sidecars[0],
    recorder: fakes.recorders[0],
    window: env.windows[0],
    timers,
    userData,
    stateFile,
    readState: () => JSON.parse(fs.readFileSync(stateFile, 'utf-8')),
  };
}

/** Run fn with process.platform reporting `platform`. */
async function asPlatform(platform, fn) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

const sorted = list => [...list].sort();
const minus = (a, b) => sorted([...a].filter(x => !b.has(x)));

// ── Channel wiring ──────────────────────────────────────────────────────────

function channelsIn(files, pattern) {
  const found = new Set();
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf-8');
    for (const m of src.matchAll(pattern)) found.add(m[2]);
  }
  return found;
}

const mainSideFiles = fs
  .readdirSync(electronDir)
  .filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts') && f !== 'preload.ts')
  .map(f => path.join(electronDir, f));
const preloadFile = path.join(electronDir, 'preload.ts');
const handled = channelsIn(mainSideFiles, /ipcMain\.handle\(\s*(['"`])([^'"`]+)\1/g);
const sentToRenderer = channelsIn(mainSideFiles, /\.send\(\s*(['"`])([^'"`]+)\1/g);
const invoked = channelsIn([preloadFile], /ipcRenderer\.invoke\(\s*(['"`])([^'"`]+)\1/g);
const sentFromWindow = channelsIn([preloadFile], /ipcRenderer\.send\(\s*(['"`])([^'"`]+)\1/g);
const listenedInMain = channelsIn(mainSideFiles, /ipcMain\.on\(\s*(['"`])([^'"`]+)\1/g);
const listened = channelsIn([preloadFile], /ipcRenderer\.on\(\s*(['"`])([^'"`]+)\1/g);

describe('IPC channel wiring', () => {
  test('main registers every channel the renderer relies on, each once', async () => {
    const m = await loadMain({ real: true }); // the stub ipcMain throws on a second handler, like Electron
    assert.deepEqual(minus(EXPECTED_CHANNELS, new Set(m.env.handlers.keys())), []);
  });

  test('the channel list read from the source matches what main registers at runtime', async () => {
    const m = await loadMain({ real: true });
    // If this fails, a handler is registered with a channel name the guard below can't read.
    assert.deepEqual(sorted(m.env.handlers.keys()), sorted(handled));
  });

  test('every ipcMain.handle channel is exposed by preload.ts', () => {
    assert.ok(handled.size >= EXPECTED_CHANNELS.length);
    assert.deepEqual(minus(handled, invoked), [], 'handled in main but preload.ts never invokes it');
  });

  test('every message preload.ts sends one way has a listener in main, and the reverse', () => {
    assert.ok(sentFromWindow.size > 0);
    assert.deepEqual(minus(sentFromWindow, listenedInMain), [], 'preload.ts sends it but main never listens');
    assert.deepEqual(minus(listenedInMain, sentFromWindow), [], 'main listens but preload.ts never sends it');
  });

  test('every channel preload.ts invokes has a handler in main', () => {
    assert.deepEqual(minus(invoked, handled), [], 'preload.ts invokes it but nothing handles it');
  });

  test('every message main sends to the window is listened for in preload.ts, and the reverse', () => {
    assert.ok(sentToRenderer.size > 0);
    assert.deepEqual(minus(sentToRenderer, listened), [], 'main sends it but preload.ts never listens');
    assert.deepEqual(minus(listened, sentToRenderer), [], 'preload.ts listens but main never sends it');
  });
});

// ── Startup ─────────────────────────────────────────────────────────────────

describe('startup', () => {
  test('starts the engine with its log in userData and forwards its notifications to the window', async () => {
    const m = await loadMain();
    assert.equal(m.fakes.sidecars.length, 1);
    assert.equal(m.sidecar.starts, 1);
    assert.equal(m.sidecar.logPath, path.join(m.userData, 'python_log.txt'));
    assert.equal(m.recorder.logPath, m.sidecar.logPath);
    // The log starts over once each time the app opens, before the engine can write to it:
    // that is how a report tells this time's errors from older ones (#298).
    assert.deepEqual(m.recorder.sessionsBegun, [0]);
    const exe = process.platform === 'win32' ? 'openextract-engine.exe' : 'openextract-engine';
    assert.equal(path.basename(m.sidecar.pythonPath), exe);
    assert.equal(path.basename(path.dirname(m.sidecar.pythonPath)), 'python');
    assert.deepEqual(m.sidecar.pythonArgs, []);

    const progress = { jsonrpc: '2.0', method: 'backup.progress', params: { percent: 5 } };
    m.sidecar.notificationHandler(progress);
    // Saves report how far they've got the same way, whatever the kind (OE-14).
    const saving = { jsonrpc: '2.0', method: 'export.progress', params: { kind: 'photos', done: 1234, total: 5678, failed: 0 } };
    m.sidecar.notificationHandler(saving);
    assert.deepEqual(m.window.webContents.sent, [['sidecar:notification', progress], ['sidecar:notification', saving]]);
    m.window.destroyed = true;
    assert.doesNotThrow(() => m.sidecar.notificationHandler(progress));
  });

  test('the window is isolated from Node and makes no spell-check downloads', async () => {
    const m = await loadMain();
    const prefs = m.window.options.webPreferences;
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.spellcheck, false);
    assert.equal(path.basename(prefs.preload), 'preload.js');
    assert.deepEqual(m.env.sessions.get('<default>').spellChecker, [['enabled', false], ['languages', []]]);
    // A packaged build loads the built renderer from disk, with no dev tools.
    assert.equal(m.window.loaded[0][0], 'file');
    assert.ok(m.window.loaded[0][1].endsWith(path.join('dist', 'index.html')));
    assert.deepEqual(m.env.callsTo('openDevTools'), []);
  });

  test('cleans up old PDF staging folders and starts the updater with the store and window', async () => {
    const m = await loadMain();
    assert.equal(m.fakes.staleCleanups, 1);
    assert.equal(m.fakes.updaterInits.length, 1);
    const opts = m.fakes.updaterInits[0];
    assert.equal(opts.getWindow(), m.window);
    opts.store.set('updatesAutoCheck', true);
    assert.equal(m.readState().updatesAutoCheck, true);
    assert.equal(opts.askUnpackaged, false, 'only for the end-to-end tests');
  });

  test('the updater\'s beforeInstall stops the engine, so the installer can replace it', async () => {
    const m = await loadMain();
    await withInstantTimers(() => m.fakes.updaterInits[0].beforeInstall());
    assert.equal(m.sidecar.stops, 1);
    assert.equal(m.sidecar.running, false);
  });

  test('closing the last window stops the engine; Windows and Linux quit, macOS stays open', async () => {
    for (const [platform, quits] of [['win32', true], ['linux', true], ['darwin', false]]) {
      const m = await loadMain();
      await asPlatform(platform, () => m.env.app.emit('window-all-closed'));
      assert.equal(m.sidecar.stops, 1, platform);
      assert.equal(m.env.callsTo('app.quit').length, quits ? 1 : 0, platform);
    }
  });

  test('on macOS, reopening the window after closing it still has a working engine', async () => {
    const m = await loadMain();
    await asPlatform('darwin', async () => {
      m.env.app.emit('window-all-closed');
      m.window.destroyed = true; // the user closed it
      m.env.app.emit('activate');
      await waitFor(() => m.env.windows.length === 2, { what: 'a new window' });
    });
    const result = await m.invoke('sidecar:call', 'list_backups', {});
    assert.deepEqual(result, { success: true, data: { answered: 'list_backups' } });
  });
});

// ── shell:openExternal ──────────────────────────────────────────────────────

describe('shell:openExternal', () => {
  const allowed = [
    ['https://www.openextract.app/help', 'https://www.openextract.app/help'],
    ['http://example.com/a?b=c#d', 'http://example.com/a?b=c#d'],
    ['HTTPS://GitHub.com/charleswest775', 'https://github.com/charleswest775'],
    ['mailto:help@openextract.app?subject=Hi', 'mailto:help@openextract.app?subject=Hi'],
    ['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles', 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'],
    ['ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K', 'ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K'],
  ];
  const rejected = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(document.cookie)',
    'file:///etc/passwd',
    'file:///C:/Windows/System32/calc.exe',
    'smb://attacker.example/share',
    'ms-msdt:/id PCWDiagnostic /skip force',
    'ms-settings:privacy',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com/file',
    'tel:+15035550123',
    'openextract://anything',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
    'ms-windows-store://pdp/?ProductId=SOMETHINGELSE',
    'not a url',
    '//example.com/no-scheme',
    '',
    '   ',
    null,
    undefined,
    42,
    {},
  ];

  test('opens web and mail links, and the two app links the app shows', async () => {
    const m = await loadMain();
    for (const [url] of allowed) assert.equal(await m.invoke('shell:openExternal', url), undefined);
    assert.deepEqual(m.env.callsTo('shell.openExternal').map(([u]) => u), allowed.map(([, opened]) => opened));
  });

  test('refuses everything else without throwing', async () => {
    const m = await loadMain();
    for (const url of rejected) {
      await assert.doesNotReject(m.invoke('shell:openExternal', url), String(url));
    }
    assert.deepEqual(m.env.callsTo('shell.openExternal'), []);
  });

  test('a link that fails to open is logged by its site only, never with the words in it', async () => {
    const m = await loadMain();
    const lines = [];
    const warn = console.warn;
    console.warn = (...args) => lines.push(args.join(' '));
    try {
      m.env.electron.shell.openExternal = async url => { throw new Error(`Failed to open ${url}`); };
      await assert.doesNotReject(m.invoke('shell:openExternal', 'https://x.com/intent/tweet?text=My%20private%20note'));
      await flush();
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(lines, ['[shell:openExternal] could not open a link to x.com']);
  });

  test('the app links the renderer uses are the ones main allows', async () => {
    const m = await loadMain();
    const links = new Set();
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          for (const match of fs.readFileSync(p, 'utf-8').matchAll(/['"`]((?:x-apple\.systempreferences|ms-windows-store|ms-settings):[^'"`]*)['"`]/g)) {
            links.add(match[1]);
          }
        }
      }
    };
    walk(path.join(root, 'src'));
    assert.ok(links.size > 0, 'found no app links in src/');
    for (const link of links) await m.invoke('shell:openExternal', link);
    assert.deepEqual(sorted(m.env.callsTo('shell.openExternal').map(([u]) => u)), sorted(links));
  });
});

// ── Media in the window: posters and the local-media:// protocol ────────────
// Both read only from the engine's copy folders in the temp folder (python/app_copies.py);
// electron/localMedia.ts is tested on its own in local-media.test.mjs.

describe('media in the window', () => {
  /** A temp folder holding one engine copy folder with a video in it, and a video outside it. */
  function mediaTemp() {
    const temp = freshDir('media-temp');
    const folder = path.join(temp, 'openextract-messages-4242-ab12cd', 'udid-1', '7');
    fs.mkdirSync(folder, { recursive: true });
    const video = path.join(folder, 'IMG_0007.mov');
    fs.writeFileSync(video, Buffer.from('0123456789abcdefghij'));
    const outside = path.join(freshDir('media-elsewhere'), 'IMG_0007.mov');
    fs.writeFileSync(outside, 'secret');
    return { temp, video, outside };
  }

  function fakeNativeImage() {
    const asked = [];
    return {
      asked,
      async createThumbnailFromPath(file, size) {
        asked.push([file, size]);
        return { isEmpty: () => false, toJPEG: q => Buffer.from(`jpeg ${q}`) };
      },
    };
  }

  test('media:thumbnail makes a poster of a copy the engine made, on macOS and Windows', async () => {
    const { temp, video, outside } = mediaTemp();
    const nativeImage = fakeNativeImage();
    const m = await loadMain({ paths: { temp }, nativeImage });
    for (const platform of ['darwin', 'win32']) {
      const url = await asPlatform(platform, () => m.invoke('media:thumbnail', video, 480));
      assert.equal(url, `data:image/jpeg;base64,${Buffer.from('jpeg 80').toString('base64')}`, platform);
    }
    // The real path as the system gives it (Windows' long names, not RUNNER~1-style short ones)
    assert.deepEqual(nativeImage.asked, [[fs.realpathSync.native(video), { width: 480, height: 480 }], [fs.realpathSync.native(video), { width: 480, height: 480 }]]);

    // Linux has no previewer; nothing outside the copy folders, nor anything that isn't a path
    await asPlatform('linux', async () => assert.equal(await m.invoke('media:thumbnail', video, 480), null));
    await asPlatform('darwin', async () => {
      for (const bad of [outside, path.dirname(video), '', null, 42, {}, 'IMG_0007.mov']) {
        assert.equal(await m.invoke('media:thumbnail', bad, 480), null, String(bad));
      }
    });
    assert.equal(nativeImage.asked.length, 2, 'the previewer was never asked about anything else');
  });

  test('media:thumbnail is null, not an error, without a previewer or when it fails', async () => {
    const { temp, video } = mediaTemp();
    await asPlatform('darwin', async () => {
      const none = await loadMain({ paths: { temp } }); // electron without nativeImage
      assert.equal(await none.invoke('media:thumbnail', video, 480), null);
      const failing = await loadMain({ paths: { temp }, nativeImage: { createThumbnailFromPath: async () => { throw new Error('unable to retrieve thumbnail preview image for the given path'); } } });
      assert.equal(await failing.invoke('media:thumbnail', video, 480), null);
    });
  });

  test('local-media:// serves a copy the engine made, a range at a time, and nothing else', async () => {
    const { temp, video, outside } = mediaTemp();
    const m = await loadMain({ paths: { temp } });
    const [[scheme, handler]] = m.env.callsTo('protocol.handle');
    assert.equal(scheme, 'local-media');
    const url = file => `local-media://media/${file.split(path.sep).filter(Boolean).map(encodeURIComponent).join('/')}`;
    const get = (file, range) => handler({ url: url(file), method: 'GET', headers: new Headers(range ? { Range: range } : {}) });

    const part = await get(video, 'bytes=2-5');
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/20');
    assert.equal(part.headers.get('content-type'), 'video/quicktime');
    assert.equal(await part.text(), '2345');
    const all = await get(video);
    assert.equal(all.status, 200);
    assert.equal(await all.text(), '0123456789abcdefghij');

    for (const file of [outside, path.dirname(video)]) {
      const refused = await get(file, 'bytes=0-');
      assert.equal(refused.status, 404, file);
    }
    assert.ok(quiet.lines.some(l => l.includes('[local-media] refused')), 'refusals are logged');
    assert.deepEqual(m.env.callsTo('net.fetch'), [], 'files are read directly, never through net.fetch');
  });
});

// ── Other shell, app, clipboard, dialog and file handlers ───────────────────

describe('small handlers', () => {
  test('shell:openPath, shell:showItemInFolder, clipboard:writeText, app:get-version, app:relaunch', async () => {
    const m = await loadMain();
    const file = path.join(m.userData, 'video.mov');
    assert.equal(await m.invoke('shell:openPath', file), '');
    assert.deepEqual(m.env.callsTo('shell.openPath'), [[file]]);

    // Programs and scripts are never opened, whatever they're called
    for (const name of ['Invoice.exe', 'Invoice.pdf.EXE', 'run.command', 'x.lnk', 'a.js', 'Tool.app', 'evil.exe. ', 'b.hta']) {
      assert.match(await m.invoke('shell:openPath', path.join(m.userData, name)), /doesn't open programs/);
    }
    for (const bad of ['', null, undefined, 42, {}]) assert.match(await m.invoke('shell:openPath', bad), /doesn't open programs/);
    // Nor a file whose name has no file type: that is how a file lies in a backup's folder,
    // and macOS runs one that is marked executable (#297: a video opened Terminal)
    for (const name of ['46ad145c3bed7be57c9541aee31e9fc641c8ccfd', path.join('46', '46ad145c3bed7be57c9541aee31e9fc641c8ccfd'),
      path.join('a.folder', 'README'), 'video.', 'video. ', '.hidden']) {
      assert.match(await m.invoke('shell:openPath', path.join(m.userData, name)), /no file type/);
    }
    assert.deepEqual(m.env.callsTo('shell.openPath'), [[file]]);

    await m.invoke('shell:showItemInFolder', file);
    for (const bad of ['', null, undefined, 42, {}]) await m.invoke('shell:showItemInFolder', bad);
    assert.deepEqual(m.env.callsTo('shell.showItemInFolder'), [[file]]);

    await m.invoke('clipboard:writeText', 'https://www.openextract.app');
    await m.invoke('clipboard:writeText', undefined);
    await m.invoke('clipboard:writeText', null);
    await m.invoke('clipboard:writeText', 12);
    assert.deepEqual(m.env.callsTo('clipboard.writeText').map(([t]) => t), ['https://www.openextract.app', '', '', '12']);

    assert.equal(await m.invoke('app:get-version'), '1.2.3');
    await m.invoke('app:relaunch');
    assert.deepEqual(m.env.callsTo('app.relaunch'), [[]]);
    assert.deepEqual(m.env.callsTo('app.exit'), [[0]]);
  });

  test('folder and file dialogs return the choice, or null when cancelled', async () => {
    const m = await loadMain();
    const chosen = path.join(m.userData, 'Backups');
    assert.equal(await m.invoke('dialog:selectFolder'), null);
    assert.equal(await m.invoke('dialog:saveFolder'), null);
    assert.equal(await m.invoke('dialog:saveFile', { title: 'Save contacts' }), null);

    m.env.dialogResults.open = { canceled: false, filePaths: [chosen] };
    m.env.dialogResults.save = { canceled: false, filePath: path.join(chosen, 'contacts.vcf') };
    assert.equal(await m.invoke('dialog:selectFolder'), chosen);
    assert.equal(await m.invoke('dialog:saveFolder'), chosen);
    const filters = [{ name: 'vCard', extensions: ['vcf'] }];
    assert.equal(await m.invoke('dialog:saveFile', { title: 'Save contacts', defaultPath: 'contacts.vcf', filters }), path.join(chosen, 'contacts.vcf'));
    assert.equal(await m.invoke('dialog:saveFile', {}), path.join(chosen, 'contacts.vcf'));

    const opens = m.env.callsTo('dialog.showOpenDialog');
    for (const [win] of opens) assert.equal(win, m.window, 'dialog not attached to the window');
    assert.deepEqual(opens[0][1].properties, ['openDirectory']);
    assert.deepEqual(opens[1][1].properties, ['openDirectory', 'createDirectory']);
    const saves = m.env.callsTo('dialog.showSaveDialog');
    // Without showOverwriteConfirmation, Linux replaces a file of that name without asking
    assert.deepEqual(saves[1][1], { title: 'Save contacts', defaultPath: 'contacts.vcf', filters, properties: ['showOverwriteConfirmation'] });
    assert.equal(saves[2][1].title, 'Save File');
  });

  test('fs:writeFile writes UTF-8 exactly, with no BOM and line endings untouched', async () => {
    const m = await loadMain();
    const file = path.join(freshDir('main-write'), 'Zoë 🙂 timeline.html');
    const content = '<p>Zoë 🙂 — café</p>\r\nline two\nline three';
    await m.invoke('fs:writeFile', file, content);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(content, 'utf-8'));
    await m.invoke('fs:writeFile', file, 'shorter');
    assert.equal(fs.readFileSync(file, 'utf-8'), 'shorter');
  });

  test('fs:writeNewFile never replaces a file, and says which one it wrote', async () => {
    const m = await loadMain();
    const dir = freshDir('main-write-new');
    const content = '<p>Zoë 🙂 — café</p>\r\nline two';
    const first = await m.invoke('fs:writeNewFile', dir, 'timeline-export', 'html', content);
    assert.equal(first, path.join(dir, 'timeline-export.html'));
    const second = await m.invoke('fs:writeNewFile', dir, 'timeline-export', 'html', 'another selection');
    assert.equal(second, path.join(dir, 'timeline-export (2).html'));
    assert.deepEqual(fs.readFileSync(first), Buffer.from(content, 'utf-8'));
    assert.equal(fs.readFileSync(second, 'utf-8'), 'another selection');
    // A folder with that name is in the way too
    fs.mkdirSync(path.join(dir, 'timeline-export (3).html'));
    assert.equal(await m.invoke('fs:writeNewFile', dir, 'timeline-export', 'html', 'third'), path.join(dir, 'timeline-export (4).html'));
  });

  test("Save everything's folder is always a new one, and only the page in it is ever replaced", async () => {
    const m = await loadMain();
    const dir = freshDir('main-everything');
    // As the window names it; Windows takes no colon, slash or question mark
    const first = await m.invoke('everything:folder', dir, 'Maren: "work"? a/b, saved Dec 31, 2026');
    assert.equal(first, path.join(dir, 'Maren work a b, saved Dec 31, 2026'));
    assert.equal(await m.invoke('everything:folder', dir, 'Maren: "work"? a/b, saved Dec 31, 2026'), `${first} (2)`);
    fs.writeFileSync(path.join(dir, 'taken'), 'a file');
    assert.equal(await m.invoke('everything:folder', dir, 'taken'), path.join(dir, 'taken (2)'));
    await m.invoke('everything:page', first, 'saving');
    const page = await m.invoke('everything:page', first, 'finished');
    assert.equal(page, path.join(first, 'Start here.html'));
    assert.equal(fs.readFileSync(page, 'utf-8'), 'finished');
    assert.deepEqual(fs.readdirSync(first), ['Start here.html']);
    // Not in a folder it didn't make, nor once the one it made has gone (a drive unplugged)
    await assert.rejects(m.invoke('everything:page', dir, 'x'), /wasn't made by this save/);
    fs.rmSync(first, { recursive: true });
    await assert.rejects(m.invoke('everything:page', first, 'x'), /Check that the drive is still connected/);
    assert.equal(fs.existsSync(first), false);
    await assert.rejects(m.invoke('everything:folder', '', 'x'), /Choose a folder/);
    await assert.rejects(m.invoke('everything:folder', path.join(dir, 'gone'), 'x'), /Check that the drive is still connected/);
  });

  test('fs:writeNewFile writes only a plainly named file, directly in a folder that exists', async () => {
    const m = await loadMain();
    const dir = freshDir('main-write-name');
    assert.equal(path.dirname(await m.invoke('fs:writeNewFile', dir, '../../escape', 'csv', 'x')), dir);
    await assert.rejects(m.invoke('fs:writeNewFile', dir, 'timeline', 'csv/../../x', 'x'));
    await assert.rejects(m.invoke('fs:writeNewFile', '', 'timeline', 'csv', 'x'));
    await assert.rejects(m.invoke('fs:writeNewFile', path.join(dir, 'gone'), 'timeline', 'csv', 'x'));
  });
});

// ── Never saving inside the program folder ──────────────────────────────────
// Every update deletes the install folder and whatever is in it (electron/installFolder.ts).

describe('saving inside the program folder', () => {
  /**
   * A fake install shaped like this platform's: OpenExtract.exe in Programs\openextract
   * on Windows, OpenExtract.app/Contents/MacOS/OpenExtract on macOS. Returns the
   * folder an update replaces, the exe, and a Documents folder outside it.
   */
  function fakeInstall() {
    const base = freshDir('install');
    let installDir, exe;
    if (process.platform === 'darwin') {
      installDir = path.join(base, 'Applications', 'OpenExtract.app');
      exe = path.join(installDir, 'Contents', 'MacOS', 'OpenExtract');
    } else {
      installDir = path.join(base, 'Programs', 'openextract');
      exe = path.join(installDir, process.platform === 'win32' ? 'OpenExtract.exe' : 'openextract');
    }
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    fs.mkdirSync(path.join(installDir, 'resources', 'Backups'), { recursive: true });
    const documents = path.join(base, 'Documents');
    fs.mkdirSync(documents);
    return { installDir, exe, documents, base };
  }

  async function loadInstalled(options = {}) {
    const install = fakeInstall();
    const m = await loadMain({ ...options, paths: { exe: install.exe, documents: install.documents } });
    return { m, ...install };
  }

  const picked = folder => ({ canceled: false, filePaths: [folder] });
  const cancelled = { canceled: true, filePaths: [] };

  test('a folder inside it is refused with a plain explanation, then the picker opens again in Documents', async () => {
    const { m, installDir, documents } = await loadInstalled();
    const elsewhere = path.join(documents, 'iPhone backup');
    m.env.dialogResults.open = [picked(path.join(installDir, 'Backups')), picked(elsewhere), cancelled];
    assert.equal(await m.invoke('dialog:saveFolder'), elsewhere);

    const opens = m.env.callsTo('dialog.showOpenDialog');
    assert.equal(opens.length, 2);
    assert.equal(opens[0][1].defaultPath, undefined);
    assert.equal(opens[1][1].defaultPath, documents);
    assert.deepEqual(opens[1][1].properties, ['openDirectory', 'createDirectory']);

    const boxes = m.env.callsTo('dialog.showMessageBox');
    assert.equal(boxes.length, 1);
    const [win, box] = boxes[0];
    assert.equal(win, m.window, 'message not attached to the window');
    assert.equal(box.type, 'warning');
    assert.match(box.message, /replaced every time OpenExtract updates\.$/);
    assert.equal(box.detail, 'Anything saved there would be deleted. Choose another folder.');
    assert.deepEqual(box.buttons, ['Choose another folder', 'Cancel']);
    assert.equal(box.defaultId, 0);
    assert.equal(box.cancelId, 1);
  });

  test('the folder itself, deeper folders, another case and a trailing separator are all refused', async () => {
    const { m, installDir } = await loadInstalled();
    const variants = [installDir, installDir + path.sep, path.join(installDir, 'resources', 'Backups'), path.join(installDir, 'New folder', 'x')];
    if (process.platform === 'win32' || process.platform === 'darwin') {
      variants.push(path.join(path.dirname(installDir), path.basename(installDir).toUpperCase(), 'Backups'));
      variants.push(installDir.toLowerCase() + path.sep);
    }
    for (const [i, variant] of variants.entries()) {
      m.env.dialogResults.open = [picked(variant), cancelled];
      assert.equal(await m.invoke('dialog:saveFolder'), null, `accepted ${variant}`);
      assert.equal(m.env.callsTo('dialog.showMessageBox').length, i + 1, `no explanation for ${variant}`);
    }
  });

  test('a link that leads into it is refused (paths are resolved before comparing)', async () => {
    const { m, installDir, base } = await loadInstalled();
    const link = path.join(base, 'Shortcut to backups');
    fs.symlinkSync(path.join(installDir, 'resources'), link, process.platform === 'win32' ? 'junction' : 'dir');
    m.env.dialogResults.open = [picked(path.join(link, 'Backups')), cancelled];
    assert.equal(await m.invoke('dialog:saveFolder'), null);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 1);
  });

  test('folders next to it are fine, including one whose name starts the same way', async () => {
    const { m, installDir, documents } = await loadInstalled();
    const sibling = installDir + '2';
    fs.mkdirSync(sibling);
    for (const folder of [sibling, path.dirname(installDir), documents]) {
      m.env.dialogResults.open = [picked(folder), cancelled]; // a wrongly refused folder then ends in null
      assert.equal(await m.invoke('dialog:saveFolder'), folder);
    }
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
  });

  test('saving a file inside it asks again in Documents, keeping the name they typed', async () => {
    const { m, installDir, documents } = await loadInstalled();
    const filters = [{ name: 'vCard', extensions: ['vcf'] }];
    const keep = path.join(documents, 'Mom.vcf');
    m.env.dialogResults.save = [
      { canceled: false, filePath: path.join(installDir, 'Mom.vcf') },
      { canceled: false, filePath: keep },
      { canceled: true, filePath: '' },
    ];
    assert.equal(await m.invoke('dialog:saveFile', { title: 'Save contacts', defaultPath: 'contacts.vcf', filters }), keep);

    const saves = m.env.callsTo('dialog.showSaveDialog');
    assert.equal(saves.length, 2);
    const properties = ['showOverwriteConfirmation'];
    assert.deepEqual(saves[0][1], { title: 'Save contacts', defaultPath: 'contacts.vcf', filters, properties });
    assert.deepEqual(saves[1][1], { title: 'Save contacts', defaultPath: path.join(documents, 'Mom.vcf'), filters, properties });
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 1);
  });

  test('Cancel on the explanation cancels the save without opening the picker again', async () => {
    const { m, installDir } = await loadInstalled();
    m.env.dialogResults.messageBox = { response: 1 };
    m.env.dialogResults.open = picked(path.join(installDir, 'Backups'));
    m.env.dialogResults.save = { canceled: false, filePath: path.join(installDir, 'notes.txt') };
    assert.equal(await m.invoke('dialog:saveFolder'), null);
    assert.equal(await m.invoke('dialog:saveFile', { title: 'Save notes' }), null);
    assert.equal(m.env.callsTo('dialog.showOpenDialog').length, 1);
    assert.equal(m.env.callsTo('dialog.showSaveDialog').length, 1);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 2);
  });

  test('Open a backup folder still opens one inside it, so a backup already there can be rescued', async () => {
    const { m, installDir } = await loadInstalled();
    const there = path.join(installDir, 'resources', 'Backups');
    m.env.dialogResults.open = picked(there);
    assert.equal(await m.invoke('dialog:selectFolder'), there);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
  });

  test('development builds are not checked', async () => {
    const { m, installDir } = await loadInstalled({ isPackaged: false });
    const there = path.join(installDir, 'Backups');
    m.env.dialogResults.open = [picked(there), cancelled];
    assert.equal(await m.invoke('dialog:saveFolder'), there);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
  });

  test('if the install folder cannot be told, the save goes ahead', async () => {
    const m = await loadMain(); // the stub app.getPath('exe') throws
    const anywhere = path.join(m.userData, 'Backups');
    m.env.dialogResults.open = [picked(anywhere), cancelled];
    assert.equal(await m.invoke('dialog:saveFolder'), anywhere);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
  });
});

// ── Text size ───────────────────────────────────────────────────────────────

describe('text size', () => {
  test('text-size:set keeps valid sizes, zooms the window, and ignores unknown ones', async () => {
    const m = await loadMain();
    assert.equal(await m.invoke('text-size:get'), 'default');
    await m.invoke('text-size:set', 'large');
    assert.equal(await m.invoke('text-size:get'), 'large');
    assert.equal(m.readState().textSize, 'large');
    await m.invoke('text-size:set', 'larger');
    assert.deepEqual(m.window.webContents.zoomFactors, [1.15, 1.3]);

    for (const bad of ['huge', 'LARGE', '', ' large', null, undefined, 1.3]) await m.invoke('text-size:set', bad);
    assert.equal(await m.invoke('text-size:get'), 'larger');
    assert.equal(m.readState().textSize, 'larger');
    assert.deepEqual(m.window.webContents.zoomFactors, [1.15, 1.3]);
  });

  test('text-size:set ignores names that only exist on Object.prototype', async () => {
    const m = await loadMain();
    for (const bad of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      await m.invoke('text-size:set', bad).catch(() => {});
    }
    assert.equal(await m.invoke('text-size:get'), 'default');
    for (const f of m.window.webContents.zoomFactors) assert.equal(typeof f, 'number');
  });

  test('the saved size is applied when the page loads, after a restart too', async () => {
    const userData = freshDir('main-userdata');
    const first = await loadMain({ userData });
    await first.invoke('text-size:set', 'large');
    const second = await loadMain({ userData });
    assert.deepEqual(second.window.webContents.zoomFactors, []);
    second.window.webContents.emit('did-finish-load');
    assert.deepEqual(second.window.webContents.zoomFactors, [1.15]);
  });

  test('a saved size that isn\'t one of the sizes loads at 100%', async () => {
    for (const textSize of ['toString', 'huge', 7]) {
      const m = await loadMain({ state: { textSize } });
      m.window.webContents.emit('did-finish-load');
      assert.deepEqual(m.window.webContents.zoomFactors, [1], String(textSize));
    }
  });
});

// ── App state: sessions, first launch, exports ──────────────────────────────

const session = (id, lastOpened, extra = {}) => ({ id, name: `Backup ${id}`, lastOpened, ...extra });

describe('app state', () => {
  test('get-app-state: first visit, then returned with no data, then has data', async () => {
    const m = await loadMain();
    let state = await m.invoke('get-app-state');
    assert.deepEqual(state, {
      state: 'first_visit',
      sessions: [],
      stats: { totalExports: 0 },
      totalDevices: 0,
      totalSizeGB: 0,
      totalMessages: 0,
      totalExports: 0,
    });
    await m.invoke('set-first-launch-completed');
    assert.equal((await m.invoke('get-app-state')).state, 'returned_no_data');
    await m.invoke('add-session', session('a', '2026-01-01T00:00:00Z'));
    state = await m.invoke('get-app-state');
    assert.equal(state.state, 'has_data');
  });

  test('get-app-state sorts sessions newest first and totals devices and sizes', async () => {
    const m = await loadMain({
      state: {
        firstLaunchCompleted: true,
        sessions: [
          session('old', '2025-03-01T10:00:00Z', { type: 'device', sizeGB: 64.5 }),
          session('newest', '2026-11-04T09:00:00Z', { type: 'folder', sizeGB: 1.5 }),
          session('middle', '2026-06-15T12:30:00+02:00', { type: 'device' }),
        ],
        stats: { totalExports: 9 },
      },
    });
    const state = await m.invoke('get-app-state');
    assert.deepEqual(state.sessions.map(s => s.id), ['newest', 'middle', 'old']);
    assert.equal(state.totalDevices, 2);
    assert.equal(state.totalSizeGB, 66);
    assert.equal(state.totalExports, 9);
    assert.deepEqual(state.stats, { totalExports: 9 });
  });

  test('a session without sessions saved but a first launch done counts as returned_no_data, even after removing the last one', async () => {
    const m = await loadMain({ state: { firstLaunchCompleted: true, sessions: [session('a', '2026-01-01T00:00:00Z')] } });
    assert.equal((await m.invoke('get-app-state')).state, 'has_data');
    await m.invoke('remove-session', 'a');
    assert.equal((await m.invoke('get-app-state')).state, 'returned_no_data');
  });

  // OE-214: a backup deleted since it was opened stayed listed and failed to open.
  test('get-app-state leaves out a backup deleted since, keeps one on a drive that is away, and forgets neither', async () => {
    const backups = freshDir('main-backups');
    const here = path.join(backups, 'here');
    const deleted = path.join(backups, 'deleted');
    fs.mkdirSync(here);
    fs.mkdirSync(deleted);
    const m = await loadMain({
      state: {
        firstLaunchCompleted: true,
        sessions: [
          session('here', '2026-11-01T00:00:00Z', { type: 'device', backupDir: here, sizeGB: 2 }),
          session('deleted', '2026-11-02T00:00:00Z', { type: 'device', backupDir: deleted, sizeGB: 40 }),
          session('away', '2026-11-03T00:00:00Z', { type: 'device', backupDir: path.join(backups, 'Unplugged Drive', 'Backups', 'udid') }),
          session('old', '2026-10-01T00:00:00Z', { type: 'device' }),
        ],
      },
    });
    assert.deepEqual((await m.invoke('get-app-state')).sessions.map(s => s.id), ['away', 'deleted', 'here', 'old']);

    fs.rmSync(deleted, { recursive: true });
    const state = await m.invoke('get-app-state');
    assert.deepEqual(state.sessions.map(s => s.id), ['away', 'here', 'old']);
    assert.equal(state.totalDevices, 3);
    assert.equal(state.totalSizeGB, 2);
    assert.equal(m.readState().sessions.length, 4, 'left out, not forgotten');

    // Put back (out of the Recycle Bin, say): listed again.
    fs.mkdirSync(deleted);
    assert.deepEqual((await m.invoke('get-app-state')).sessions.map(s => s.id), ['away', 'deleted', 'here', 'old']);

    // Every remembered backup deleted: no list, so the home screen's "returned" view.
    const alone = await loadMain({ state: { firstLaunchCompleted: true, sessions: [session('gone', '2026-11-02T00:00:00Z', { backupDir: path.join(backups, 'gone') })] } });
    assert.equal((await alone.invoke('get-app-state')).state, 'returned_no_data');
  });

  test('add-session merges by id, puts the latest first and keeps 20', async () => {
    const m = await loadMain();
    await m.invoke('add-session', session('a', '2026-01-01T00:00:00Z', { type: 'device', sizeGB: 10, deviceName: 'iPhone' }));
    await m.invoke('add-session', session('b', '2026-01-02T00:00:00Z'));
    // Re-opening "a" updates it in place and moves it to the front, keeping fields it didn't send.
    await m.invoke('add-session', { id: 'a', lastOpened: '2026-02-01T00:00:00Z', sizeGB: 11 });
    let sessions = await m.invoke('get-recent-sessions');
    assert.deepEqual(sessions.map(s => s.id), ['a', 'b']);
    assert.deepEqual(sessions[0], { id: 'a', name: 'Backup a', lastOpened: '2026-02-01T00:00:00Z', type: 'device', sizeGB: 11, deviceName: 'iPhone' });

    for (let i = 0; i < 25; i++) await m.invoke('add-session', session(`s${i}`, `2026-03-${String(i + 1).padStart(2, '0')}T00:00:00Z`));
    sessions = await m.invoke('get-recent-sessions');
    assert.equal(sessions.length, 20);
    assert.equal(sessions[0].id, 's24');
    assert.equal(sessions[19].id, 's5');
    assert.ok(!sessions.some(s => s.id === 'a' || s.id === 'b'));
    assert.equal(m.readState().sessions.length, 20);
  });

  // OE-404: a row an iPhone, so opening its backup on another drive took the first one off the list
  test('each backup of one iPhone is remembered, by its folder, and removed on its own', async () => {
    const m = await loadMain();
    const rows = async () => (await m.invoke('get-recent-sessions')).map(s => [s.id, s.backupDir, s.exportCount]);
    const open = (backupDir, more = {}, ...rest) => m.invoke('add-session', session('phone', '2026-01-01T00:00:00Z', { backupDir, ...more }), ...rest);
    await open('/Volumes/One/phone', { exportCount: 4 });
    await open('/Volumes/Two/phone');
    assert.deepEqual(await rows(), [['phone', '/Volumes/Two/phone', undefined], ['phone', '/Volumes/One/phone', 4]]);
    // The same one again, however its path is written, is brought up to date and moved to the front
    await open('/Volumes/One/phone/');
    assert.deepEqual(await rows(), [['phone', '/Volumes/One/phone/', 4], ['phone', '/Volumes/Two/phone', undefined]]);
    await m.invoke('remove-session', 'phone', '/Volumes/One/phone');
    assert.deepEqual(await rows(), [['phone', '/Volumes/Two/phone', undefined]]);
    // Found again somewhere else with Find it: its row moves with it
    await open('/Volumes/Three/phone', {}, '/Volumes/Two/phone');
    assert.deepEqual(await rows(), [['phone', '/Volumes/Three/phone', undefined]]);
    // Windows: any case, either slash
    await open('E:\\Backups\\Phone');
    await open('e:/backups/phone/');
    assert.equal((await rows()).length, 2);
    // One remembered before its folder was: the next opened takes it over
    const old = await loadMain({ state: { sessions: [session('phone', '2025-01-01T00:00:00Z', { exportCount: 2 })] } });
    await old.invoke('add-session', session('phone', '2026-01-01T00:00:00Z', { backupDir: '/a/phone' }));
    assert.deepEqual((await old.invoke('get-recent-sessions')).map(s => [s.backupDir, s.exportCount]), [['/a/phone', 2]]);
  });

  test('remove-session removes only that session and persists it', async () => {
    const m = await loadMain();
    for (const id of ['a', 'b', 'c']) await m.invoke('add-session', session(id, '2026-01-01T00:00:00Z'));
    await m.invoke('remove-session', 'b');
    await m.invoke('remove-session', 'not-there');
    assert.deepEqual((await m.invoke('get-recent-sessions')).map(s => s.id), ['c', 'a']);
    assert.deepEqual(m.readState().sessions.map(s => s.id), ['c', 'a']);
  });

  test('nicknames survive a restart, the 20-backup limit and Remove from list; an empty one is taken off', async () => {
    const userData = freshDir('main-userdata');
    const m = await loadMain({ userData });
    await m.invoke('add-session', session('00008030-001A', '2026-01-01T00:00:00Z'));
    assert.deepEqual({ ...await m.invoke('nicknames:set', '00008030-001A', '  Front   desk ') }, { '00008030001a': 'Front desk' });
    for (let i = 0; i < 25; i++) await m.invoke('add-session', session(`s${i}`, '2026-03-01T00:00:00Z'));
    assert.ok(!m.readState().sessions.some(s => s.id === '00008030-001A'));
    await m.invoke('remove-session', '00008030-001A');

    const again = await loadMain({ userData });
    assert.deepEqual({ ...await again.invoke('nicknames:get') }, { '00008030001a': 'Front desk' });
    await again.invoke('nicknames:set', '00008030001A', '');
    assert.deepEqual(again.readState().nicknames, {});
  });

  test('state survives a restart', async () => {
    const userData = freshDir('main-userdata');
    const first = await loadMain({ userData });
    await first.invoke('set-first-launch-completed');
    await first.invoke('add-session', session('a', '2026-01-01T00:00:00Z'));
    await first.invoke('increment-export-count');
    const second = await loadMain({ userData });
    const state = await second.invoke('get-app-state');
    assert.equal(state.state, 'has_data');
    assert.equal(state.totalExports, 1);
    assert.deepEqual(state.sessions.map(s => s.id), ['a']);
  });

  for (const [label, contents] of [
    ['truncated JSON', '{"sessions": [{"id": "a", "lastOp'],
    ['an empty file', ''],
    ['binary junk', '\u0000\u0000\u0000'],
    ['not JSON at all', 'hello'],
  ]) {
    test(`a state file with ${label} falls back to the defaults and is rewritten cleanly`, async () => {
      const m = await loadMain({ state: contents });
      assert.equal((await m.invoke('get-app-state')).state, 'first_visit');
      assert.equal(await m.invoke('text-size:get'), 'default');
      await m.invoke('text-size:set', 'large');
      const saved = m.readState();
      assert.equal(saved.textSize, 'large');
      assert.deepEqual(saved.sessions, []);
      assert.equal(saved.firstLaunchCompleted, false);
      assert.equal(saved.updatesAutoCheck, null);
    });
  }

  test('a state file from an older version gets the newer defaults for what it lacks', async () => {
    const m = await loadMain({ state: { firstLaunchCompleted: true, textSize: 'larger' } });
    assert.equal(await m.invoke('text-size:get'), 'larger');
    const state = await m.invoke('get-app-state');
    assert.equal(state.state, 'returned_no_data');
    assert.equal(state.totalExports, 0);
    assert.equal(await m.invoke('feedback:saved-email'), '');
  });
});

describe('after an export: "Pay it forward" and the export check', () => {
  test('the introduction on the first export, the export check once per run, the short ask on every other export', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    assert.equal(await run1.invoke('increment-export-count', 'messages'), 1);
    assert.deepEqual(run1.env.senderSent, [['share-prompt:show', 'messages', true]]);
    assert.equal(await run1.invoke('increment-export-count', 'calls'), 2);
    assert.deepEqual(run1.env.senderSent.at(-1), ['export-check:show', 'calls', true]);
    assert.equal(await run1.invoke('increment-export-count', 'notes'), 3);
    assert.deepEqual(run1.env.senderSent.at(-1), ['share-prompt:show', 'notes', false]);
    assert.equal(await run1.invoke('increment-export-count', 'photos'), 4);
    assert.deepEqual(run1.env.senderSent.at(-1), ['share-prompt:show', 'photos', false]);
    assert.equal(run1.readState().payIntroShown, true);
    assert.equal(run1.readState().stats.totalExports, 4);

    // Next run: no introduction again; the export check comes first, then the short ask.
    const run2 = await loadMain({ userData });
    assert.equal(await run2.invoke('increment-export-count', 42), 5);
    assert.equal(await run2.invoke('increment-export-count', 'photos'), 6);
    assert.deepEqual(run2.env.senderSent, [['export-check:show', undefined, true], ['share-prompt:show', 'photos', false]]);
  });

  test('dismissing the ask (its × or Say thanks) quiets it until the app is opened again', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    await run1.invoke('increment-export-count', 'messages');
    await run1.invoke('support:snooze');
    await run1.invoke('increment-export-count', 'calls');
    await run1.invoke('increment-export-count', 'notes');
    // The export check still comes, but "Looks right" won't lead to the ask. After that, sharing is offered.
    assert.deepEqual(run1.env.senderSent, [['share-prompt:show', 'messages', true], ['export-check:show', 'calls', false], ['share-card:offer']]);

    const run2 = await loadMain({ userData });
    await run2.invoke('increment-export-count', 'calls');
    await run2.invoke('increment-export-count', 'notes');
    assert.deepEqual(run2.env.senderSent, [['export-check:show', 'calls', true], ['share-prompt:show', 'notes', false]]);
  });

  test('the Save window\'s price step is the run\'s one ask: no introduction or ask after exports in that run', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    assert.equal((await run1.invoke('support:status')).snoozed, false, 'a fresh run: the step may ask');
    // SaveDialog snoozes when it shows the step, before the save runs.
    await run1.invoke('support:snooze');
    assert.equal((await run1.invoke('support:status')).snoozed, true, 'later saves in this run skip the step');
    await run1.invoke('increment-export-count', 'messages');
    await run1.invoke('increment-export-count', 'calls');
    await run1.invoke('increment-export-count', 'notes');
    assert.deepEqual(run1.env.senderSent, [['export-check:show', 'messages', false], ['share-card:offer'], ['share-card:offer']],
      'no introduction, and "Looks right" won\'t ask');
    assert.equal(run1.readState().payIntroShown, false, 'the introduction is still owed to a run with no step');

    // Next run: the step may ask again.
    const run2 = await loadMain({ userData });
    assert.equal((await run2.invoke('support:status')).snoozed, false);
  });

  test('"I\'ve paid" ends the ask for good; the export check stays', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    assert.deepEqual(await run1.invoke('support:status'), { paid: false, thanksSent: false, snoozed: false });
    await run1.invoke('support:paid');
    assert.deepEqual(await run1.invoke('support:status'), { paid: true, thanksSent: false, snoozed: false });
    await run1.invoke('increment-export-count', 'messages');
    await run1.invoke('increment-export-count', 'calls');
    assert.deepEqual(run1.env.senderSent, [['export-check:show', 'messages', false], ['share-card:offer']]);
    assert.equal(run1.readState().paidItForward, true);

    const run2 = await loadMain({ userData });
    for (let i = 0; i < 3; i++) await run2.invoke('increment-export-count', 'photos');
    assert.deepEqual(run2.env.senderSent, [['export-check:show', 'photos', false], ['share-card:offer'], ['share-card:offer']]);
  });

  // Charles's own settings when he tested 0.27.7-rc.2: "Don't ask again" clicked long ago, so the
  // only way to the share buttons after a save never came.
  test('with the export check turned off, a save after the price step offers sharing', async () => {
    const m = await loadMain({ state: { payIntroShown: true, exportCheckOptOut: true, stats: { totalExports: 27 } } });
    await m.invoke('support:snooze');
    await m.invoke('increment-export-count', 'contacts');
    assert.deepEqual(m.env.senderSent, [['share-card:offer']]);
    assert.equal(m.readState().shareShownAt, 0, 'offering isn\'t showing: the window asks support:offer-share first');
    assert.equal(await m.invoke('support:offer-share'), true);
  });

  test('"Don\'t show this again" on the share card ends it for good', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    await run1.invoke('support:share-opt-out');
    assert.equal(await run1.invoke('support:offer-share'), false);
    const run2 = await loadMain({ userData });
    assert.equal(await run2.invoke('support:offer-share'), false);
  });

  test('the share card: yes the first time, then not for 30 days, over restarts too', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData });
    assert.equal(await run1.invoke('support:offer-share'), true);
    assert.ok(Math.abs(run1.readState().shareShownAt - Date.now()) < 60_000, 'a yes counts as showing it');
    assert.equal(await run1.invoke('support:offer-share'), false);
    const run2 = await loadMain({ userData });
    assert.equal(await run2.invoke('support:offer-share'), false);

    const shownAt = Date.now() - 29 * DAY;
    const early = await loadMain({ state: { shareShownAt: shownAt } });
    assert.equal(await early.invoke('support:offer-share'), false);
    assert.equal(early.readState().shareShownAt, shownAt, 'a no leaves the date alone: weekly saves must not put it off for ever');
    const due = await loadMain({ state: { shareShownAt: Date.now() - 31 * DAY } });
    assert.equal(await due.invoke('support:offer-share'), true);
    const clockSetBack = await loadMain({ state: { shareShownAt: Date.now() + 400 * DAY } });
    assert.equal(await clockSetBack.invoke('support:offer-share'), true);
  });

  test('share buttons on the thank-you screen start the share card\'s month again', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const m = await loadMain({ state: { shareShownAt: Date.now() - 29 * DAY } });
    await m.invoke('support:offer-share', true);
    assert.ok(Date.now() - m.readState().shareShownAt < 60_000);
    assert.equal(await m.invoke('support:offer-share'), false);
  });

  test('people who saw the older Say thanks card, or already sent thanks, get the introduction once', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData, state: { thanksCardShown: true, thanksFollowUpShown: true, thanksSent: true, stats: { totalExports: 12 } } });
    assert.deepEqual(await run1.invoke('support:status'), { paid: false, thanksSent: true, snoozed: false });
    await run1.invoke('increment-export-count', 'calls');
    assert.deepEqual(run1.env.senderSent, [['share-prompt:show', 'calls', true]]);

    const run2 = await loadMain({ userData });
    await run2.invoke('increment-export-count', 'calls');
    assert.deepEqual(run2.env.senderSent, [['export-check:show', 'calls', true]]);
  });

  test('"Don\'t ask again" stops the export check, in this run and the next; the ask goes on', async () => {
    const userData = freshDir('main-userdata');
    const run1 = await loadMain({ userData, state: { payIntroShown: true } });
    await run1.invoke('feedback:export-check-opt-out');
    await run1.invoke('increment-export-count', 'messages');
    assert.deepEqual(run1.env.senderSent, [['share-prompt:show', 'messages', false]]);
    assert.equal(run1.readState().exportCheckOptOut, true);

    const run2 = await loadMain({ userData });
    await run2.invoke('support:paid');
    for (let i = 0; i < 3; i++) await run2.invoke('increment-export-count', 'messages');
    assert.deepEqual(run2.env.senderSent, [['share-card:offer'], ['share-card:offer'], ['share-card:offer']], 'never the check');
    assert.equal(run2.readState().stats.totalExports, 4);
  });
});

// ── Engine and PDF bridges ──────────────────────────────────────────────────

describe('"Using it for paid work?" after saves from many iPhones', () => {
  /** Opens a backup of `udid` through the engine and saves from it once. */
  async function saveFrom(m, udid, area = 'photos') {
    await m.invoke('sidecar:call', 'open_backup', { udid: `folder-${udid}`, backup_dir: `/B/${udid}` });
    return m.invoke('increment-export-count', area);
  }
  const engineAnswersWith = m => {
    m.sidecar.answer = async (_method, params) => (params.password === 'needed'
      ? { status: 'password_required' }
      : { status: 'ready', info: { udid: params.udid.replace('folder-', '') } });
  };

  test('the 6th different iPhone brings it once, in place of the other cards; only hashes are kept', async () => {
    const userData = freshDir('main-userdata');
    const m = await loadMain({ userData });
    engineAnswersWith(m);
    for (const id of ['P1', 'P2', 'P1', 'P3', 'P4', 'P5']) await saveFrom(m, id);
    assert.ok(!m.env.senderSent.some(s => s[0] === 'business-card:show'));
    await saveFrom(m, 'P6', 'messages');
    assert.deepEqual(m.env.senderSent.at(-1), ['business-card:show', 6]);
    await saveFrom(m, 'P7');
    assert.equal(m.env.senderSent.filter(s => s[0] === 'business-card:show').length, 1);
    assert.equal(m.env.senderSent.at(-1)[0], 'share-prompt:show');

    const state = m.readState();
    assert.equal(state.businessAskShown, true);
    assert.equal(Object.keys(state.devicesSaved).length, 7);
    const raw = fs.readFileSync(m.stateFile, 'utf-8');
    assert.ok(!/P[1-7]|folder-/.test(raw), 'no iPhone IDs or folders in the state file');

    // Never again, even in a later run.
    const run2 = await loadMain({ userData });
    engineAnswersWith(run2);
    for (const id of ['Q1', 'Q2']) await saveFrom(run2, id);
    assert.ok(!run2.env.senderSent.some(s => s[0] === 'business-card:show'));
  });

  test('counts the iPhone from Info.plist, not the folder name', async () => {
    const m = await loadMain();
    m.sidecar.answer = async () => ({ status: 'ready', info: { udid: 'SAME' } });
    for (let i = 0; i < 6; i++) {
      await m.invoke('sidecar:call', 'open_backup', { udid: `SAME-2026010${i}`, backup_dir: `/B/${i}` });
      await m.invoke('increment-export-count', 'photos');
    }
    assert.equal(Object.keys(m.readState().devicesSaved).length, 1);
    assert.ok(!m.env.senderSent.some(s => s[0] === 'business-card:show'));
  });

  test('a backup still waiting for its password isn\'t the open one', async () => {
    const m = await loadMain();
    engineAnswersWith(m);
    await saveFrom(m, 'A');
    await m.invoke('sidecar:call', 'open_backup', { udid: 'folder-B', password: 'needed' });
    await m.invoke('increment-export-count', 'photos');
    assert.equal(Object.keys(m.readState().devicesSaved).length, 1);
  });

  test('not after "I\'ve paid"; the answer is kept, and only work or personal', async () => {
    const m = await loadMain({ state: { paidItForward: true } });
    engineAnswersWith(m);
    for (const id of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) await saveFrom(m, id);
    assert.ok(!m.env.senderSent.some(s => s[0] === 'business-card:show'));

    await m.invoke('support:business-answer', 'billing');
    assert.equal(m.readState().businessUse, null);
    await m.invoke('support:business-answer', 'work');
    assert.equal(m.readState().businessUse, 'work');
  });
});

// ── Ask AI: off unless the build switched it on ──────────────────────────────
// Only a build made with OPENEXTRACT_AI_INDEX_URL has Ask AI (scripts/write-build-info.mjs
// bakes it into build-info.json). The handlers themselves are tested in
// scripts/ask-ai-ipc.test.mjs; this checks main.ts reads the switch the right way. ask-ai:state
// isn't called while it's on: it would look for AI apps in this computer's real folders.

describe('Ask AI is off unless the build switched it on', () => {
  const OFF = { ok: false, error: "Ask AI isn't part of this copy of OpenExtract." };
  const NOT_INSTALLED = { ok: false, error: "OpenExtract AI isn't installed yet." };
  const buildInfo = url => ({ 'build-info.json': `${JSON.stringify({ aiIndexUrl: url })}\n` });

  async function withEnv(vars, fn) {
    const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  async function everyChannelOff(m) {
    assert.deepEqual(await m.invoke('ask-ai:state'), { enabled: false });
    for (const channel of ['ask-ai:status', 'ask-ai:install', 'ask-ai:connect-claude', 'ask-ai:open-full-disk-access']) {
      assert.deepEqual(await m.invoke(channel), OFF, channel);
    }
    assert.deepEqual(await m.invoke('ask-ai:connect-chatgpt', true), OFF);
    await m.invoke('ask-ai:set-hidden', true);
    await m.invoke('ask-ai:note-seen');
    assert.deepEqual(m.env.callsTo('net.fetch'), [], 'nothing fetched');
    assert.deepEqual(m.env.callsTo('shell.openPath'), [], 'nothing opened');
    assert.deepEqual(m.env.callsTo('shell.openExternal'), [], 'no settings opened');
    const saved = fs.existsSync(m.stateFile) ? m.readState() : {};
    assert.ok(!('askAiHidden' in saved) && !('askAiNoteSeen' in saved), 'nothing saved');
  }

  test('a packaged build without build-info.json, or one saying null, is off', async () => {
    await withEnv({ OPENEXTRACT_AI_HOME: freshDir('ai-home') }, async () => {
      await everyChannelOff(await loadMain({ real: true }));
      await everyChannelOff(await loadMain({ real: true, files: buildInfo(null) }));
    });
  });

  test('a packaged build ignores OPENEXTRACT_AI_INDEX_URL in its environment', async () => {
    await withEnv({ OPENEXTRACT_AI_INDEX_URL: 'https://dl.test/index.json', OPENEXTRACT_AI_HOME: freshDir('ai-home') }, async () => {
      await everyChannelOff(await loadMain({ real: true }));
    });
  });

  test('a packaged build made with the URL is on', async () => {
    await withEnv({ OPENEXTRACT_AI_HOME: freshDir('ai-home') }, async () => {
      const m = await loadMain({ real: true, files: buildInfo('https://dl.test/index.json') });
      assert.deepEqual(await m.invoke('ask-ai:status'), NOT_INSTALLED);
      await m.invoke('ask-ai:set-hidden', true);
      assert.equal(m.readState().askAiHidden, true);
    });
  });

  // backups.json: what the engine lists and opens, while the add-on is installed (program/current.json).
  function engineWithBackups(m, base) {
    m.sidecar.answer = async (method, params) => {
      if (method === 'list_backups') {
        return { backups: [{ udid: 'F1', backup_dir: path.join(base, 'finder', 'F1') }, { udid: 'C1', backup_dir: path.join(base, 'chosen', 'C1') }] };
      }
      if (method === 'open_backup') {
        return params.password === undefined && params.udid === 'LOCKED'
          ? { status: 'password_required' }
          : { status: 'open', info: { udid: params.udid, backup_dir: path.join(base, 'chosen', params.udid) } };
      }
      return { answered: method };
    };
  }
  function installedAddon() {
    const home = freshDir('ai-home');
    fs.mkdirSync(path.join(home, 'program'), { recursive: true });
    fs.writeFileSync(path.join(home, 'program', 'current.json'), '{"version": "0.2.0", "command": "/nowhere"}');
    return home;
  }

  test('on, with the add-on installed: opening a backup writes backups.json from what the engine listed and opened', async () => {
    const home = installedAddon();
    const base = freshDir('backups');
    await withEnv({ OPENEXTRACT_AI_HOME: home }, async () => {
      const m = await loadMain({ real: true, files: buildInfo('https://dl.test/index.json') });
      engineWithBackups(m, base);
      await m.invoke('sidecar:call', 'list_backups', {});
      assert.equal(fs.existsSync(path.join(home, 'backups.json')), false, 'listing alone writes nothing');
      await m.invoke('sidecar:call', 'open_backup', { udid: 'LOCKED' });
      assert.equal(fs.existsSync(path.join(home, 'backups.json')), false, 'a backup waiting for its password isn\'t open');
      await m.invoke('sidecar:call', 'open_backup', { udid: 'C1', backup_dir: path.join(base, 'chosen', 'C1') });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'backups.json'), 'utf-8')), {
        version: 1, open: path.join(base, 'chosen', 'C1'), folders: [path.join(base, 'chosen'), path.join(base, 'finder')],
      });
    });
  });

  test('off, even with the add-on installed: opening backups writes nothing there', async () => {
    const home = installedAddon();
    const base = freshDir('backups');
    await withEnv({ OPENEXTRACT_AI_HOME: home }, async () => {
      const m = await loadMain({ real: true });
      engineWithBackups(m, base);
      await m.invoke('sidecar:call', 'list_backups', {});
      await m.invoke('sidecar:call', 'open_backup', { udid: 'C1', backup_dir: path.join(base, 'chosen', 'C1') });
      assert.deepEqual(fs.readdirSync(home), ['program']);
    });
  });

  test('a development build follows OPENEXTRACT_AI_INDEX_URL, never a leftover build-info.json', async () => {
    await withEnv({ OPENEXTRACT_AI_HOME: freshDir('ai-home') }, async () => {
      await everyChannelOff(await loadMain({ real: true, isPackaged: false, files: buildInfo('https://dl.test/index.json') }));
      await withEnv({ OPENEXTRACT_AI_INDEX_URL: 'http://127.0.0.1:9/index.json' }, async () => {
        const m = await loadMain({ real: true, isPackaged: false });
        assert.deepEqual(await m.invoke('ask-ai:status'), NOT_INSTALLED);
      });
    });
  });
});

describe('sidecar:call', () => {
  test('wraps answers as {success, data} and failures as {success: false, error}', async () => {
    const m = await loadMain();
    m.sidecar.answer = async (method, params) => {
      if (method === 'open_backup' && params.password === 'wrong') throw new Error('Wrong password');
      return { status: 'ready', echo: params };
    };
    assert.deepEqual(await m.invoke('sidecar:call', 'list_notes', { backup_dir: 'B' }), {
      success: true,
      data: { status: 'ready', echo: { backup_dir: 'B' } },
    });
    assert.deepEqual(await m.invoke('sidecar:call', 'open_backup', { password: 'wrong' }), {
      success: false,
      error: 'Wrong password',
    });
    assert.deepEqual(
      m.recorder.recorded.map(r => [r.method, r.outcome.ok, r.outcome.error]),
      [['list_notes', true, undefined], ['open_backup', false, 'Wrong password']],
    );
  });

  test('backups, the Apple Devices install and exports get long timeouts, the iPhone search a short one; everything else the default', async () => {
    const m = await loadMain();
    const methods = ['backup.start', 'backup.install_device_support', 'export_photos', 'export_conversations', 'backup.list_devices', 'list_messages', 'ping'];
    for (const method of methods) {
      await m.invoke('sidecar:call', method, {});
    }
    assert.deepEqual(
      m.sidecar.calls.map(c => [c.method, c.timeoutMs]),
      [
        ['backup.start', 7_200_000], ['backup.install_device_support', 900_000],
        ['export_photos', 21_600_000], ['export_conversations', 21_600_000],
        // One iPhone that never answered held the search for the 5-minute default (OE-37).
        ['backup.list_devices', 90_000],
        ['list_messages', undefined], ['ping', undefined],
      ],
    );
  });

  test('open_backup results, good and bad, are noted in the engine log', async () => {
    const m = await loadMain();
    m.sidecar.answer = async (_method, params) => {
      if (params.udid === 'bad') throw new Error('Manifest.db is missing');
      return { status: 'ready' };
    };
    await m.invoke('sidecar:call', 'open_backup', { udid: 'U1', backup_dir: 'D1' });
    await m.invoke('sidecar:call', 'open_backup', { udid: 'bad', backup_dir: 'D2' });
    const log = fs.readFileSync(m.sidecar.logPath, 'utf-8');
    assert.match(log, /\[Electron\] open_backup → status=ready udid=U1 dir=D1/);
    assert.match(log, /\[Electron\] open_backup FAILED: Manifest\.db is missing \| udid=bad dir=D2/);
  });

  test('a conversation whose reading ran out of time is left out of the background read from then on (OE-354)', async () => {
    const m = await loadMain();
    m.sidecar.answer = async (method, params) => {
      if (params.chat_id === 7) throw new Error(`Sidecar call timed out: ${method}`);
      if (params.chat_id === 8) throw new Error('OpenExtract is still busy with something that took too long');
      return { messages: [], total: 0 };
    };
    for (const [method, chat_id] of [['get_messages', 7], ['get_messages', 8], ['get_whatsapp_messages', 7], ['get_messages', 9]]) {
      await m.invoke('sidecar:call', method, { udid: 'U1', chat_id, offset: 0, limit: 500 });
    }
    // Only the reads that ran out of time; a call refused behind one isn't the slow one.
    assert.deepEqual(await m.invoke('slow-reads:get', 'U1'), { message: [7], whatsapp: [7] });
    assert.deepEqual(await m.invoke('slow-reads:get', 'U2'), { message: [], whatsapp: [] });
    assert.deepEqual(await m.invoke('slow-reads:get', 42), { message: [], whatsapp: [] });
    // Kept with the app's state, under the version that couldn't read them
    assert.equal(m.readState().slowReads.version, '1.2.3');
    const log = fs.readFileSync(m.sidecar.logPath, 'utf-8');
    assert.match(log, /\[Electron\] get_messages ran out of time; the background read leaves that conversation out/);
    assert.doesNotMatch(log, /U1/, 'the log names no backup');
  });

  test('a stopped engine comes back as a failure, not a throw', async () => {
    const m = await loadMain();
    m.sidecar.stop();
    assert.deepEqual(await m.invoke('sidecar:call', 'ping', {}), { success: false, error: 'Python sidecar is not running' });
  });
});

describe('backups keep the computer awake', () => {
  // A backup.start whose answer the test controls, so it can look while it's running.
  function pendingBackup(m) {
    let finish;
    m.sidecar.answer = method => (method === 'backup.start'
      ? new Promise((resolve, reject) => { finish = { resolve, reject }; })
      : Promise.resolve({ answered: method }));
    const result = m.invoke('sidecar:call', 'backup.start', { udid: 'U1', output_dir: 'D' });
    return { result, finish: () => finish };
  }
  const SLEPT = 'DEVICE_DISCONNECTED: Your computer went to sleep during the backup, which disconnects the iPhone. '
    + 'Keep the computer plugged in with its lid open until the backup finishes, then click Retry.';

  test('a backup holds a wake lock until it ends, whether it succeeds or fails', async () => {
    const m = await asPlatform('darwin', () => loadMain());
    const ok = pendingBackup(m);
    await waitFor(() => ok.finish(), { what: 'the backup to reach the engine' });
    assert.deepEqual([...m.env.blockers.values()], ['prevent-app-suspension']);
    ok.finish().resolve({ success: true, backup_path: 'D/U1' });
    assert.equal((await ok.result).success, true);
    assert.equal(m.env.blockers.size, 0);

    const bad = pendingBackup(m);
    await waitFor(() => bad.finish(), { what: 'the backup to reach the engine' });
    assert.equal(m.env.blockers.size, 1);
    bad.finish().reject(new Error('Not enough free space for this backup.'));
    assert.equal((await bad.result).success, false);
    assert.equal(m.env.blockers.size, 0);
    assert.equal(m.env.powerMonitor.listenerCount('suspend'), 0);
    assert.equal(m.env.powerMonitor.listenerCount('resume'), 0);
  });

  test('on Windows the wake lock keeps the screen on, which is what stops a Modern Standby laptop sleeping', async () => {
    const m = await asPlatform('win32', () => loadMain());
    const b = pendingBackup(m);
    await waitFor(() => b.finish(), { what: 'the backup to reach the engine' });
    assert.deepEqual([...m.env.blockers.values()], ['prevent-display-sleep']);
    b.finish().resolve({ success: true });
    await b.result;
    assert.equal(m.env.blockers.size, 0);
  });

  test('nothing else takes a wake lock', async () => {
    const m = await loadMain();
    for (const method of ['backup.list_devices', 'list_photos', 'list_messages']) {
      await m.invoke('sidecar:call', method, {});
    }
    assert.deepEqual(m.env.callsTo('powerSaveBlocker.start'), []);
  });

  test('a save holds one while it runs: a whole phone to a slow drive takes hours', async () => {
    const m = await asPlatform('darwin', () => loadMain());
    let finish;
    m.sidecar.call = () => new Promise(resolve => { finish = resolve; });
    const saving = m.invoke('sidecar:call', 'export_photos', { udid: 'u', output_dir: '/x' });
    await waitFor(() => finish, { what: 'the save to reach the engine' });
    assert.deepEqual([...m.env.blockers.values()], ['prevent-app-suspension']);
    finish({ exported: 1 });
    assert.equal((await saving).success, true);
    assert.equal(m.env.blockers.size, 0);
  });

  test('a backup that fails after the computer slept says so, and the log keeps what the engine said', async () => {
    const m = await loadMain();
    const b = pendingBackup(m);
    await waitFor(() => b.finish(), { what: 'the backup to reach the engine' });
    m.env.powerMonitor.emit('suspend');
    m.env.powerMonitor.emit('resume');
    const engineSaid = 'DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished.';
    b.finish().reject(new Error(engineSaid));
    assert.deepEqual(await b.result, { success: false, error: SLEPT });
    assert.equal(m.recorder.recorded.at(-1).outcome.error, SLEPT);
    const log = fs.readFileSync(m.sidecar.logPath, 'utf-8');
    assert.match(log, /\[Electron\] the computer went to sleep during backup\.start/);
    assert.match(log, /\[Electron\] the computer woke up during backup\.start/);
    assert.ok(log.includes(`[Electron] backup.start failed after the computer slept: ${engineSaid}`));
  });

  test('a sleep still says the earlier backup is unchanged', async () => {
    const m = await loadMain();
    const b = pendingBackup(m);
    await waitFor(() => b.finish(), { what: 'the backup to reach the engine' });
    m.env.powerMonitor.emit('suspend');
    const unchanged = "The backup that was already in that folder hasn't been changed.";
    b.finish().reject(new Error(`DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished. ${unchanged}`));
    assert.equal((await b.result).error, `${SLEPT} ${unchanged}`);
    // The engine's words, which main.ts looks for.
    const engine = fs.readFileSync(new URL('../python/device_backup.py', import.meta.url), 'utf-8');
    assert.ok(engine.includes(`EARLIER_UNCHANGED = "${unchanged}"`));
  });

  test('a sleep doesn\'t replace an error it didn\'t cause, and only counts while the backup runs', async () => {
    const m = await loadMain();
    m.env.powerMonitor.emit('suspend'); // before any backup: nobody is listening
    const b = pendingBackup(m);
    await waitFor(() => b.finish(), { what: 'the backup to reach the engine' });
    b.finish().reject(new Error('DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished.'));
    assert.match((await b.result).error, /^DEVICE_DISCONNECTED: Your iPhone was disconnected/);

    const full = pendingBackup(m);
    await waitFor(() => full.finish(), { what: 'the backup to reach the engine' });
    m.env.powerMonitor.emit('suspend');
    full.finish().reject(new Error('Not enough free space for this backup.'));
    assert.equal((await full.result).error, 'Not enough free space for this backup.');
  });
});

describe('synced folders (electron/syncedFolder.ts)', () => {
  const NO_SPACE = 'Not enough free space for this backup. It needs more than 229 GB free, but the drive you chose has '
    + '175 GB free. Free up space or choose a folder on an external drive, then try again.';

  test('folder:syncedService names the app that syncs a folder, and is null for others', async () => {
    const m = await loadMain();
    const synced = path.join(freshDir('synced'), 'OneDrive', 'iPhone');
    fs.mkdirSync(synced, { recursive: true });
    assert.equal(await m.invoke('folder:syncedService', synced), 'OneDrive');
    assert.equal(await m.invoke('folder:syncedService', freshDir('plain')), null);
    assert.equal(await m.invoke('folder:syncedService', 42), null);
  });

  test('a backup.start with no room says the account\'s space doesn\'t count, and the report gets it too', async () => {
    const m = await loadMain();
    m.sidecar.answer = method => (method === 'backup.start' ? Promise.reject(new Error(NO_SPACE)) : Promise.resolve({}));
    const synced = path.join(freshDir('synced'), 'OneDrive', 'iPhone');
    fs.mkdirSync(synced, { recursive: true });
    const { error } = await m.invoke('sidecar:call', 'backup.start', { udid: 'U1', output_dir: synced });
    assert.match(error, /175 GB free\. The folder you chose is in OneDrive, so the space in your OneDrive account doesn't count: the backup is saved on this computer's own drive\. Free up space/);
    assert.equal(m.recorder.recorded.at(-1).outcome.error, error);

    // A folder that isn't synced, and another call's error, keep the engine's words.
    const plain = await m.invoke('sidecar:call', 'backup.start', { udid: 'U1', output_dir: freshDir('plain') });
    assert.equal(plain.error, NO_SPACE);
    m.sidecar.answer = () => Promise.reject(new Error(NO_SPACE));
    assert.equal((await m.invoke('sidecar:call', 'export_photos', { output_dir: synced })).error, NO_SPACE);
  });
});

describe('Back up my iPhone', () => {
  test('starts on the folder of the last backup that worked, and says how much room a folder has', async () => {
    const m = await loadMain();
    const first = await m.invoke('backup:place');
    assert.equal(path.basename(first.folder), 'iPhone Backups');
    assert.ok(first.freeBytes > 0);

    const failed = freshDir('failed'), worked = freshDir('worked');
    m.sidecar.answer = () => Promise.reject(new Error('Backup failed'));
    await m.invoke('sidecar:call', 'backup.start', { udid: 'U1', output_dir: failed });
    assert.equal((await m.invoke('backup:place')).folder, first.folder);
    m.sidecar.answer = async () => ({ success: true });
    await m.invoke('sidecar:call', 'backup.start', { udid: 'U1', output_dir: worked });
    assert.equal((await m.invoke('backup:place')).folder, worked);
    assert.equal((await m.invoke('backup:place', failed)).folder, failed); // one chosen instead
  });

  test('choosing a folder starts in the one shown; an export\'s window is as before', async () => {
    const m = await loadMain();
    await m.invoke('dialog:saveFolder', { title: 'Choose where to save the backup', startIn: m.userData });
    await m.invoke('dialog:saveFolder');
    const [backup, save] = m.env.callsTo('dialog.showOpenDialog').map(c => c[1]);
    assert.deepEqual([backup.title, backup.defaultPath], ['Choose where to save the backup', m.userData]);
    assert.deepEqual([save.title, save.defaultPath], ['Choose Export Location', undefined]);
  });

  test('looks and searches made by themselves stay out of the log and reports; the person\'s don\'t', async () => {
    const m = await loadMain();
    m.sidecar.answer = method => (method === 'backup.list_devices' ? Promise.reject(new Error('DEVICE_SERVICE_REQUIRED: x')) : Promise.resolve({ service: false, connected: [] }));
    const before = m.recorder.recorded.length;
    await m.invoke('sidecar:call', 'backup.connected_devices', {});
    await m.invoke('sidecar:call', 'backup.list_devices', { quiet: true });
    assert.equal(m.recorder.recorded.length, before);
    await m.invoke('sidecar:call', 'backup.list_devices', {});
    assert.equal(m.recorder.recorded.length, before + 1);
  });
});

describe('export:pdf', () => {
  test('passes the engine, method and params through and wraps the answer', async () => {
    const m = await loadMain();
    const params = { chat_id: 1, output_dir: m.userData };
    assert.deepEqual(await m.invoke('export:pdf', 'export_conversation', params), {
      success: true,
      data: { files: ['Mom.pdf'], message_count: 3 },
    });
    const [call] = m.fakes.pdfCalls;
    assert.equal(call.sidecar, m.sidecar);
    assert.equal(call.method, 'export_conversation');
    assert.deepEqual(call.params, params);
  });

  test('sends the window which PDF a save is on', async () => {
    const m = await loadMain();
    await m.invoke('export:pdf', 'export_whatsapp_chats', { output_dir: m.userData });
    const step = { kind: 'whatsapp', part: 2, parts: 5 };
    m.fakes.pdfCalls[0].onStep(step);
    assert.deepEqual(m.window.webContents.sent.at(-1), ['sidecar:notification', { jsonrpc: '2.0', method: 'pdf.progress', params: step }]);
    m.window.destroyed = true;
    assert.doesNotThrow(() => m.fakes.pdfCalls[0].onStep(step));
  });

  test('a failed PDF export is wrapped and recorded for feedback', async () => {
    const m = await loadMain();
    m.fakes.pdfAnswer = async () => {
      throw new Error('Choose a folder to save the PDF in.');
    };
    assert.deepEqual(await m.invoke('export:pdf', 'export_conversations', { output_dir: '' }), {
      success: false,
      error: 'Choose a folder to save the PDF in.',
    });
    assert.deepEqual(m.recorder.recorded, [
      { method: 'pdf:export_conversations', params: { output_dir: '' }, outcome: { ok: false, error: 'Choose a folder to save the PDF in.' } },
    ]);
  });
});

describe('export:pdf-html', () => {
  test('passes the page, folder and name through and wraps the answer', async () => {
    const m = await loadMain();
    const page = '<!DOCTYPE html><h1>Timeline</h1>';
    assert.deepEqual(await m.invoke('export:pdf-html', page, m.userData, 'timeline-export'), {
      success: true,
      data: { file: `${m.userData}/timeline-export.pdf` },
    });
    assert.deepEqual(m.fakes.pageCalls, [{ html: page, outputDir: m.userData, baseName: 'timeline-export' }]);
    assert.equal(m.fakes.pdfCalls.length, 0, 'the engine is not asked');
  });

  test('a failure is wrapped and recorded for feedback, without the page itself', async () => {
    const m = await loadMain();
    m.fakes.pageAnswer = async () => {
      throw new Error('Printing failed');
    };
    const page = '<p>Messages from the backup</p>';
    assert.deepEqual(await m.invoke('export:pdf-html', page, '/Users/jane/Desktop', 'Mom'), { success: false, error: 'Printing failed' });
    assert.deepEqual(m.recorder.recorded, [
      { method: 'pdf:page', params: { output_dir: '/Users/jane/Desktop' }, outcome: { ok: false, error: 'Printing failed' } },
    ]);
    assert.ok(!JSON.stringify(m.recorder.recorded).includes('Messages from the backup'));
  });

  test('the real exporter refuses a folder that doesn\'t exist, before printing anything', async () => {
    const m = await loadMain({ real: true });
    const answer = await m.invoke('export:pdf-html', '<p>x</p>', path.join(m.userData, 'not-there'), 'x');
    assert.deepEqual(answer, { success: false, error: 'Choose a folder to save the PDF in.' });
  });
});

// ── Feedback ────────────────────────────────────────────────────────────────

describe('feedback handlers', () => {
  test('pass through to the recorder and reports, coercing what the renderer sends', async () => {
    const m = await loadMain({ state: { feedbackEmail: 'me@example.com' } });
    const reports = m.fakes.reports[0];
    assert.equal(reports.version, '1.2.3');
    assert.equal(reports.site, undefined, 'a packaged build must use the real site');

    // With the computer's facts: where OpenExtract keeps its copies, and the synced-folder check.
    const environment = { appDataDir: m.userData, synced: 'function' };
    assert.deepEqual(await m.invoke('feedback:get-diagnostics', 'Backup is encrypted'), { reportedError: 'Backup is encrypted', appVersion: '1.2.3', environment });
    assert.deepEqual(await m.invoke('feedback:get-diagnostics', { not: 'a string' }), { reportedError: undefined, appVersion: '1.2.3', environment });
    assert.deepEqual(await m.invoke('feedback:send', { kind: 'bug' }), { ok: true, reference: 'OE-7' });
    await m.invoke('feedback:send', undefined);
    assert.deepEqual(reports.sent, [{ kind: 'bug' }, {}]);
    assert.equal(await m.invoke('feedback:saved-email'), 'me@example.com');
    assert.deepEqual(await m.invoke('feedback:fixed-reports'), [{ reference: 'OE-7' }]);
    await m.invoke('feedback:mark-announced', 7);
    assert.deepEqual(reports.announced, ['7']);
  });

  test('15 seconds after startup, fixed reports are announced to the window if there are any', async () => {
    const m = await loadMain();
    const timer = m.timers.find(t => t.ms === 15_000);
    assert.ok(timer, 'no delayed report check was scheduled');
    m.fakes.reports[0].due = true;
    await timer.cb();
    await flush();
    assert.deepEqual(m.window.webContents.sent.filter(([ch]) => ch === 'feedback:fixed'), [['feedback:fixed']]);

    const none = await loadMain();
    await none.timers.find(t => t.ms === 15_000).cb();
    await flush();
    assert.deepEqual(none.window.webContents.sent, []);
  });
});

describe('backup:trashOlder', () => {
  /** A main process whose engine allows one real (empty) folder, and whose person says `response`. */
  async function setUp({ response = 1, allowed = true } = {}) {
    const m = await loadMain();
    const older = freshDir('older-backup');
    const facts = dir => ({ backup_dir: dir, device_name: 'iPhone', phone_number: '', last_backup: '2024-05-06T12:00:00+00:00', encrypted: true, bytes: 5e9 });
    m.sidecar.answer = async () => allowed
      ? { allowed: true, stamp: 's', older: facts(older), newer: facts(`${older}-newer`) }
      : { allowed: false, reason: 'Not that one.' };
    m.env.dialogResults.messageBox = { response };
    m.env.hooks.trashItem = async p => fs.renameSync(p, `${p}.trashed`);
    // What the window asks for and what the engine names differ, so a mix-up would show.
    const asked = path.join(older, '..', path.basename(older), '.') + path.sep + '.';
    return { m, older, asked, run: () => m.invoke('backup:trashOlder', 'udid', asked) };
  }

  test('checks, asks in a native dialog, checks again, then moves what the engine named', async () => {
    const { m, older, asked, run } = await setUp();
    assert.notEqual(asked, older);
    assert.deepEqual(await run(), { status: 'moved' });
    const checks = m.sidecar.calls.filter(c => c.method === 'backup.check_older');
    assert.equal(checks.length, 2);
    for (const c of checks) {
      assert.deepEqual(c.params, { udid: 'udid', backup_dir: asked });
      assert.equal(c.timeoutMs, 3_600_000, 'a big backup on a slow drive takes a while to read through');
    }
    const order = m.env.calls.map(c => c[0]).filter(n => n === 'dialog.showMessageBox' || n === 'shell.trashItem');
    assert.deepEqual(order, ['dialog.showMessageBox', 'shell.trashItem']);
    assert.deepEqual(m.env.callsTo('shell.trashItem'), [[older]]);
    const [[win, options]] = m.env.callsTo('dialog.showMessageBox');
    assert.equal(win, m.window);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.equal(options.buttons[0], 'Keep it');
  });

  for (const response of [0, -1, null]) {
    test(`nothing moves when the answer is ${response}`, async () => {
      const { m, older, run } = await setUp({ response });
      assert.deepEqual(await run(), { status: 'cancelled' });
      assert.equal(m.env.callsTo('shell.trashItem').length, 0);
      assert.ok(fs.existsSync(older));
    });
  }

  test("what the engine refuses isn't asked about or moved", async () => {
    const { m, run } = await setUp({ allowed: false });
    assert.deepEqual(await run(), { status: 'refused', message: 'Not that one.' });
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
  });

  test('no window to ask in means no', async () => {
    const { m, run } = await setUp();
    m.window.destroy();
    assert.deepEqual(await run(), { status: 'cancelled' });
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
  });

  test("an engine that can't check moves nothing", async () => {
    const { m, run } = await setUp();
    m.sidecar.answer = async () => { throw new Error('Sidecar exited with code 1'); };
    assert.equal((await run()).status, 'failed');
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
    assert.equal(m.recorder.recorded.at(-1).outcome.ok, false);
  });

  test("a Trash that won't take it is reported, not worked around", async () => {
    const { m, older, run } = await setUp();
    m.env.hooks.trashItem = async () => { throw new Error('Operation was aborted'); };
    const result = await run();
    assert.equal(result.status, 'failed');
    assert.match(result.message, /still where it was/);
    assert.ok(fs.existsSync(older));
  });

  test("the app steps out of the folder first, as Windows won't move the one it's working in", async () => {
    const { m, older, run } = await setUp();
    const before = process.cwd();
    let workingIn;
    // Looked at as the move is asked for: afterwards a Mac's working folder has followed it.
    m.env.hooks.trashItem = async p => {
      workingIn = process.cwd();
      fs.renameSync(p, `${p}.trashed`);
    };
    try {
      process.chdir(older);
      assert.deepEqual(await run(), { status: 'moved' });
      const inside = path.relative(fs.realpathSync(path.dirname(older)), workingIn);
      assert.ok(!inside.startsWith(path.basename(older)), `still working in it: ${workingIn}`);
      assert.deepEqual(m.env.callsTo('shell.trashItem'), [[older]]);
    } finally {
      process.chdir(before);
    }
  });
});

describe('backup:trash', () => {
  /** A main process whose engine allows one real (empty) folder, and whose person says `response`. */
  async function setUp({ response = 1, allowed = true } = {}) {
    const m = await loadMain();
    const mine = freshDir('a-backup');
    const facts = { backup_dir: mine, device_name: 'iPhone', phone_number: '', last_backup: '2024-05-06T12:00:00+00:00', encrypted: true, bytes: 5e9, unfinished: false };
    m.sidecar.answer = async method => {
      if (method === 'backup.release_folder') return { closed: 0 };
      if (method === 'backup.check_trash') {
        return allowed ? { allowed: true, stamp: 's', backup: facts, others: [], more_others: 0 } : { allowed: false, reason: 'Not that one.' };
      }
      return { answered: method };
    };
    m.env.dialogResults.messageBox = { response };
    m.env.hooks.trashItem = async p => fs.renameSync(p, `${p}.trashed`);
    // What the window asks for and what the engine names differ, so a mix-up would show.
    const asked = path.join(mine, '..', path.basename(mine), '.') + path.sep + '.';
    return { m, mine, asked, run: () => m.invoke('backup:trash', asked) };
  }

  test('checks, asks in a native dialog, checks again, lets go, then moves what the engine named', async () => {
    const { m, mine, asked, run } = await setUp();
    assert.deepEqual(await run(), { status: 'moved' });
    const engine = m.sidecar.calls.map(c => c.method).filter(n => n.startsWith('backup.'));
    assert.deepEqual(engine, ['backup.check_trash', 'backup.check_trash', 'backup.release_folder']);
    for (const c of m.sidecar.calls.filter(c => c.method === 'backup.check_trash')) {
      assert.deepEqual(c.params, { backup_dir: asked });
      assert.equal(c.timeoutMs, 3_600_000);
    }
    assert.deepEqual(m.sidecar.calls.find(c => c.method === 'backup.release_folder').params, { backup_dir: mine });
    assert.deepEqual(m.env.callsTo('shell.trashItem'), [[mine]]);
    const [[win, options]] = m.env.callsTo('dialog.showMessageBox');
    assert.equal(win, m.window);
    assert.equal(options.buttons[0], 'Keep it');
    assert.equal(options.defaultId, 0);
    assert.match(options.detail, /only copy/);
    assert.ok(!fs.existsSync(mine));
  });

  test("the question names the iPhone's nickname, as the list does", async () => {
    const { m, asked, run } = await setUp({ response: 0 });
    await m.invoke('add-session', { id: '00008030-001A', type: 'device', name: 'iPhone', backupDir: asked, lastOpened: '2026-01-01T00:00:00Z' });
    await m.invoke('nicknames:set', '00008030-001A', 'Front desk');
    await run();
    const [[, options]] = m.env.callsTo('dialog.showMessageBox');
    assert.match(options.message, /^Move the backup of Front desk \(iPhone\) from /);
    assert.match(options.detail, /This backup: Front desk \(iPhone\), /);
  });

  test('a no moves nothing, and nothing is let go', async () => {
    const { m, mine, run } = await setUp({ response: 0 });
    assert.deepEqual(await run(), { status: 'cancelled' });
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
    assert.ok(!m.sidecar.calls.some(c => c.method === 'backup.release_folder'));
    assert.ok(fs.existsSync(mine));
  });

  test("what the engine refuses isn't asked about or moved", async () => {
    const { m, run } = await setUp({ allowed: false });
    assert.deepEqual(await run(), { status: 'refused', message: 'Not that one.' });
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
  });

  test("an engine that can't check moves nothing", async () => {
    const { m, run } = await setUp();
    m.sidecar.answer = async () => { throw new Error('Sidecar exited with code 1'); };
    assert.equal((await run()).status, 'failed');
    assert.equal(m.env.callsTo('shell.trashItem').length, 0);
    assert.equal(m.recorder.recorded.at(-1).outcome.ok, false);
  });

  test('refused while a backup is being made, and allowed again once it has ended', async () => {
    const { m, mine, run } = await setUp();
    let finish;
    const answer = m.sidecar.answer;
    m.sidecar.answer = async (method, params, t) => method === 'backup.start'
      ? new Promise(resolve => { finish = () => resolve({ success: true }); })
      : answer(method, params, t);
    const making = m.invoke('sidecar:call', 'backup.start', { udid: 'u', output_dir: '/x' });
    await new Promise(resolve => setImmediate(resolve));
    const result = await run();
    assert.equal(result.status, 'refused');
    assert.match(result.message, /making a backup/);
    assert.ok(fs.existsSync(mine));
    finish();
    await making;
    assert.deepEqual(await run(), { status: 'moved' });
  });

  test("a Trash that won't take it is reported, not worked around", async () => {
    const { m, mine, run } = await setUp();
    m.env.hooks.trashItem = async () => { throw new Error('Operation was aborted'); };
    const result = await run();
    assert.equal(result.status, 'failed');
    assert.match(result.message, /still where it was/);
    assert.ok(fs.existsSync(mine));
  });
});

// ── The activity log and errors in the app itself ───────────────────────────

describe('activity log', () => {
  const PRIVATE = ['Jane Appleseed', '/Users/jane', 'divorce lawyer', "Jane's iPhone"];
  const logFile = m => path.join(m.userData, 'activity-log.jsonl');

  test('notes the app opening, screens the window names, and engine calls, with no content', async () => {
    const m = await loadMain();
    m.sidecar.answer = async method => (method === 'export_conversations'
      ? { exported: 2, output_dir: '/Users/jane/Desktop' }
      : [{ text: 'Meet me' }]);
    m.env.sendFromWindow('activity:screen', 'messages');
    m.env.sendFromWindow('activity:screen', 'Jane Appleseed');
    m.env.sendFromWindow('activity:screen', { screen: 'photos' });
    await m.invoke('sidecar:call', 'search_messages', { query: 'divorce lawyer' });
    await m.invoke('sidecar:call', 'export_conversations', {
      chat_ids: [4, 5], conversation_names: { 4: 'Jane Appleseed' }, format: 'pdf', output_dir: '/Users/jane/Desktop',
    });
    const raw = fs.readFileSync(logFile(m), 'utf-8');
    for (const p of PRIVATE) assert.ok(!raw.includes(p), `${p} got into the log`);
    const events = raw.trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(events.map(e => e.e), ['app.started', 'screen', 'search', 'saved']);
    assert.equal(events[0].version, '1.2.3');
    assert.equal(events[1].screen, 'messages');
    assert.deepEqual(events[3].n, { selected: 2, saved: 2 });

    const state = await m.invoke('activity:get');
    assert.equal(state.enabled, true);
    assert.equal(state.entries, 4);
    assert.equal(state.all.at(-1).text, 'Saved 2 conversations as a PDF');
    assert.equal(state.recent.at(-2).text, 'Searched Messages and found 1');
    assert.deepEqual(state.summary, { days: 1, lines: ['Looked at Messages', 'Searched', 'Saved conversations as a PDF', 'Saved 2 things in all'] });
    for (const p of PRIVATE) assert.ok(!JSON.stringify(state).includes(p));
  });

  test('the engine call\'s time reaches the report\'s recorder', async () => {
    const m = await loadMain();
    await m.invoke('sidecar:call', 'list_calls', {});
    assert.equal(typeof m.recorder.times.at(-1), 'number');
  });

  test('saves the window writes itself are noted by format only', async () => {
    const m = await loadMain();
    await m.invoke('fs:writeNewFile', m.userData, 'Jane Appleseed', 'vcf', 'BEGIN:VCARD');
    const raw = fs.readFileSync(logFile(m), 'utf-8');
    assert.ok(!raw.includes('Jane'));
    assert.match(raw, /"e":"saved","kind":"file","format":"vcf"/);
  });

  test('turning it off clears it and stops it; Clear empties it', async () => {
    const m = await loadMain();
    m.env.sendFromWindow('activity:screen', 'photos');
    await m.invoke('activity:set-enabled', false);
    assert.equal(m.readState().activityLogOn, false);
    assert.ok(!fs.existsSync(logFile(m)));
    m.env.sendFromWindow('activity:screen', 'photos');
    await m.invoke('sidecar:call', 'list_calls', {});
    assert.ok(!fs.existsSync(logFile(m)));
    assert.equal((await m.invoke('activity:get')).enabled, false);

    await m.invoke('activity:set-enabled', true);
    m.env.sendFromWindow('activity:screen', 'photos');
    assert.equal((await m.invoke('activity:get')).entries, 1);
    await m.invoke('activity:clear');
    assert.equal((await m.invoke('activity:get')).entries, 0);
  });

  test('stays off after a restart when turned off', async () => {
    const m = await loadMain({ state: { activityLogOn: false } });
    assert.ok(!fs.existsSync(logFile(m)), 'not even the app opening');
  });
});

// On Linux the desktop shows the pickers (xdg-desktop-portal), and one that can't answers
// "cancelled" with nothing on screen (OE-308). One that opens takes the window's focus.
describe('a Linux picker that never opened', () => {
  const cancelled = { canceled: true, filePaths: [], filePath: '' };
  const linux = fn => asPlatform('linux', fn);

  /** Invokes `channel` with the picker answering `result`, after the window blurs if `blur`. */
  async function pick(m, channel, arg, { blur = false, result = cancelled } = {}) {
    let answer;
    const pending = new Promise(resolve => { answer = resolve; });
    m.env.dialogResults.open = pending;
    m.env.dialogResults.save = pending;
    const picking = m.invoke(channel, arg);
    await new Promise(resolve => setImmediate(resolve));
    if (blur) m.window.emit('blur');
    answer(result);
    return picking;
  }

  test('a cancel while the window kept the focus is logged and explained, and still a cancel', async () => {
    const m = await loadMain();
    m.window.focused = true;
    const asked = [['dialog:selectFolder', undefined, 'a folder'], ['dialog:saveFolder', undefined, 'a folder'],
      ['dialog:saveFile', { title: 'Save notes' }, 'where to save']];
    for (const [channel, arg] of asked) assert.equal(await linux(() => pick(m, channel, arg)), null, channel);

    assert.deepEqual(m.recorder.appErrors, asked.map(([, , what]) =>
      ['picker', `The window for choosing ${what} didn't open: the desktop's file chooser answered without showing it.`]));
    const boxes = m.env.callsTo('dialog.showMessageBox');
    assert.deepEqual(boxes.map(([, box]) => box.message), asked.map(([, , what]) => `The window for choosing ${what} didn't open.`));
    const [win, box] = boxes[0];
    assert.equal(win, m.window, 'message not attached to the window');
    assert.equal(box.type, 'warning');
    assert.match(box.detail, /file chooser service isn't set up/);
    assert.deepEqual(box.buttons, ['Show how to fix it', 'Close']);
    assert.equal(box.defaultId, 0);
    assert.equal(box.cancelId, 1);
    // The stub's message box answers 0, "Show how to fix it": the fix on the fixes page.
    assert.deepEqual(m.env.callsTo('shell.openExternal').map(([u]) => u),
      asked.map(() => 'https://www.openextract.app/fixes#linux-file-chooser-does-not-open'));
    const activity = fs.readFileSync(path.join(m.userData, 'activity-log.jsonl'), 'utf-8');
    assert.match(activity, /"e":"app.error","where":"picker"/);
  });

  test('Close on the explanation opens nothing', async () => {
    const m = await loadMain();
    m.window.focused = true;
    m.env.dialogResults.messageBox = { response: 1 };
    assert.equal(await linux(() => pick(m, 'dialog:selectFolder')), null);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 1);
    assert.deepEqual(m.env.callsTo('shell.openExternal'), []);
  });

  test('a chooser that took the focus, a choice, an unfocused window, and macOS and Windows say nothing', async () => {
    const m = await loadMain();
    m.window.focused = true;
    assert.equal(await linux(() => pick(m, 'dialog:selectFolder', undefined, { blur: true })), null);
    assert.equal(await linux(() => pick(m, 'dialog:saveFile', { title: 'Save notes' }, { blur: true })), null);
    const folder = path.join(m.userData, 'Backup');
    assert.equal(await linux(() => pick(m, 'dialog:selectFolder', undefined, { result: { canceled: false, filePaths: [folder] } })), folder);
    for (const platform of ['darwin', 'win32']) {
      assert.equal(await asPlatform(platform, () => pick(m, 'dialog:selectFolder')), null, platform);
    }
    m.window.focused = false;
    assert.equal(await linux(() => pick(m, 'dialog:selectFolder')), null);
    assert.deepEqual(m.recorder.appErrors ?? [], []);
    assert.equal(m.env.callsTo('dialog.showMessageBox').length, 0);
    assert.equal(m.window.listenerCount('blur'), 0, 'the picker\'s blur listener is left behind');
  });
});

describe('the window\'s own buttons', () => {
  test('a photo viewer hides the Mac\'s close, minimise and zoom buttons while it\'s open; a page that loads again shows them', async () => {
    const m = await loadMain();
    await asPlatform('darwin', () => {
      m.env.sendFromWindow('window:buttons', false);
      m.env.sendFromWindow('window:buttons', true);
      m.env.sendFromWindow('window:buttons', false);
      m.window.webContents.emit('did-finish-load');
    });
    assert.deepEqual(m.window.windowButtons, [false, true, false, true]);
  });

  test('on Windows and Linux the buttons are outside the app: nothing changes', async () => {
    const m = await loadMain();
    for (const platform of ['win32', 'linux']) {
      await asPlatform(platform, () => {
        m.env.sendFromWindow('window:buttons', false);
        m.window.webContents.emit('did-finish-load');
      });
    }
    assert.equal(m.window.windowButtons, undefined);
  });
});

describe('errors in the app itself', () => {
  test('an error in the window goes to the log, the report\'s recorder and the activity log', async () => {
    const m = await loadMain();
    m.env.sendFromWindow('app:window-error', 'TypeError: x is undefined\n    at Photos');
    m.env.sendFromWindow('app:window-error', { not: 'text' });
    assert.deepEqual(m.recorder.appErrors, [['window', 'TypeError: x is undefined\n    at Photos']]);
    const log = fs.readFileSync(path.join(m.userData, 'python_log.txt'), 'utf-8');
    assert.match(log, /^\[\d\d:\d\d:\d\d\] \[APP ERROR\] window: TypeError: x is undefined at Photos$/m);
    const activity = fs.readFileSync(path.join(m.userData, 'activity-log.jsonl'), 'utf-8');
    assert.match(activity, /"e":"app.error","where":"window"/);
    assert.ok(!activity.includes('TypeError'), 'the error itself stays out of the activity log');
  });

  test('the main window\'s page crashing is "window-gone"; a clean exit is nothing', async () => {
    const m = await loadMain();
    m.env.electron.app.emit('render-process-gone', {}, m.window.webContents, { reason: 'clean-exit', exitCode: 0 });
    m.env.electron.app.emit('render-process-gone', {}, m.window.webContents, { reason: 'crashed', exitCode: 5 });
    m.env.electron.app.emit('render-process-gone', {}, { other: true }, { reason: 'oom', exitCode: 9 });
    m.env.electron.app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 1 });
    m.env.electron.app.emit('child-process-gone', {}, { type: 'Utility', reason: 'killed', exitCode: 1 });
    assert.deepEqual(m.recorder.appErrors, [
      ['window-gone', 'crashed (code 5)'],
      ['child-gone', 'oom (code 9)'],
      ['child-gone', 'GPU crashed (code 1)'],
    ]);
  });

  test('a window that goes while a file picker is open says so, and for how long (OE-287, OE-311)', async () => {
    const m = await loadMain();
    for (const [channel, arg] of [['dialog:saveFolder'], ['dialog:selectFolder'], ['dialog:saveFile', { title: 'Save notes' }]]) {
      let answer;
      const pending = new Promise(resolve => { answer = resolve; });
      m.env.dialogResults.open = pending;
      m.env.dialogResults.save = pending;
      const picking = m.invoke(channel, arg);
      await new Promise(resolve => setImmediate(resolve));
      m.env.electron.app.emit('render-process-gone', {}, m.window.webContents, { reason: 'killed', exitCode: 1 });
      m.window.emit('unresponsive');
      answer({ canceled: true, filePaths: [], filePath: '' });
      assert.equal(await picking, null, channel);
    }
    m.env.electron.app.emit('render-process-gone', {}, m.window.webContents, { reason: 'crashed', exitCode: 5 });
    m.window.emit('unresponsive');
    const during = ['window-gone', 'killed (code 1), while a file picker was open (for 0 s)'];
    const hung = ['not-responding', 'The window stopped responding, while a file picker was open (for 0 s).'];
    assert.deepEqual(m.recorder.appErrors, [
      during, hung, during, hung, during, hung,
      ['window-gone', 'crashed (code 5)'],
      ['not-responding', 'The window stopped responding.'],
    ]);
  });

  test('says what stopped the time before, as the recorder found it', async () => {
    const m = await loadMain();
    assert.equal(await m.invoke('feedback:last-time-crashed'), null);
  });
});
