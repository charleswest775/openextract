export {};
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, protocol, net, session, clipboard, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
import { PythonSidecar } from './sidecar';
import { initUpdater } from './updater';
import { exportHtmlToPdf, exportMessagesPdf, PdfExportMethod, removeStaleStagingDirs, type PdfStep } from './pdfExport';
import { replaceFile, safeBaseName, writeNewFile } from './newFile';
import { FeedbackRecorder, appErrorLine } from './feedback';
import { ActivityLog, activityItems, describeCall, everythingSaved, summarizeActivity, SCREENS, FORMATS, KEEP_DAYS, type CallOutcome } from './activityLog';
import { FeedbackReports, fixesUpTo } from './feedbackReports';
import { installFolderFor, installFolderWarning, isInsideFolder, resolveReal } from './installFolder';
import { syncedFolderAt, withSyncedFolderNote } from './syncedFolder';
import { CHECK_OLDER_TIMEOUT_MS, takeMoveLock, trashBackup, trashOlderBackup } from './olderBackups';
import { isBusinessAnswer, recordSave, shouldAskBusiness } from './businessUse';
import { listedSessions, withSession, withoutSession } from './recentBackups';
import { nicknameKey, readNicknames, withNickname } from './nicknames';
import { SlowReads } from './slowReads';
import { freeBytesAt, lastBackupFolder, suggestedBackupFolder } from './backupPlace';
import { aiIndexUrl, bundledAddon } from './aiAddon';
import { registerAskAi } from './askAi';
// ── Media in the window (videos, posters): only from the engine's copy folders ──
const os = require('os');
const { nativeImage } = require('electron');
import { showSaved } from './showSaved';
import { EverythingFolders } from './everything';
import { handleLocalMedia, mediaThumbnail } from './localMedia';
import { AskRunner, type AskBackup } from './ask';

// OpenExtract Ask Preview: a test build with Ask (questions about the open backup, answered by
// Claude through openextract.app), installed beside the regular app. It has its own name (so its own
// settings folder) and never updates itself to the regular app. The packaged build carries the flag
// in its package.json (electron-builder extraMetadata).
const ASK_PREVIEW: boolean = (() => {
  if (process.env.OPENEXTRACT_ASK_PREVIEW === '1') return true;
  try {
    return require('../package.json').openextractFlavor === 'ask-preview';
  } catch {
    return false;
  }
})();

// What electron-builder wrote into the packaged app's package.json
const packagedInfo: any = (() => {
  try {
    return require('../package.json');
  } catch {
    return null;
  }
})();

// Extensions that start a program or script when opened, on Windows, macOS or Linux.
// shell:openPath refuses these: it opens media and documents from a backup, and a
// file someone sent over WhatsApp can be named anything.
const CODE_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.scr', '.pif', '.msi', '.msp', '.mst', '.cpl', '.msc', '.jar',
  '.ps1', '.psm1', '.ps1xml', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.wsc', '.hta', '.chm',
  '.lnk', '.url', '.reg', '.inf', '.scf', '.application', '.appref-ms', '.gadget', '.xbap',
  '.settingcontent-ms', '.library-ms', '.diagcab', '.iso', '.img', '.vhd', '.vhdx',
  '.py', '.pyw', '.pyc', '.pl', '.rb', '.php',
  '.app', '.command', '.terminal', '.tool', '.pkg', '.mpkg', '.dmg', '.workflow', '.action',
  '.scpt', '.scptd', '.applescript', '.webloc', '.inetloc', '.fileloc', '.definition',
  '.sh', '.bash', '.zsh', '.csh', '.ksh', '.desktop', '.run', '.appimage', '.bin',
]);

/** Whether opening this path would run a program (Windows ignores trailing dots and spaces). */
export function runsCode(filePath: unknown): boolean {
  if (typeof filePath !== 'string' || !filePath) return true;
  return CODE_EXTENSIONS.has(path.extname(filePath.replace(/[. ]+$/, '')).toLowerCase());
}

/**
 * Whether the file's name says what kind of file it is. A name with no extension
 * doesn't, so the computer can't pick an app for it, and macOS runs such a file when
 * it is marked executable, as every file on an exFAT or NTFS drive is: a video opened
 * straight from a backup's folder, where files have no extension, started Terminal (#297).
 */
export function hasFileType(filePath: string): boolean {
  return path.extname(filePath.replace(/[. ]+$/, '')) !== '';
}

let mainWindow: any = null;
let sidecar: any = null;
let ask: AskRunner | null = null;
// Each backup opened in this run, by its ID and by its folder, with the password it was opened
// with, for Ask: kept in memory only, never logged or written anywhere.
const askBackups = new Map<string, AskBackup>();

const isDev = !app.isPackaged;
// The end-to-end tests (scripts/e2e) run an unpackaged build with the renderer from dist/,
// as packaged builds load it, and the engine from python/. Development builds only.
const isE2E = isDev && process.env.OPENEXTRACT_E2E === '1';
// The tests can also run with the window never shown (run.mjs --background), so a run on
// someone's Mac doesn't take the screen and keyboard from what they're doing. Showing a
// window is what brings the app to the front on macOS, even showInactive(). A window that
// was never shown still renders (paintWhenInitiallyHidden), so the tests and screenshots work.
const e2eHidden = isE2E && process.env.OPENEXTRACT_E2E_HIDDEN === '1';
// Ask "Keep OpenExtract up to date?" as an installed build does (updater.ts), for the suite about it.
const e2eAsksAboutUpdates = isE2E && process.env.OPENEXTRACT_E2E_UPDATES === '1';

app.setName(ASK_PREVIEW ? 'OpenExtract Ask Preview' : 'OpenExtract');

// Register custom scheme before app is ready — required for streaming/range requests
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

// ── Simple JSON file store (CJS-compatible replacement for electron-store) ──

class JsonStore {
  private filePath: string;
  private data: Record<string, any>;

  constructor(defaults: Record<string, any>) {
    // app.getPath('userData') is only available after app.whenReady(),
    // but we can resolve it lazily on first access.
    this.filePath = '';
    this.data = { ...defaults };
  }

  private ensureLoaded() {
    if (!this.filePath) {
      this.filePath = path.join(app.getPath('userData'), 'openextract-state.json');
      try {
        if (fs.existsSync(this.filePath)) {
          const raw = fs.readFileSync(this.filePath, 'utf-8');
          const saved = JSON.parse(raw);
          this.data = { ...this.data, ...saved };
        }
      } catch {
        // Corrupted file — use defaults
      }
    }
  }

  get(key: string, fallback?: any): any {
    this.ensureLoaded();
    return key in this.data ? this.data[key] : fallback;
  }

  set(key: string, value: any) {
    this.ensureLoaded();
    this.data[key] = value;
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.error('Failed to write app state:', err);
    }
  }
}

const store = new JsonStore({
  firstLaunchCompleted: false,
  // Settings > Text size: 'default', 'large' or 'larger'
  textSize: 'default',
  sessions: [],
  // Nicknames for iPhones, by iPhone ID (nicknames.ts). Apart from sessions, which keeps only 20.
  nicknames: {},
  stats: { totalExports: 0 },
  // null until the user answers the "check for updates automatically?" question.
  updatesAutoCheck: null,
  // When "Not now" was picked on that question: the time (ms) from which a save asks it again.
  updatesAskAfter: 0,
  // True once the "Pay it forward" card has introduced Charles (the first export). Later
  // exports get the shorter ask. It replaced `thanksCardShown` (the older "Say thanks"
  // card), so people who saw that one get the introduction once too.
  payIntroShown: false,
  // True once the person says they paid ("I've paid" / "Already paid? Stop asking"). The app
  // can't see payments, so this is on trust; it stops the asks after exports for good.
  paidItForward: false,
  // True once the user picks "Don't ask again" on the "Did this export come out right?" card.
  exportCheckOptOut: false,
  // True once a thank-you was sent from the feedback form; the ask then drops its Say thanks button.
  thanksSent: false,
  // When the share buttons last showed (ms), on the card after a save or the thank-you screen:
  // the card comes at most once a month. 0 = never. What was clicked isn't kept.
  shareShownAt: 0,
  // True once the user picks "Don't show this again" on that card.
  shareCardOptOut: false,
  // "Using it for paid work?" (businessUse.ts): hashed iPhone IDs → when something was last
  // saved from each, for the past year only; whether the question has shown (it shows once);
  // and the answer, 'work' or 'personal' (null if the card was closed without one).
  devicesSaved: {},
  businessAskShown: false,
  businessUse: null,
  // Feedback reports sent from this computer (reference, random lookup code, status),
  // the email last typed into the form, and when their status was last checked.
  feedbackReports: [],
  feedbackEmail: '',
  feedbackLastCheck: 0,
  // Settings > Activity on this computer: keep the list of what was done in the app
  // (activityLog.ts). It never leaves the computer unless the person includes it in a
  // report or a thank-you, after seeing it.
  activityLogOn: true,
});

// ── Errors in OpenExtract itself ─────────────────────────────────────────
// The main process, the window and Chromium's helpers can fail without the engine knowing.
// Each goes in the engine log as an "[APP ERROR] …" line, so a report can show it even after
// a crash (feedback.ts), in the report's list of recent errors, and in the activity log as
// a bare "OpenExtract hit an error". Set once the log is ready (app.whenReady below).
let appErrorSink: ((where: string, message: string) => void) | null = null;
// When the folder or file picker now open was opened (runPicker), so a crash then says so.
let pickerOpenedAt: number | null = null;
function logAppError(where: string, message: string) {
  try {
    appErrorSink?.(where, message);
  } catch {
    // Reporting an error must never cause another.
  }
}
// The process-wide listeners go on once, and reach whichever main.ts loaded last (the tests
// load it many times in one process).
const ERROR_HOOK = Symbol.for('openextract.appErrors');
(globalThis as any)[ERROR_HOOK] = logAppError;
if (!(process as any)[ERROR_HOOK]) {
  (process as any)[ERROR_HOOK] = true;
  const hook = (where: string, e: any) => (globalThis as any)[ERROR_HOOK]?.(where, e?.stack || String(e));
  // "Monitor" sees an uncaught exception without changing what happens next (Electron's own dialog).
  process.on('uncaughtExceptionMonitor', (err: any) => hook('main', err));
  process.on('unhandledRejection', (reason: any) => {
    console.error('Unhandled promise rejection:', reason);
    hook('promise', reason);
  });
}

// Asks about open feedback reports this long after startup, if a check is due.
const FEEDBACK_CHECK_DELAY_MS = 15_000;

// "Know someone who needs this?" waits this long before it shows again.
const SHARE_CARD_GAP_MS = 30 * 24 * 60 * 60 * 1000;

// The export check shows at most once per run, and never on the same export as the ask.
let exportCheckShownThisRun = false;
// An ask was dismissed (the card's × or Say thanks) or the Save window's price step was shown:
// no more asks until the app is opened again, the introduction card included.
let askSnoozedThisRun = false;
// The iPhone whose backup is open (its ID from the last open_backup that opened), so a save
// can be counted against it for "Using it for paid work?".
let openDeviceId: string | null = null;

// Settings > Text size scales the whole window, so layouts keep their proportions.
const TEXT_SIZE_ZOOM: Record<string, number> = { default: 1, large: 1.15, larger: 1.3 };

// Own keys only: `in` would also accept "toString", "__proto__" and the rest of Object.prototype.
const isTextSize = (size: unknown): size is string =>
  typeof size === 'string' && Object.prototype.hasOwnProperty.call(TEXT_SIZE_ZOOM, size);

function applyTextSize() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const size = store.get('textSize', 'default');
  mainWindow.webContents.setZoomFactor(isTextSize(size) ? TEXT_SIZE_ZOOM[size] : 1);
}

// macOS needs an app menu for Cmd+C, Cmd+V, Cmd+Q and friends to work, even in text fields.
// Windows and Linux keep no menu bar; their editing shortcuts don't depend on one.
/**
 * Shows or hides the Mac's close, minimise and zoom buttons. With the app's own title bar they
 * sit inside the window's content, so over a photo viewer they looked like the viewer's own
 * close: a click on the red one closed the window, and the backup with it. The viewer hides them
 * while it's open (window:buttons, MediaAttachment.tsx) and has its own Close where they were.
 */
function setWindowButtons(visible: boolean) {
  if (process.platform !== 'darwin' || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setWindowButtonVisibility(visible);
}

function macMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(isDev ? [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(isMac ? macMenu() : null);

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 800,
    minHeight: 600,
    title: `OpenExtract v${app.getVersion()}`,
    backgroundColor: '#fbf6f1',
    show: !e2eHidden,
    // On macOS the real traffic lights sit inside the app's 52px header row
    // (see .titlebar in index.css); elsewhere the native frame stays.
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Chromium's spell checker downloads dictionaries from Google on Windows
      // and Linux. The app promises no network calls beyond update checks.
      spellcheck: false,
    },
  });

  mainWindow.on('page-title-updated', (e: any) => e.preventDefault());
  mainWindow.on('unresponsive', () => logAppError('not-responding', `The window stopped responding${duringPicker()}.`));

  mainWindow.webContents.on('did-finish-load', applyTextSize);
  // A page that loads again with a photo open (a crash, or a reload in development) gets the
  // window's buttons back (see window:buttons)
  mainWindow.webContents.on('did-finish-load', () => setWindowButtons(true));

  if (isDev && !isE2E) {
    mainWindow.loadURL('http://127.0.0.1:5179');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function findVenvPython(): string {
  const rel = process.platform === 'win32'
    ? path.join('.venv', 'Scripts', 'python.exe')
    : path.join('.venv', 'bin', 'python');
  let dir = path.resolve(__dirname, '..');
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.platform === 'win32' ? 'python.exe' : 'python3';
}

function getPythonPath(): string {
  if (isDev) {
    return process.env.OPENEXTRACT_PYTHON || findVenvPython();
  }
  const resourcePath = (process as any).resourcesPath || '';
  const binaryName = process.platform === 'win32' ? 'openextract-engine.exe' : 'openextract-engine';
  return path.join(resourcePath, 'python', binaryName);
}

function getPythonArgs(): string[] {
  if (isDev) {
    return [path.join(__dirname, '..', 'python', 'main.py'), ...(isE2E ? [] : ['--debug'])];
  }
  return [];
}

// ── Never saving inside the program folder ──────────────────────────────────
// Every update deletes the folder OpenExtract is installed in, and anything saved
// inside it (installFolder.ts has the details). Development builds run from the
// repo and electron's own folder, which no update touches, so they're not checked.

function insideInstallFolder(chosen: string): boolean {
  if (isDev) return false;
  try {
    const installFolder = resolveReal(installFolderFor(app.getPath('exe')));
    return isInsideFolder(resolveReal(chosen), installFolder);
  } catch {
    return false; // can't tell where we're installed: don't stand in the way of a save
  }
}

/**
 * The temp folders the engine's copies are in (python/app_copies.py uses Python's
 * tempfile.gettempdir(), which follows the same TMPDIR / TEMP as these).
 */
function mediaFolders(): string[] {
  const folders = [os.tmpdir()];
  try {
    folders.push(app.getPath('temp'));
  } catch {
    // os.tmpdir() alone
  }
  return folders;
}

function documentsFolder(): string | undefined {
  try {
    return app.getPath('documents');
  } catch {
    return undefined;
  }
}

// ── Folder and file pickers ─────────────────────────────────────────────
// The pickers are the system's own. On Linux the desktop shows them for the app, through its
// file chooser service (xdg-desktop-portal), or GTK's own where there's no service. A service
// that can't show one answers "cancelled" without anything appearing, and Electron passes that
// on, so the button seemed to do nothing and nothing was logged (in-app report OE-308). GNOME's
// chooser outside GNOME does that: it needs GNOME's own compositor, so it fails under others,
// such as Hyprland, Sway or niri. A chooser that opens takes the focus from the window within
// a second or two (tested with GNOME's, KDE's and GTK's), and closing one needs a click or a
// key in it, so on Linux a cancel from a window that had the focus and never lost it means the
// chooser never opened.

/** ", while a file picker was open (for 95 s)" while one is, for an error logged then. */
function duringPicker(): string {
  if (pickerOpenedAt === null) return '';
  return `, while a file picker was open (for ${Math.round((Date.now() - pickerOpenedAt) / 1000)} s)`;
}

/**
 * Opens a picker with `open`, noting that one is open. On Linux, a cancel from a chooser that
 * never appeared is logged and explained (see above), and still returned as a cancel.
 * `what` is what was being chosen: "a folder" or "where to save".
 */
async function runPicker(what: string, open: () => Promise<any>): Promise<any> {
  const win = mainWindow;
  const watch = process.platform === 'linux' && !!win && !win.isDestroyed() && win.isFocused();
  let leftWindow = false;
  const onBlur = () => { leftWindow = true; };
  if (watch) win.on('blur', onBlur);
  pickerOpenedAt = Date.now();
  let result: any;
  try {
    result = await open();
  } finally {
    pickerOpenedAt = null;
    if (watch) win.removeListener('blur', onBlur);
  }
  if (watch && result.canceled && !leftWindow) await chooserDidNotOpen(what);
  return result;
}

// The fix for it on the fixes page: its entry in website/static/api/_lib/known-fixes.js.
const LINUX_CHOOSER_FIX = 'https://www.openextract.app/fixes#linux-file-chooser-does-not-open';

async function chooserDidNotOpen(what: string) {
  logAppError('picker', `The window for choosing ${what} didn't open: the desktop's file chooser answered without showing it.`);
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    message: `The window for choosing ${what} didn't open.`,
    detail: 'On Linux, your desktop shows this window for OpenExtract, and this time it stopped before showing it. '
      + "That usually means the desktop's file chooser service isn't set up to work there. The fixes page says how to set it up.",
    buttons: ['Show how to fix it', 'Close'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) shell.openExternal(LINUX_CHOOSER_FIX).catch(() => {});
}

/**
 * Runs a folder or file picker until the choice is outside the program folder.
 * A choice inside it gets a short explanation, then the picker again, opened at
 * `retryIn(choice)` so the same click doesn't land in the same place. Null when
 * the user cancels either one.
 */
async function pickOutsideInstallFolder(
  pick: (retryIn?: string) => Promise<string | null | undefined>,
  retryIn: (chosen: string) => string | undefined,
): Promise<string | null> {
  let startIn: string | undefined;
  for (;;) {
    const chosen = await pick(startIn);
    if (!chosen) return null;
    if (!insideInstallFolder(chosen)) return chosen;
    const { message, detail } = installFolderWarning();
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      message,
      detail,
      buttons: ['Choose another folder', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return null;
    startIn = retryIn(chosen);
  }
}

// ── Keeping the computer awake during a backup or a save ────────────────────
// A big backup runs for hours while nobody touches the computer. Windows 11 laptops
// sleep after 3 minutes idle on battery and 5 plugged in, Macs on battery soon after
// the display sleeps, and a sleeping computer drops the iPhone partway (OE-29, OE-31).
// Copying data doesn't count as activity, so ask the OS to stay awake for the whole
// backup. On Windows that has to keep the screen on: 'prevent-app-suspension' becomes
// PowerRequestExecutionRequired there, which doesn't stop a Modern Standby laptop
// sleeping (on battery Windows drops such requests 5 minutes after the sleep timeout,
// per PowerSetRequest's docs), while a display request does. On macOS
// 'prevent-app-suspension' is an IOPM assertion against idle system sleep, so the
// screen may turn off there. Closing a laptop's lid sleeps it anyway, so a sleep is
// noted in the engine log and the error then says what happened. A save out of a backup is the
// same: a whole phone's photos to a slow drive take hours, and a sleep can drop that drive.
const BACKUP_WAKE_LOCK = process.platform === 'win32' ? 'prevent-display-sleep' : 'prevent-app-suspension';

function appendLog(logPath: string, line: string) {
  try {
    fs.appendFileSync(logPath, `[${new Date().toTimeString().slice(0, 8)}] ${line}\n`);
  } catch {
    // The log is for reports; a backup never fails over it.
  }
}

function keepAwakeDuring(method: string, logPath: string) {
  let blocker: number | null = null;
  try {
    blocker = powerSaveBlocker.start(BACKUP_WAKE_LOCK);
  } catch (err) {
    appendLog(logPath, `[Electron] couldn't keep the computer awake for ${method}: ${err}`);
  }
  let slept = false;
  const onSuspend = () => {
    slept = true;
    sidecar?.sleeping?.(true);
    appendLog(logPath, `[Electron] the computer went to sleep during ${method}`);
  };
  const onResume = () => {
    sidecar?.sleeping?.(false);
    appendLog(logPath, `[Electron] the computer woke up during ${method}`);
  };
  powerMonitor.on('suspend', onSuspend);
  powerMonitor.on('resume', onResume);
  return {
    slept: () => slept,
    stop() {
      powerMonitor.removeListener('suspend', onSuspend);
      powerMonitor.removeListener('resume', onResume);
      if (slept) sidecar?.sleeping?.(false); // in case it never heard that it woke
      if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    },
  };
}

// The errors a sleep causes: the iPhone gone (DEVICE_DISCONNECTED), the connection
// dropped, an encrypted backup's drop read as a passcode prompt, or the time limit
// running out while asleep (python/device_backup.py, electron/sidecar.ts).
const LOST_CONNECTION = /^(DEVICE_DISCONNECTED|PASSCODE_REQUIRED):|connection to your iPhone|Sidecar call timed out/;
// DEVICE_DISCONNECTED is a step for the user, not a bug (src/components/backup/BackupFlow.tsx).
const COMPUTER_SLEPT =
  'DEVICE_DISCONNECTED: Your computer went to sleep during the backup, which disconnects the iPhone. ' +
  'Keep the computer plugged in with its lid open until the backup finishes, then click Retry.';
// The engine adds this when the folder had an earlier backup, which a failed try doesn't touch
// (EARLIER_UNCHANGED in python/device_backup.py). It's as true when the computer slept.
const EARLIER_UNCHANGED = "The backup that was already in that folder hasn't been changed.";
// How long the app waits for a search for iPhones (backup.list_devices; see the sidecar:call
// handler). python/tests/test_fake_iphone_search.py checks the engine's own limits fit inside it.
const LIST_DEVICES_TIMEOUT_MS = 90_000;

// How many of the latest activity log entries a feedback report offers to include.
const RECENT_IN_REPORT = 40;

/** A saved file's extension as one of the activity log's formats ("pdf", "csv", …), or undefined. */
function savedFormat(extension: string): any {
  const ext = String(extension).replace(/^\./, '').toLowerCase();
  return (FORMATS as readonly string[]).includes(ext) ? ext : undefined;
}

app.whenReady().then(async () => {
  // Belt and braces for the spellcheck: false above: with no languages set,
  // the default session has no dictionary to fetch. No-op on macOS.
  try {
    session.defaultSession.setSpellCheckerEnabled(false);
    session.defaultSession.setSpellCheckerLanguages([]);
  } catch {
    // macOS uses the system spell checker and rejects language changes.
  }

  // local-media://media/<path>: a video or sound the engine copied out of the backup,
  // played in the window with seeking. Only files in the engine's copy folders
  // (electron/localMedia.ts); anything else on the computer is "not found".
  protocol.handle('local-media', (request: any) => handleLocalMedia(request, mediaFolders()));

  // Start the Python sidecar
  const logPath = path.join(app.getPath('userData'), 'python_log.txt');
  sidecar = new PythonSidecar(getPythonPath(), getPythonArgs(), logPath);
  const feedback = new FeedbackRecorder(logPath, app.getVersion());
  // Before the engine starts and writes to the log: it is kept one file per time the app
  // is opened, so a report carries this time's errors and not ones from versions ago (#298).
  feedback.beginSession();

  const activity = new ActivityLog(path.join(app.getPath('userData'), 'activity-log.jsonl'),
    () => store.get('activityLogOn', true) !== false);
  activity.record({ t: Date.now(), e: 'app.started', version: app.getVersion() });

  appErrorSink = (where: string, message: string) => {
    appendLog(logPath, appErrorLine(where, message));
    feedback.recordAppError(where, message);
    activity.record({ t: Date.now(), e: 'app.error', where: where as any });
  };
  // A window's page crashed or was killed. The main window's is "window-gone" (it went
  // blank); a hidden one printing a PDF, "child-gone". It says when a file picker was open,
  // and for how long: in-app reports OE-287 and OE-311 were "killed (code 1)" (ended from
  // Task Manager) while Windows' folder picker was open, and nothing said more.
  app.on('render-process-gone', (_e: any, contents: any, details: any) => {
    if (details?.reason === 'clean-exit') return;
    const main = mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents;
    logAppError(main ? 'window-gone' : 'child-gone', `${details?.reason} (code ${details?.exitCode})${duringPicker()}`);
  });
  app.on('child-process-gone', (_e: any, details: any) => {
    if (details?.reason === 'clean-exit' || details?.reason === 'killed') return;
    logAppError('child-gone', `${details?.type} ${details?.reason} (code ${details?.exitCode})`);
  });

  /** After every engine call (and the main process's own saves): the report's facts and the activity log. */
  const noteCall = (method: string, params: any, outcome: CallOutcome, ms?: number) => {
    feedback.recordCall(method, params, outcome, ms);
    try {
      activity.record(describeCall(method, params, outcome, ms));
    } catch {
      // The activity log must never get in the way of the call.
    }
  };

  sidecar.notificationHandler = (notification: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sidecar:notification', notification);
    }
  };

  try {
    await sidecar.start();
    console.log('Python sidecar started');
  } catch (err) {
    console.error('Failed to start Python sidecar:', err);
  }

  createWindow();

  if (!ASK_PREVIEW) initUpdater({
    store,
    askUnpackaged: e2eAsksAboutUpdates,
    getWindow: () => mainWindow,
    // The installer replaces the engine binary, so it must not be running (Windows locks it).
    beforeInstall: async () => {
      if (sidecar) sidecar.stop();
      await new Promise(resolve => setTimeout(resolve, 1000));
    },
  });

  ipcMain.handle('app:get-version', () => app.getVersion());

  // Ask AI (askAi.ts): only in builds made with OPENEXTRACT_AI_INDEX_URL, or carrying the add-on
  // (OPENEXTRACT_AI_BUNDLED_MCPB), which a packaged app reads from build-info.json beside this file. Without it every call answers that it's off, and
  // the hooks below (what the engine found and opened, for the add-on's backups.json) do nothing.
  const askAi = registerAskAi({
    ipcMain,
    shell,
    store,
    indexUrl: aiIndexUrl({ isPackaged: app.isPackaged, buildInfoDir: __dirname, env: process.env }),
    bundled: bundledAddon({ isPackaged: app.isPackaged, buildInfoDir: __dirname, resourcesPath: (process as any).resourcesPath, env: process.env }),
    platform: process.platform,
    arch: process.arch,
    translated: app.runningUnderARM64Translation === true,
    env: process.env,
    homedir: os.homedir(),
    fetch: (url: string, init: any) => net.fetch(url, init),
  });

  // ── Ask (builds that carry OpenExtract AI's ask server) ──
  ask = new AskRunner({
    resourcesPath: (process as any).resourcesPath ?? "",
    isDev,
    aiHome: path.join(app.getPath('userData'), 'ask-ai'),
    version: app.getVersion(),
    statePath: path.join(app.getPath('userData'), 'ask.json'),
  }, (id, event) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ask:event', id, event);
  }, (line) => appendLog(logPath, line));
  ipcMain.handle('ask:available', () => !!ask?.available());
  // Ask opens by itself beside a backup until someone closes it; then it stays closed until they open it
  ipcMain.handle('ask:panel-open', () => store.get('askPanelClosed', false) !== true);
  ipcMain.handle('ask:set-panel-open', (_e: any, open: unknown) => { store.set('askPanelClosed', open !== true); });
  ipcMain.handle('ask:intro', (_e: any, udid: string, backupDir?: string) =>
    ask?.intro(askBackups.get(udid) ?? (backupDir ? askBackups.get(resolveReal(backupDir)) : undefined) ?? null));
  ipcMain.handle('ask:start', async (_e: any, udid: string, backupDir?: string) => {
    if (!ask) throw new Error('Ask is not available.');
    const known = askBackups.get(udid) ?? (backupDir ? askBackups.get(resolveReal(backupDir)) : undefined);
    const backup = known ?? (backupDir ? { backupDir, password: null, udid } : null);
    if (!backup) throw new Error('Open the backup again, then ask.');
    return ask.start(backup);
  });
  ipcMain.handle('ask:send', (_e: any, id: string, text: string) => ask?.send(id, text));
  ipcMain.handle('ask:standing', (_e: any, id: string) => ask?.standing(id));
  ipcMain.handle('ask:add-key', (_e: any, id: string, text: string) => ask?.addKey(id, text));
  ipcMain.handle('ask:read-notice', () => ask?.readNotice());
  ipcMain.handle('ask:end-survey', (_e: any, how: unknown) => ask?.endSurvey(how));
  ipcMain.handle('ask:cancel', (_e: any, id: string) => ask?.cancel(id));
  ipcMain.handle('ask:stop', (_e: any, id: string) => ask?.stop(id));

  // Conversations whose reading ran out of time: the background read leaves them out (slowReads.ts, OE-354).
  const slowReads = new SlowReads(store, app.getVersion());
  ipcMain.handle('slow-reads:get', (_event: any, udid: unknown) =>
    slowReads.forBackup(typeof udid === 'string' ? udid : ''));

  // ── Sidecar IPC bridge ──────────────────────────────────────────────────
  // Backups being made now: none may go to the Trash meanwhile (backup:trash below).
  let backupsRunning = 0;
  ipcMain.handle('sidecar:call', async (_event: any, method: string, params: any) => {
    const awake = method === 'backup.start' || method.startsWith('export_') ? keepAwakeDuring(method, logPath) : null;
    if (method === 'backup.start') backupsRunning++;
    const started = Date.now();
    // Asked over and over by itself while Back up my iPhone is open, not something the person did:
    // a line for each would push everything else out of the activity log.
    const byItself = method === 'backup.connected_devices' || (method === 'backup.list_devices' && params?.quiet === true);
    try {
      // Backups and saves send progress reports, and each one starts the time limit
      // over (sidecar.ts), so these limits are how long they may go without one.
      const timeoutMs = method === 'backup.start' ? 7_200_000 // the iPhone can sit preparing or waiting for its passcode
        : method === 'backup.install_device_support' ? 900_000 // winget may download slowly
        : method.startsWith('export_') ? 21_600_000 // a whole photo library to a slow drive can take hours
        // The engine gives each step of the search its own limit and lists an iPhone that
        // doesn't answer, so a search ends within about 40 seconds (python/device_backup.py,
        // _ANSWER_TIMEOUT_S). This is in case it doesn't: before, one silent iPhone held the
        // search for the 5-minute default (OE-37, OE-8, OE-31). It leaves room for the first
        // search on Windows, which may have to start Apple Devices first.
        : method === 'backup.list_devices' ? LIST_DEVICES_TIMEOUT_MS
        : undefined;
      const result = await sidecar.call(method, params, timeoutMs);
      if (!byItself) noteCall(method, params, { ok: true, result }, Date.now() - started);
      // Where the next one goes, unless another folder is chosen (backupPlace.ts)
      if (method === 'backup.start' && typeof params?.output_dir === 'string') store.set('backupFolder', params.output_dir);
      if (method === 'open_backup' && (result as any)?.status !== 'password_required') {
        // Info.plist's ID when the engine has it: a newer backup beside an older one has a
        // dated folder name, but it's still the same iPhone.
        const id = (result as any)?.info?.udid ?? params?.udid;
        openDeviceId = typeof id === 'string' && id.trim() ? id : null;
        const dir = params?.backup_dir || (result as any)?.info?.backup_dir;
        if (typeof dir === 'string' && dir) {
          const opened: AskBackup = { backupDir: dir, password: typeof params?.password === 'string' && params.password ? params.password : null,
            udid: typeof id === 'string' && id.trim() ? id : null,
            made: typeof (result as any)?.info?.last_backup === 'string' ? (result as any).info.last_backup : null };
          for (const key of [params?.udid, (result as any)?.info?.udid, resolveReal(dir)]) {
            if (typeof key === 'string' && key) askBackups.set(key, opened);
          }
        }
      }
      if (method === 'open_backup' && (result as any)?.status === 'open') {
        askAi.backupOpened((result as any)?.info?.backup_dir ?? params?.backup_dir);
      }
      if (method === 'list_backups' && Array.isArray((result as any)?.backups)) {
        askAi.backupsFound((result as any).backups.map((b: any) => b?.backup_dir));
      }
      if (method === 'open_backup') {
        const ts = new Date().toTimeString().slice(0, 8);
        const status = (result as any)?.status ?? 'unknown';
        fs.appendFileSync(logPath,
          `[${ts}] [Electron] open_backup → status=${status} udid=${params?.udid} dir=${params?.backup_dir}\n`);
      }
      return { success: true, data: result };
    } catch (error: any) {
      if (!byItself) console.error(`Sidecar call failed: ${method}`, error);
      let message = String(error?.message ?? error);
      if (method === 'backup.start' && awake?.slept() && LOST_CONNECTION.test(message)) {
        appendLog(logPath, `[Electron] backup.start failed after the computer slept: ${message.split('\n')[0]}`);
        message = message.includes(EARLIER_UNCHANGED) ? `${COMPUTER_SLEPT} ${EARLIER_UNCHANGED}` : COMPUTER_SLEPT;
      }
      // Space in OneDrive's online account doesn't count, which people expect it to (OE-212).
      // Said here, where the folder is known: a report shows the error but never the folder.
      if (method === 'backup.start') message = withSyncedFolderNote(message, syncedFolderAt(params?.output_dir));
      if (!byItself) noteCall(method, params, { ok: false, error: message }, Date.now() - started);
      if (slowReads.note(method, params, error)) {
        appendLog(logPath, `[Electron] ${method} ran out of time; the background read leaves that conversation out until the next version`);
      }
      if (method === 'open_backup') {
        const ts = new Date().toTimeString().slice(0, 8);
        fs.appendFileSync(logPath,
          `[${ts}] [Electron] open_backup FAILED: ${error.message} | udid=${params?.udid} dir=${params?.backup_dir}\n`);
      }
      return { success: false, error: message };
    } finally {
      awake?.stop();
      if (method === 'backup.start') backupsRunning--;
    }
  });

  // ── An older backup to the Trash ────────────────────────────────────────
  // The only thing in the app that removes a backup, and only to the Trash (olderBackups.ts).
  // The window says which; it can't skip the checks or the question.
  // No window to ask in means no.
  const askInWindow = async (options: Record<string, unknown>) =>
    mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(mainWindow, options) : { response: 0 };
  const moveToTrash = (target: string) => {
    // Windows won't move the folder this process is working in, as a file dialog can leave it.
    try {
      if (isInsideFolder(resolveReal(process.cwd()), resolveReal(target))) process.chdir(os.homedir());
    } catch {
      // The working folder has gone, so it's in nobody's way.
    }
    return shell.trashItem(target);
  };
  const stillThere = (target: string) => {
    try {
      fs.lstatSync(target);
      return true;
    } catch (err: any) {
      return err?.code === 'ENOENT' ? false : null;
    }
  };
  ipcMain.handle('backup:trashOlder', async (_event: any, udid: unknown, backupDir: unknown) => {
    const params = { udid, backup_dir: backupDir };
    try {
      const result = await trashOlderBackup({
        platform: process.platform,
        lock: () => takeMoveLock(process.platform),
        check: async (id, dir) => {
          const found = await sidecar.call('backup.check_older', { udid: id, backup_dir: dir }, CHECK_OLDER_TIMEOUT_MS);
          feedback.recordCall('backup.check_older', params, { ok: true, result: found });
          return found;
        },
        confirm: askInWindow,
        trashItem: moveToTrash,
        exists: stillThere,
      }, udid, backupDir);
      if (result?.status === 'moved') activity.record({ t: Date.now(), e: 'backup.trashed', ok: true });
      return result;
    } catch (error: any) {
      const message = String(error?.message ?? error);
      console.error('Checking an older backup failed', error);
      feedback.recordCall('backup.check_older', params, { ok: false, error: message });
      return { status: 'failed', message: "OpenExtract couldn't check that backup, so it didn't move it." };
    }
  });

  // ── Any backup on the home screen's list to the Trash ───────────────────
  // It may be the only copy, which the question says first (olderBackups.ts trashBackup).
  ipcMain.handle('backup:trash', async (_event: any, backupDir: unknown) => {
    const params = { backup_dir: backupDir };
    try {
      const result = await trashBackup({
        platform: process.platform,
        lock: () => takeMoveLock(process.platform),
        backingUp: () => backupsRunning > 0,
        check: async dir => {
          const found = await sidecar.call('backup.check_trash', { backup_dir: dir }, CHECK_OLDER_TIMEOUT_MS);
          feedback.recordCall('backup.check_trash', params, { ok: true, result: found });
          return found;
        },
        confirm: askInWindow,
        // The list showed the nickname, so the question has to name it too.
        nickname: () => {
          const row = (store.get('sessions', []) as any[]).find((s: any) => s?.backupDir === backupDir);
          return typeof row?.id === 'string' ? readNicknames(store.get('nicknames', {}))[nicknameKey(row.id)] : undefined;
        },
        release: async dir => {
          await sidecar.call('backup.release_folder', { backup_dir: dir });
        },
        trashItem: moveToTrash,
        exists: stillThere,
      }, backupDir);
      if (result?.status === 'moved') activity.record({ t: Date.now(), e: 'backup.trashed', ok: true });
      return result;
    } catch (error: any) {
      const message = String(error?.message ?? error);
      console.error('Checking a backup to move failed', error);
      feedback.recordCall('backup.check_trash', params, { ok: false, error: message });
      return { status: 'failed', message: "OpenExtract couldn't check that backup, so it didn't move it." };
    }
  });

  // ── PDF export of conversations (#91) ───────────────────────────────────
  removeStaleStagingDirs();
  const sendPdfStep = (step: PdfStep) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sidecar:notification', { jsonrpc: '2.0', method: 'pdf.progress', params: step });
    }
  };
  ipcMain.handle('export:pdf', async (_event: any, method: PdfExportMethod, params: any) => {
    const started = Date.now();
    try {
      const data = await exportMessagesPdf(sidecar, method, params, sendPdfStep, (one, error) => {
        // A conversation a "Save all" went on without, as the engine or printer said it (OE-351).
        // Only the folder and udid: the save's own params would count every conversation.
        noteCall(`pdf:${one}`, { udid: params?.udid, output_dir: params?.output_dir }, { ok: false, error });
      });
      // A "Save all" that stopped early, or whose last conversation the engine is still busy with,
      // is a problem a report should show; its words name no conversation.
      noteCall(`pdf:${method}`, params, data.not_saved_why ? { ok: false, error: data.not_saved_why } : { ok: true, result: data },
        Date.now() - started);
      return { success: true, data };
    } catch (error: any) {
      console.error('PDF export failed', error);
      noteCall(`pdf:${method}`, params, { ok: false, error: String(error?.message ?? error) }, Date.now() - started);
      return { success: false, error: error?.message || String(error) };
    }
  });
  // A page the window built (the Timeline), printed the same way. Only the folder is
  // recorded for feedback, never the page: it holds the backup's messages.
  ipcMain.handle('export:pdf-html', async (_event: any, html: string, outputDir: string, baseName: string) => {
    const started = Date.now();
    try {
      sendPdfStep({ kind: 'timeline', part: 1, parts: 1, printing: { file: 1, files: 1 } });
      const data = await exportHtmlToPdf(html, outputDir, baseName);
      noteCall('pdf:page', { output_dir: outputDir }, { ok: true, result: null }, Date.now() - started);
      return { success: true, data };
    } catch (error: any) {
      console.error('PDF export failed', error);
      noteCall('pdf:page', { output_dir: outputDir }, { ok: false, error: String(error?.message ?? error) }, Date.now() - started);
      return { success: false, error: error?.message || String(error) };
    }
  });

  // ── Native dialogs ──────────────────────────────────────────────────────
  // Open a backup folder only reads, so it isn't checked against the program folder:
  // a backup that's already in there must stay openable, so its data can be saved elsewhere.
  ipcMain.handle('dialog:selectFolder', async () => {
    const result = await runPicker('a folder', () => dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: 'Select iPhone Backup Folder',
    }));
    return result.canceled ? null : result.filePaths[0];
  });

  // URLs reach here from untrusted backup content (e.g. links in iMessage text),
  // so only open web/mail links plus the app links we show ourselves: the System
  // Settings pane for Full Disk Access, and Apple Devices in the Microsoft Store.
  const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
  const APP_LINKS = new Set([
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    'ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K',
  ]);

  ipcMain.handle('shell:openExternal', (_event: any, url: string) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      console.warn('[shell:openExternal] rejected unparseable URL:', url);
      return;
    }
    if (!EXTERNAL_PROTOCOLS.has(parsed.protocol) && !APP_LINKS.has(parsed.href)) {
      console.warn('[shell:openExternal] rejected URL with disallowed scheme:', url);
      return;
    }
    // A failure would otherwise be logged with the whole link, and problem reports attach that
    // log: a share link can hold the person's own note (src/lib/share.ts).
    shell.openExternal(parsed.href).catch(() => {
      console.warn('[shell:openExternal] could not open a link to', parsed.host || parsed.protocol);
    });
  });

  // Used after the user grants macOS Full Disk Access, which only takes effect
  // for newly launched processes (#84).
  ipcMain.handle('app:relaunch', () => {
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('shell:openPath', (_event: any, filePath: string) => {
    // A second guard behind the engine's (python/app_copies.py marks such copies as
    // not openable): a file someone sent, named "Invoice.pdf.exe", must never run.
    if (runsCode(filePath)) return "OpenExtract doesn't open programs or scripts.";
    // And never a file where it lies in a backup's folder: the engine hands over a copy
    // under the file's own name, and anything without a file type isn't one of those.
    if (!hasFileType(filePath)) return "OpenExtract doesn't open a file with no file type in its name.";
    return shell.openPath(filePath);
  });

  ipcMain.handle('shell:showItemInFolder', (_event: any, filePath: string) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath);
  });
  ipcMain.handle('shell:showSaved', (_event: any, filePath: unknown) => showSaved(filePath, shell, runsCode));

  // A video's poster frame, from a copy the engine made (get_attachment / get_whatsapp_attachment
  // with as_file): a JPEG data: URL, or null (Linux, a path outside the copy folders, or a file the
  // system's previewer can't draw).
  ipcMain.handle('media:thumbnail', (_event: any, filePath: unknown, size: unknown) =>
    mediaThumbnail(filePath, size, { tempDirs: mediaFolders(), nativeImage }));

  // ── Text size (Settings) ────────────────────────────────────────────────
  ipcMain.handle('text-size:get', () => store.get('textSize', 'default'));
  ipcMain.handle('text-size:set', (_event: any, size: string) => {
    if (!isTextSize(size)) return;
    store.set('textSize', size);
    applyTextSize();
  });

  // The cloud storage app, such as "OneDrive", that syncs a chosen backup folder, or null
  // (electron/syncedFolder.ts). Looks only at the path, so it answers at once.
  ipcMain.handle('folder:syncedService', (_event: any, folder: unknown) => syncedFolderAt(folder));

  // Where a backup goes and how much room there is: for the folder asked about, or, without one, the
  // folder Back up my iPhone starts on (electron/backupPlace.ts).
  ipcMain.handle('backup:place', async (_event: any, folder: unknown) => {
    const place = typeof folder === 'string' && folder
      ? { folder }
      : await suggestedBackupFolder(await lastBackupFolder(store.get('backupFolder', null), store.get('sessions', [])), os.homedir());
    return { ...place, freeBytes: await freeBytesAt(place.folder) };
  });

  // Back up my iPhone and every export save through these two, so neither accepts a
  // place inside the program folder, which every update deletes (see installFolder.ts).
  ipcMain.handle('dialog:saveFolder', async (_event: any, options?: { title?: string; startIn?: string }) => {
    return pickOutsideInstallFolder(
      async (retryIn) => {
        const startIn = retryIn ?? options?.startIn;
        const result = await runPicker('a folder', () => dialog.showOpenDialog(mainWindow, {
          properties: ['openDirectory', 'createDirectory'],
          title: options?.title || 'Choose Export Location',
          ...(startIn ? { defaultPath: startIn } : {}),
        }));
        return result.canceled ? null : result.filePaths[0];
      },
      () => documentsFolder(),
    );
  });

  ipcMain.handle('dialog:saveFile', async (_event: any, options: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) => {
    return pickOutsideInstallFolder(
      async (retryIn) => {
        const result = await runPicker('where to save', () => dialog.showSaveDialog(mainWindow, {
          title: options.title || 'Save File',
          defaultPath: retryIn ?? options.defaultPath,
          filters: options.filters,
          // macOS and Windows always ask before replacing a file; Linux only with this
          properties: ['showOverwriteConfirmation'],
        }));
        return result.canceled ? null : result.filePath;
      },
      // Keep the name they typed, in Documents.
      (chosen) => {
        const documents = documentsFolder();
        return documents ? path.join(documents, path.basename(chosen)) : undefined;
      },
    );
  });

  // fs:writeFile replaces, so it's only for a file chosen in the Save dialog, which asks first.
  // A save into a chosen folder uses fs:writeNewFile, and shows the path that returns.
  ipcMain.handle('fs:writeFile', async (_event: any, filePath: string, content: string) => {
    replaceFile(filePath, content);
    activity.record({ t: Date.now(), e: 'saved', kind: 'file', format: savedFormat(path.extname(String(filePath))), ok: true });
  });
  ipcMain.handle('fs:writeNewFile', async (_event: any, folder: string, baseName: string, extension: string, content: string) => {
    if (typeof folder !== 'string' || !folder) throw new Error('Choose a folder to save in.');
    if (!/^[a-z0-9]{1,8}$/i.test(extension)) throw new Error(`Can't save a .${extension} file.`);
    const written = await writeNewFile(path.join(folder, `${safeBaseName(baseName)}.${extension}`), content);
    activity.record({ t: Date.now(), e: 'saved', kind: 'file', format: savedFormat(extension), ok: true });
    return written;
  });

  // ── Save everything ─────────────────────────────────────────────────────
  // Its folder and the page in it to start from (everything.ts). The saves themselves are the
  // engine's, called by the window one after another; when they're over it says how many.
  const everything = new EverythingFolders();
  ipcMain.handle('everything:folder', (_event: any, parent: unknown, name: unknown) => everything.make(parent, name));
  ipcMain.handle('everything:page', (_event: any, folder: unknown, html: unknown) => everything.writePage(folder, html));
  ipcMain.on('everything:done', (_event: any, counts: any) => activity.record(everythingSaved(counts)));

  // ── App state persistence ───────────────────────────────────────────────
  // A backup deleted since it was opened is left out of the list, not forgotten (recentBackups.ts).
  ipcMain.handle('get-app-state', async () => {
    const sessions = (await listedSessions(store.get('sessions', []) as any[]))
      .sort((a: any, b: any) => new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime());
    const firstLaunch = store.get('firstLaunchCompleted', false) as boolean;
    const stats = store.get('stats', { totalExports: 0 }) as any;

    let state: string;
    if (sessions.length === 0 && !firstLaunch) state = 'first_visit';
    else if (sessions.length === 0 && firstLaunch) state = 'returned_no_data';
    else state = 'has_data';

    return {
      state,
      sessions,
      stats,
      totalDevices: sessions.filter((s: any) => s.type === 'device').length,
      totalSizeGB: sessions.reduce((sum: number, s: any) => sum + (s.sizeGB || 0), 0),
      totalMessages: 0,
      totalExports: stats.totalExports || 0,
    };
  });

  ipcMain.handle('set-first-launch-completed', () => {
    store.set('firstLaunchCompleted', true);
  });

  ipcMain.handle('add-session', (_event: any, session: any, movedFrom?: unknown) => {
    store.set('sessions', withSession(store.get('sessions', []) as any[], session, movedFrom));
  });

  ipcMain.handle('remove-session', (_event: any, id: string, backupDir?: unknown) => {
    store.set('sessions', withoutSession(store.get('sessions', []) as any[], id, backupDir));
  });

  ipcMain.handle('nicknames:get', () => readNicknames(store.get('nicknames', {})));
  // An empty name takes the nickname off. Returns them all, as they are now.
  ipcMain.handle('nicknames:set', (_event: any, udid: unknown, name: unknown) => {
    const names = withNickname(store.get('nicknames', {}), udid, name);
    store.set('nicknames', names);
    return names;
  });

  ipcMain.handle('get-recent-sessions', () => {
    return store.get('sessions', []);
  });

  // ── In-app feedback ─────────────────────────────────────────────────────
  // Returns the scrubbed facts for the feedback form. The renderer shows them to
  // the user, who can edit them before clicking Send.
  ipcMain.handle('feedback:get-diagnostics', (_event: any, reportedError?: string) => {
    return feedback.diagnostics(
      typeof reportedError === 'string' ? reportedError : undefined,
      feedback.environment(app.getPath('userData'), syncedFolderAt),
    );
  });
  // What stopped the time before (this version only), for "OpenExtract closed unexpectedly". Asked once a start.
  const lastTimeCrashed = feedback.lastTimeCrashed();
  ipcMain.handle('feedback:last-time-crashed', () => lastTimeCrashed);
  // An error in the window (its own handlers and the screen that catches a crash, App.tsx).
  // A photo or video viewer opened or closed (see setWindowButtons)
  ipcMain.on('window:buttons', (_event: any, visible: unknown) => setWindowButtons(visible !== false));
  ipcMain.on('app:window-error', (_event: any, message: unknown) => {
    if (typeof message === 'string') logAppError('window', message.slice(0, 4000));
  });

  // ── The activity log (activityLog.ts) ───────────────────────────────────
  // The window says which screen it shows, and which list tab on it (Voicemail's Deleted);
  // the main process notes everything else itself. safeEvent() keeps only known words.
  ipcMain.on('activity:screen', (_event: any, screen: unknown, list?: unknown) => {
    if ((SCREENS as readonly unknown[]).includes(screen)) {
      activity.record({ t: Date.now(), e: 'screen', screen: screen as any, list: list as any });
    }
  });
  // The log as sentences: all of it (Settings), the last part (a report), and added up (a thank-you).
  // The window lays them out (src/lib/activity.ts).
  ipcMain.handle('activity:get', () => {
    const all = activity.list();
    return {
      enabled: activity.enabled,
      keepDays: KEEP_DAYS,
      entries: all.length,
      all: activityItems(all),
      recent: activityItems(activity.recent(RECENT_IN_REPORT)),
      summary: summarizeActivity(all),
    };
  });
  ipcMain.handle('activity:set-enabled', (_event: any, on: unknown) => {
    store.set('activityLogOn', on === true);
    if (on !== true) activity.clear();
  });
  ipcMain.handle('activity:clear', () => activity.clear());

  // Development builds can point the form at a local copy of the site's API.
  const feedbackSite = isDev && process.env.OPENEXTRACT_FEEDBACK_SITE ? process.env.OPENEXTRACT_FEEDBACK_SITE : undefined;
  const reports = new FeedbackReports(store, (url: string, init: any) => net.fetch(url, init), fixesUpTo(app.getVersion(), packagedInfo), feedbackSite);

  ipcMain.handle('feedback:send', (_event: any, input: any) => reports.send(input ?? {}));
  ipcMain.handle('feedback:saved-email', () => store.get('feedbackEmail', ''));
  ipcMain.handle('feedback:fixed-reports', () => reports.fixedToAnnounce());
  ipcMain.handle('feedback:mark-announced', (_event: any, reference: string) => reports.markAnnounced(String(reference)));

  setTimeout(async () => {
    const fixed = await reports.checkIfDue().catch(() => false);
    if (fixed && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('feedback:fixed');
  }, FEEDBACK_CHECK_DELAY_MS);

  ipcMain.handle('feedback:export-check-opt-out', () => {
    store.set('exportCheckOptOut', true);
  });

  // "Pay it forward": all of it stays on this computer. The app never sees payments.
  ipcMain.handle('support:status', () => ({
    paid: store.get('paidItForward', false) === true,
    thanksSent: store.get('thanksSent', false) === true,
    // The Save window shows its price step only when no ask has come yet in this run.
    snoozed: askSnoozedThisRun,
  }));
  ipcMain.handle('support:snooze', () => {
    askSnoozedThisRun = true;
  });
  ipcMain.handle('support:paid', () => {
    store.set('paidItForward', true);
  });
  // Whether the share card may show now (after a save with no other card, in a
  // run where the pay ask is over or after "I've paid"). A yes counts as showing it. `shown`: the
  // same buttons just showed on the thank-you screen, so the month starts again. A no leaves the
  // date alone, or someone who saves every week would never see the card again. A date ahead of
  // the clock (it was set back) doesn't hold it up.
  ipcMain.handle('support:offer-share', (_event: any, shown?: unknown) => {
    const now = Date.now();
    const last = Number(store.get('shareShownAt', 0)) || 0;
    const due = !store.get('shareCardOptOut', false) && (last > now || now - last >= SHARE_CARD_GAP_MS);
    if (due || shown === true) store.set('shareShownAt', now);
    return due;
  });
  ipcMain.handle('support:share-opt-out', () => {
    store.set('shareCardOptOut', true);
  });
  // "Using it for paid work?": 'work' or 'personal'. Kept on this computer only.
  ipcMain.handle('support:business-answer', (_event: any, answer: unknown) => {
    if (isBusinessAnswer(answer)) store.set('businessUse', answer);
  });

  ipcMain.handle('increment-export-count', (event: any, area?: string) => {
    const stats = store.get('stats', { totalExports: 0 }) as any;
    stats.totalExports = (stats.totalExports || 0) + 1;
    store.set('stats', stats);
    // Every export calls this after it succeeds, so the card after an export starts
    // here, never before or during one. Remembered locally; nothing is sent anywhere.
    //  - First export: "Pay it forward" with Charles's introduction, unless the price step
    //    in the Save window already asked in this run.
    //  - Once per run: "Did this export come out right?", which catches exports that finish
    //    without an error but come out empty or wrong. "Looks right" leads to the ask, unless
    //    that's over for this run or for good.
    //  - Every other export: the shorter ask, or, when that's over, the share card if it's due
    //    (the window checks with support:offer-share). So the card also reaches people who turned
    //    the check off, or closed it without answering.
    // Dismissing the ask quiets it until the app is opened again; "I've paid" ends it.
    const exportArea = typeof area === 'string' ? area : undefined;
    const paid = store.get('paidItForward', false) === true;
    // Many different iPhones in a year: once, ask whether it's paid work, instead of the
    // other cards on this export (businessUse.ts). Only hashed IDs are kept.
    if (openDeviceId) {
      const saved = recordSave(store.get('devicesSaved', {}), openDeviceId, Date.now());
      store.set('devicesSaved', saved.log);
      if (shouldAskBusiness({ count: saved.count, shown: store.get('businessAskShown', false) === true, paid })) {
        store.set('businessAskShown', true);
        event.sender.send('business-card:show', saved.count);
        return stats.totalExports;
      }
    }
    if (!paid && !askSnoozedThisRun && !store.get('payIntroShown', false)) {
      store.set('payIntroShown', true);
      event.sender.send('share-prompt:show', exportArea, true);
    } else if (!exportCheckShownThisRun && !store.get('exportCheckOptOut', false)) {
      exportCheckShownThisRun = true;
      event.sender.send('export-check:show', exportArea, !paid && !askSnoozedThisRun);
    } else if (!paid && !askSnoozedThisRun) {
      event.sender.send('share-prompt:show', exportArea, false);
    } else {
      event.sender.send('share-card:offer');
    }
    return stats.totalExports;
  });

  ipcMain.handle('clipboard:writeText', (_event: any, text: string) => {
    clipboard.writeText(String(text ?? ''));
  });
});

// Cmd+Q quits without window-all-closed: Ask's servers end with the app all the same
app.on('will-quit', () => ask?.stopAll());

app.on('window-all-closed', () => {
  ask?.stopAll();
  if (sidecar) sidecar.stop();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', async () => {
  await app.whenReady();
  if (BrowserWindow.getAllWindows().length === 0) {
    // On macOS the app outlives its last window, but window-all-closed stopped
    // the engine, so reopening from the Dock has to start it again.
    if (sidecar && !sidecar.running) {
      sidecar.start().catch((err: any) => console.error('Failed to start Python sidecar:', err));
    }
    createWindow();
  }
});
