/**
 * Every PDF the app saves (GitHub issue #91): conversations, WhatsApp chats,
 * a person's history, notes, call history, web history, recovered messages,
 * and pages the window builds itself (the Timeline).
 *
 * The Python sidecar writes a print-ready HTML file (the same layout as the
 * HTML export, with images converted to JPEG in an attachments/ folder) into
 * a temporary folder; a page the window built is written there by us. We load
 * that file in a hidden, locked-down window, print it to PDF with Chromium,
 * write the PDF to the folder the user chose, and delete the temporary
 * folder. No new dependencies, and nothing leaves the computer: the hidden
 * window may only read files inside that folder.
 *
 * What a page can't show (a chat's videos, recordings and documents, and every
 * original of a person's) the engine copies straight into the chosen folder, as
 * "<the PDF's name>_attachments", and the PDF names each file. While it does, the
 * folder's name ends in ".1a2b3c4d.partial"; it gets its own once the PDF is
 * printed. So a save that's cut short, however it ends, leaves no folder that
 * looks like a whole one, and what's left of it can be told from everything else.
 *
 * A PDF holds its photos whole, so a long chat's can be gigabytes. The engine
 * plans a conversation's save first (plan_pdf_parts, python/pdf_parts.py): a
 * chat too big for one sensible file is split by year, and each part is saved
 * here as its own engine call, folder and PDF. The result says what was split
 * and why. The engine reports progress as it reads and writes each chat, and
 * which PDF that is comes from here (PdfStep).
 *
 * Chromium prints a whole page at once, so a page too big for it, or with more
 * photos than one PDF can hold, is refused before printing, in plain words.
 *
 * A "Save all" into separate files saves each conversation with its own engine
 * call, and goes on past one that can't be saved: the result names the ones that
 * weren't (OE-351, where one conversation of 486 ended the whole save after five
 * hours). It stops early only when nothing after could be saved either: the engine
 * still busy with a conversation it gave up waiting for, no room, printing broken.
 */
const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { fileURLToPath } = require('url');
import { NO_ROOM_FOR_PDF, NOT_ALLOWED, UNFINISHED, nameNewFolder, safeBaseName, writeError, writeNewFile } from './newFile';
import { NOT_RUNNING, STILL_BUSY, TIMED_OUT } from './sidecar';

type Sidecar = { call: (method: string, params: any, timeoutMs?: number) => Promise<any> };

// The engine exports that write print-ready HTML (format: 'pdf_source'), with any images
// in attachments/. Nothing else may be asked of the engine through here.
export type PdfExportMethod =
  | 'export_conversation' | 'export_conversations' | 'export_whatsapp_chat' | 'export_whatsapp_chats'
  | 'export_person' | 'export_notes' | 'export_calls' | 'export_browser_history' | 'export_recovered_messages';

/** A conversation whose PDF was split by year, for telling the person why. */
export interface PdfSplit {
  /** Whose PDF: the conversation's name, or null for everything saved into one file ("merged"). */
  name: string | null;
  /** The parts, in order: "2023", "2019–2021", "Jan–Jun 2024". */
  labels: string[];
  messages: number;
  images: number;
  /** About how big one PDF of all of it would have been. */
  estimate: { pages: number; megabytes: number };
}

/**
 * Where a PDF save has got to, sent to the window as pdf.progress
 * (src/lib/exportProgress.ts for chats, src/lib/saving.ts for the rest). `part` of `parts` is the engine call it's on; `printing`,
 * once that call is done, is which PDF of how many is being printed.
 */
export interface PdfStep {
  kind: 'messages' | 'whatsapp' | 'person' | 'notes' | 'calls' | 'browser_history' | 'record_recovery' | 'timeline';
  part: number;
  parts: number;
  printing?: { file: number; files: number };
}

export interface PdfExportResult {
  files: string[];
  message_count: number;
  /** Messages: the reactions in the PDFs too, which aren't messages (python/message_counts.py). */
  reaction_count?: number;
  /** Conversations split into several PDFs; empty when every PDF fit in one file. */
  splits: PdfSplit[];
  /** How many records the engine says it saved (notes, calls, page visits), when it says. */
  count?: number;
  /** Conversations and chats: files the PDFs only label, as they couldn't be read or aren't in the backup. */
  failed_files?: number;
  files_not_in_backup?: number;
  /** export_person: how many files were copied, weren't in the backup, or couldn't be copied. */
  media?: { copied: number; not_in_backup: number; failed: number; recordings?: number };
  /** export_person: how many messages, calls and so on it saved. */
  counts?: Partial<Record<typeof PERSON_KINDS[number], number>>;
  /** export_person: the parts that couldn't be read (e.g. WhatsApp), in plain words, by kind. */
  errors?: Record<string, string>;
  /**
   * A "Save all": the conversations that weren't saved, by name, in the order they were to be
   * saved. "Mom (2023)" when only some of a conversation's PDFs weren't.
   */
  not_saved?: string[];
  /**
   * Why they weren't, and what to do, in plain words, when it's more than "save them again":
   * the save stopped early, or the engine is still busy with one. It names no conversation.
   */
  not_saved_why?: string;
}

/** The kinds export_person counts (python/person_export.py). */
const PERSON_KINDS = ['message', 'whatsapp', 'call', 'voicemail', 'note'] as const;

/** export_person's counts by kind: only those kinds, and only numbers. */
function kindCounts(c: any): PdfExportResult['counts'] | undefined {
  if (!c || typeof c !== 'object') return undefined;
  const kinds = PERSON_KINDS.filter(kind => typeof c[kind] === 'number' && isFinite(c[kind]));
  return kinds.length ? Object.fromEntries(kinds.map(kind => [kind, c[kind]])) : undefined;
}

/** export_person's file counts, when the engine sent numbers. */
function mediaCounts(m: any): PdfExportResult['media'] | undefined {
  if (!m || typeof m !== 'object') return undefined;
  const n = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
  return { copied: n(m.copied), not_in_backup: n(m.not_in_backup), failed: n(m.failed), ...(n(m.recordings) ? { recordings: m.recordings } : {}) };
}

/** export_person's unreadable parts, keeping only text. */
function partErrors(e: any): Record<string, string> | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const out = Object.fromEntries(Object.entries(e).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

const STAGING_PREFIX = 'openextract-pdf-';

/** A new folder in this computer's temp folder for the page a PDF is printed from. */
function newStagingDir(): string {
  try {
    return fs.realpathSync(fs.mkdtempSync(path.join(app.getPath('temp'), STAGING_PREFIX)));
  } catch (err) {
    throw writeError(err, NO_ROOM_FOR_PDF);
  }
}

const ALLOWED_METHODS = new Set<PdfExportMethod>([
  'export_conversation', 'export_conversations', 'export_whatsapp_chat', 'export_whatsapp_chats',
  'export_person', 'export_notes', 'export_calls', 'export_browser_history', 'export_recovered_messages',
]);

// Chromium lays out and prints a whole page at once, in one renderer process. Past a few
// tens of millions of characters that takes minutes and gigabytes, and then the renderer
// runs out of memory (Electron 30: a Timeline of 100,000 events, ~55 million characters,
// took 37 s and ~4 GB; 200,000 ran ~3 minutes and crashed; 50,000 printed reliably). The
// Timeline counts its events before it builds the page (saveData.ts writeTimeline); this
// is the backstop for any page. The engine's pages are files, measured in bytes (UTF-8:
// at least one per character).
const MAX_PAGE_CHARS = 28 * 1024 * 1024;
const MAX_PAGE_BYTES = MAX_PAGE_CHARS;
// The pictures one page shows, as the engine staged them for printing (JPEGs, 1600 px at
// most, about half a megabyte each): some 3,000 photos, every one of them in the PDF.
const MAX_PICTURE_BYTES = 1.5 * 1024 * 1024 * 1024;

/**
 * The limits above, read each time a PDF is made. Tests lower them on their own copy of
 * this module, so they can check a limit with small files (a 1.5 GB test file isn't
 * sparse on Windows: it would really take the space).
 */
export const PDF_LIMITS = { pageChars: MAX_PAGE_CHARS, pageBytes: MAX_PAGE_BYTES, pictureBytes: MAX_PICTURE_BYTES };

const TOO_MUCH_PAGE = 'This is too much for one PDF. Narrow it down and try again.';
const TOO_MUCH_ENGINE_PAGE = 'This is too much for one PDF. Save it as a web page instead, which has no limit.';
const TOO_MANY_PICTURES = 'Too many photos for one PDF. Save it as a web page instead, which keeps every photo and video beside it.';
// The hidden window's renderer died while it loaded or printed the page: nearly always
// because it ran out of memory on a page that was too big.
const PRINTING_STOPPED = "Printing this PDF stopped, most likely because it's too much for one PDF. Save it as a web page instead, or save less at a time.";
// Once a renderer has died with printToPDF asked of it, every later printToPDF in this
// run of the app fails ("Printing failed"), in any window or session, until the app is
// restarted (Electron 30.5.1; reloading the window doesn't help).
const RESTART_BEFORE_NEXT_PDF = 'Quit and reopen OpenExtract before saving another PDF.';
const PDFS_NEED_RESTART = 'Quit and reopen OpenExtract to save PDFs again: printing stopped working after an earlier PDF was too big. Everything else still saves as usual.';
let printingBroken = false;

// How long the engine may go without a word while it writes a PDF's page. Saves of
// conversations report every message, which starts this over (electron/sidecar.ts), so
// they are only given up on when nothing has moved for this long.
const SIDECAR_TIMEOUT_MS = 60 * 60 * 1000;
// What a PDF the engine was given up on says, instead of "Sidecar call timed out" (OE-351).
// The engine is still busy with it, and won't take anything else until it's done.
const NO_PROGRESS = 'Saving this PDF went an hour without getting any further, so OpenExtract stopped waiting. '
  + 'Quit and reopen OpenExtract, then save less at a time, or save it as a web page instead.';

// Planning reads every message once, but converts nothing. It reports each page read.
const PLAN_TIMEOUT_MS = 30 * 60 * 1000;

/** The time limits above, read each time. Tests shorten them on their own copy of this module. */
export const PDF_TIMEOUTS = { saveMs: SIDECAR_TIMEOUT_MS, planMs: PLAN_TIMEOUT_MS };

// The saves that may be split by year: Messages conversations and WhatsApp chats.
const PLANNED_METHODS = new Set<PdfExportMethod>([
  'export_conversation', 'export_conversations', 'export_whatsapp_chat', 'export_whatsapp_chats',
]);

// The saves that copy files beside their PDF: those, and a person's history.
const WITH_FILES = new Set<PdfExportMethod>([...PLANNED_METHODS, 'export_person']);

// What each of the other saves is called in PdfStep
const STEP_KIND: Partial<Record<PdfExportMethod, PdfStep['kind']>> = {
  export_person: 'person', export_notes: 'notes', export_calls: 'calls',
  export_browser_history: 'browser_history', export_recovered_messages: 'record_recovery',
};

// "Save all" methods, and the one-chat method each split conversation is saved with.
const ONE_CHAT_METHOD: Partial<Record<PdfExportMethod, PdfExportMethod>> = {
  export_conversations: 'export_conversation',
  export_whatsapp_chats: 'export_whatsapp_chat',
};

// In-memory session (no "persist:" prefix), separate from the app's own.
const PDF_PARTITION = 'openextract-pdf-export';

// Folders the hidden window is currently allowed to read from.
const activeStagingDirs = new Set<string>();
let sessionConfigured = false;

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function pdfSession(): any {
  const ses = session.fromPartition(PDF_PARTITION);
  if (!sessionConfigured) {
    // Block every request except files inside an active staging folder, so a
    // printed page can never reach the network or read other local files.
    ses.webRequest.onBeforeRequest((details: any, callback: (r: { cancel: boolean }) => void) => {
      let allowed = false;
      try {
        const url = new URL(details.url);
        if (url.protocol === 'file:') {
          const filePath = path.resolve(fileURLToPath(url));
          allowed = [...activeStagingDirs].some(dir => isInside(filePath, dir));
        }
      } catch {
        allowed = false;
      }
      callback({ cancel: !allowed });
    });
    // On Windows and Linux a new session downloads spell-check dictionaries
    // from Google unless it has no languages. This window never needs them.
    ses.setSpellCheckerEnabled(false);
    try {
      ses.setSpellCheckerLanguages([]);
    } catch {
      // No-op on macOS, which uses the system spell checker.
    }
    ses.setPermissionRequestHandler((_wc: any, _permission: string, callback: (ok: boolean) => void) => callback(false));
    sessionConfigured = true;
  }
  return ses;
}

/** Letter for the countries that use it, A4 everywhere else. */
function defaultPageSize(): 'Letter' | 'A4' {
  let country = '';
  try {
    country = (app.getLocaleCountryCode() || '').toUpperCase();
  } catch {
    // Not available on every platform; fall back to the locale string.
  }
  if (!country) {
    const parts = (app.getLocale() || '').split('-');
    country = (parts[1] || '').toUpperCase();
  }
  return ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'PR'].includes(country) ? 'Letter' : 'A4';
}

/** Render one local HTML file to a PDF. */
async function htmlFileToPdf(htmlPath: string): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    width: 820,
    height: 1100,
    webPreferences: {
      session: pdfSession(),
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  let rendererGone = false;
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event: any) => event.preventDefault());
    win.webContents.on('render-process-gone', () => {
      rendererGone = true;
    });
    let printing = false;
    try {
      // Resolves after the page's load event, so every <img> has loaded.
      await win.loadFile(htmlPath);
      printing = true;
      return await win.webContents.printToPDF({
        printBackground: true,
        pageSize: defaultPageSize(),
        margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
      });
    } catch (err) {
      // printToPDF then fails with "Failed to generate PDF: Printing failed"; say what happened.
      if (rendererGone || win.webContents.isCrashed?.()) {
        if (!printing) throw new Error(PRINTING_STOPPED);
        printingBroken = true;
        throw new Error(`${PRINTING_STOPPED} ${RESTART_BEFORE_NEXT_PDF}`);
      }
      throw err;
    }
  } finally {
    await closeWindow(win);
  }
}

/**
 * Close the hidden window and wait until it is gone. A plain destroy() can
 * leave the next export's window failing to load (seen with Electron 30), so
 * close gracefully and only destroy if that takes too long.
 */
function closeWindow(win: any): Promise<void> {
  if (win.isDestroyed()) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (!win.isDestroyed()) win.destroy();
      resolve();
    }, 5000);
    win.once('closed', () => {
      clearTimeout(timer);
      resolve();
    });
    win.close();
  });
}

/**
 * Delete temporary folders left behind by an export that never finished (for
 * example, the app was quit mid-export). They hold copies of message photos,
 * so they shouldn't linger. Call once at startup.
 */
export function removeStaleStagingDirs(maxAgeMs = 60 * 60 * 1000): void {
  try {
    // Real path, as the running exports' folders in activeStagingDirs are (the temp
    // path can go through a symlink or junction, e.g. macOS /var -> /private/var).
    const tempDir = fs.realpathSync(app.getPath('temp'));
    for (const name of fs.readdirSync(tempDir)) {
      if (!name.startsWith(STAGING_PREFIX)) continue;
      const dir = path.join(tempDir, name);
      try {
        const stat = fs.statSync(dir);
        if (stat.isDirectory() && Date.now() - stat.mtimeMs > maxAgeMs && !activeStagingDirs.has(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch {
        // Not ours to worry about (permissions, already gone).
      }
    }
  } catch (err) {
    console.warn('[pdf-export] could not check for old temporary folders', err);
  }
}

/**
 * Bytes in the files under `dir` (links not followed), leaving out `except`.
 * Stops counting once past `limit`: the answer is then only "more than that".
 */
function filesSize(dir: string, except: string, limit: number): number {
  let total = 0;
  const pending = [dir];
  while (pending.length && total <= limit) {
    const current = pending.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && full !== except) total += fs.lstatSync(full).size;
      if (total > limit) break;
    }
  }
  return total;
}

/**
 * Refuse, before anything is printed, what Chromium can't print in one go: a page
 * that's too big, or (for a page of its own) more pictures than one PDF can hold.
 * Several pages share one attachments/ folder, so there the pictures can't be
 * told apart by page and aren't counted.
 */
function checkPrintable(pages: string[], staging: string): void {
  for (const page of pages) {
    if (fs.statSync(page).size > PDF_LIMITS.pageBytes) throw new Error(TOO_MUCH_ENGINE_PAGE);
  }
  if (pages.length === 1 && filesSize(staging, pages[0], PDF_LIMITS.pictureBytes) > PDF_LIMITS.pictureBytes) {
    throw new Error(TOO_MANY_PICTURES);
  }
}

/** Remove what this save put in the chosen folder and didn't finish: what's called `*<ending>`, and `folder`. */
function removeUnfinished(chosenDir: string, ending: string, folder?: string): void {
  try {
    const left = fs.readdirSync(chosenDir).filter((name: string) => name.endsWith(ending)).map((name: string) => path.join(chosenDir, name));
    for (const dir of folder ? [folder, ...left] : left) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (err: any) {
    // Without the path: it has the conversation's name in it
    console.warn('[pdf-export] could not remove the unfinished folder of files:', err?.code ?? '');
  }
}

/** One engine call of a PDF save, and the PDFs it makes. */
interface PdfJob {
  method: PdfExportMethod;
  params: any;
  /** Of a "Save all" into separate files: which conversation, its name, and which of its PDFs. */
  chat?: { id: number; name: string; label: string | null };
}

/** planJobs' answer. `separately`: a "Save all" whose conversations are saved (and skipped) one by one. */
interface PdfJobs {
  jobs: PdfJob[];
  splits: PdfSplit[];
  separately: boolean;
}

interface PlanGroup {
  chat_ids: number[];
  split: boolean;
  messages: number;
  images: number;
  estimate: { pages: number; megabytes: number };
  parts: Array<{ label: string | null } & Record<string, unknown>>;
}

/**
 * Ask the engine how this save should be split, and turn that into engine calls.
 * Nothing to split (or a plan that couldn't be made) is the one call asked for,
 * except that a "Save all" into separate files is always a call per conversation,
 * so that one that can't be saved can be skipped.
 */
async function planJobs(
  sidecar: Sidecar,
  method: PdfExportMethod,
  params: any,
): Promise<PdfJobs> {
  const asked = { jobs: [{ method, params }], splits: [], separately: false };
  // A person's history, notes, calls, web history and recovered messages are one PDF each
  if (!PLANNED_METHODS.has(method)) return asked;
  const oneMethod = ONE_CHAT_METHOD[method];
  const merged = !!oneMethod && params.mode === 'merged';
  const chatIds: number[] = oneMethod ? (params.chat_ids || []) : [params.chat_id];
  const separately = !!oneMethod && !merged && chatIds.length > 0;
  const names: Record<string, string> = params.conversation_names || {};
  const nameOf = (chatId: number): string | null => (oneMethod ? names[chatId] : params.display_name) ?? null;
  // One conversation of a "Save all", in its own file(s)
  const oneChat = (chatId: number, part?: PlanGroup['parts'][number]): PdfJob => {
    const { chat_ids: _ids, conversation_names: _names, mode: _mode, ...common } = params;
    return {
      method: oneMethod as PdfExportMethod,
      params: { ...common, chat_id: chatId, display_name: names[chatId], ...(part ? { part } : {}) },
      chat: { id: chatId, name: nameOf(chatId) ?? `#${chatId}`, label: part?.label ?? null },
    };
  };
  let groups: PlanGroup[];
  try {
    const plan = await sidecar.call('plan_pdf_parts', {
      udid: params.udid,
      source: method.includes('whatsapp') ? 'whatsapp' : 'messages',
      chat_ids: chatIds,
      mode: merged ? 'merged' : 'separate',
      date_from: params.date_from,
      date_to: params.date_to,
      query: params.query,
      message_ids: params.message_ids,
    }, PDF_TIMEOUTS.planMs);
    groups = plan?.groups;
  } catch (err) {
    // The save itself then reports whatever is wrong (or works, in one file each).
    console.warn('[pdf-export] could not plan the save', err);
    groups = [];
  }
  if (!Array.isArray(groups) || !groups.some(g => g?.split)) {
    // Each conversation whole, as the plan would have had it (or as asked, with no plan)
    if (!separately) return asked;
    const planned = Array.isArray(groups) && groups.length === chatIds.length
      && groups.every(g => g?.chat_ids?.length === 1 && g.parts?.length === 1);
    return {
      jobs: planned
        ? groups.map(g => oneChat(g.chat_ids[0], g.parts[0]))
        : chatIds.map(chatId => oneChat(chatId)),
      splits: [],
      separately,
    };
  }

  const jobs: PdfJob[] = [];
  const splits: PdfSplit[] = [];
  for (const group of groups) {
    if (group.split) {
      splits.push({
        name: merged ? null : nameOf(group.chat_ids[0]),
        labels: group.parts.map(p => p.label ?? ''),
        messages: group.messages,
        images: group.images,
        estimate: group.estimate,
      });
    }
    if (!separately) {
      for (const part of group.parts) jobs.push({ method, params: { ...params, part } });
      continue;
    }
    for (const part of group.parts) jobs.push(oneChat(group.chat_ids[0], part));
  }
  return { jobs, splits, separately };
}

/** What one engine call printed, and what it said about the save. */
interface JobResult {
  files: string[];
  message_count: number;
  extra: Omit<PdfExportResult, 'files' | 'message_count' | 'splits'>;
}

/**
 * Run one engine call into a fresh temporary folder and print what it wrote.
 * The engine is given the staging folder instead of `output_dir`, and for the
 * files a PDF can't show, the chosen folder as `media_dir`. Their folder gets
 * its name just before the PDF is written, and is removed again if that fails.
 */
async function runJob(
  sidecar: Sidecar,
  job: PdfJob,
  outputDir: string,
  onPrinting?: (page: number, pages: number) => void,
): Promise<JobResult> {
  const unfinished = `.${crypto.randomBytes(4).toString('hex')}.partial`;
  const withFiles = WITH_FILES.has(job.method);
  const staging = newStagingDir();
  activeStagingDirs.add(staging);
  let mediaFolder: string | undefined;
  try {
    const result = await sidecar.call(
      job.method,
      {
        ...job.params, format: 'pdf_source', output_dir: staging,
        ...(withFiles ? { media_dir: outputDir, media_unfinished: unfinished } : {}),
      },
      PDF_TIMEOUTS.saveMs,
    );
    if (result?.error) throw new Error(result.error);
    // Notes say { status: 'error', message }; calls and web history { success: false, error }
    if (result?.status === 'error' || result?.success === false) {
      throw new Error(result.message || 'The export did not finish.');
    }

    const htmlFiles: string[] = result?.file ? [result.file] : (result?.files || []);
    const pages = htmlFiles.map(htmlFile => {
      const resolved = fs.realpathSync(htmlFile);
      if (!isInside(resolved, staging)) throw new Error('Unexpected export file location');
      return resolved;
    });
    checkPrintable(pages, staging);
    const pdfFiles: string[] = [];
    for (const [i, page] of pages.entries()) {
      onPrinting?.(i + 1, pages.length);
      const pdf = await htmlFileToPdf(page);
      if (withFiles && typeof result?.media_folder === 'string' && !mediaFolder) {
        const name = path.basename(result.media_folder);
        mediaFolder = await nameNewFolder(path.join(outputDir, name + unfinished), path.join(outputDir, name));
      }
      pdfFiles.push(writeNewFile(path.join(outputDir, `${path.basename(page, path.extname(page))}.pdf`), pdf));
    }
    // None of its files could be copied (a film too big for that drive): the folder made for them is empty
    if (withFiles && !mediaFolder) removeUnfinished(outputDir, unfinished);
    return {
      files: pdfFiles,
      message_count: result?.message_count ?? 0,
      extra: {
        ...(typeof result?.count === 'number' ? { count: result.count } : {}),
        ...(typeof result?.reaction_count === 'number' ? { reaction_count: result.reaction_count } : {}),
        ...(typeof result?.failed_files === 'number' ? { failed_files: result.failed_files } : {}),
        ...(typeof result?.files_not_in_backup === 'number' ? { files_not_in_backup: result.files_not_in_backup } : {}),
        ...(kindCounts(result?.counts) ? { counts: kindCounts(result?.counts) } : {}),
        ...(mediaCounts(result?.media) ? { media: mediaCounts(result?.media) } : {}),
        ...(partErrors(result?.errors) ? { errors: partErrors(result?.errors) } : {}),
      },
    };
  } catch (err) {
    if (withFiles) removeUnfinished(outputDir, unfinished, mediaFolder);
    throw err;
  } finally {
    activeStagingDirs.delete(staging);
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch (err) {
      console.warn('[pdf-export] could not remove temporary folder', staging, err);
    }
  }
}

type AddedUp = Pick<PdfExportResult, 'reaction_count' | 'failed_files' | 'files_not_in_backup'>;

/** The counts that go for a whole save, over the PDFs it has printed so far. */
function addedUp(a: JobResult['extra'], b: JobResult['extra']): AddedUp {
  const sums: AddedUp = {};
  for (const key of ['reaction_count', 'failed_files', 'files_not_in_backup'] as const) {
    if (a[key] !== undefined || b[key] !== undefined) sums[key] = (a[key] ?? 0) + (b[key] ?? 0);
  }
  return sums;
}

/** A failed call's error in words for people: never "Sidecar call timed out". */
function plainError(err: any): Error {
  if (err?.code === TIMED_OUT) return new Error(NO_PROGRESS);
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Whether a "Save all" can't go on after this error: the engine can't take another call
 * (still busy with one it was given up on, or not running), every later PDF would fail the
 * same way (no room, a folder it can't save in or a drive gone: newFile.ts and
 * python/save_files.py), or printing is broken until the app is reopened.
 */
function stopsTheSave(err: any): boolean {
  if (printingBroken || err?.code === STILL_BUSY || err?.code === NOT_RUNNING) return true;
  const message = String(err?.message ?? err);
  return message.startsWith("There isn't enough space") || message === NOT_ALLOWED || message === UNFINISHED;
}

/**
 * Why a "Save all" didn't save them all, and what to do, for its notice (not_saved_why).
 * The window adds which conversations weren't saved; this names none, as it also goes into
 * problem reports.
 */
function whyNotSaved(err: any, gaveUpWaiting: boolean, noun: string): string {
  const restart = `Quit and reopen OpenExtract, then save the ${noun}s that weren't saved.`;
  if ((err?.code === STILL_BUSY && gaveUpWaiting) || err?.code === TIMED_OUT) {
    return `One ${noun} went an hour without getting any further, so OpenExtract stopped waiting for it, but it's still busy with that one. ${restart}`;
  }
  if (err?.code === NOT_RUNNING) return `Part of OpenExtract stopped working. ${restart}`;
  return plainError(err).message;
}

/**
 * The conversations of a "Save all" that weren't saved, in the order they were to be: a
 * conversation's name, or "Mom (2023, 2024)" when only some of its PDFs weren't.
 */
function notSavedNames(jobs: PdfJob[], failed: Set<number>): string[] {
  const chats = new Map<number, { name: string; pdfs: number; missing: string[] }>();
  jobs.forEach((job, i) => {
    if (!job.chat) return;
    const chat = chats.get(job.chat.id) ?? { name: job.chat.name, pdfs: 0, missing: [] };
    chats.set(job.chat.id, chat);
    chat.pdfs++;
    if (failed.has(i)) chat.missing.push(job.chat.label ?? '');
  });
  return [...chats.values()].filter(c => c.missing.length).map(c =>
    c.missing.length === c.pdfs || !c.missing.every(Boolean) ? c.name : `${c.name} (${c.missing.join(', ')})`);
}

/**
 * Run an engine export as PDF. `params` are the same as for the HTML export;
 * `params.output_dir` is where the PDFs go. A conversation too big for one
 * file is saved as several, one engine call each (planJobs). `onStep` hears
 * which of them it's on, and when each is printed. `onFailed` hears of each PDF
 * of a "Save all" that failed, with the error as it came, for problem reports
 * (it names no conversation).
 */
export async function exportMessagesPdf(
  sidecar: Sidecar,
  method: PdfExportMethod,
  params: any,
  onStep?: (step: PdfStep) => void,
  onFailed?: (method: PdfExportMethod, error: string) => void,
): Promise<PdfExportResult> {
  if (!ALLOWED_METHODS.has(method)) throw new Error(`PDF export is not available for ${method}`);
  const outputDir = params?.output_dir;
  if (!outputDir || !fs.existsSync(outputDir)) throw new Error('Choose a folder to save the PDF in.');
  // Before the engine copies anything: the PDF couldn't be printed anyway
  if (printingBroken) throw new Error(PDFS_NEED_RESTART);

  const { jobs, splits, separately } = await planJobs(sidecar, method, params);
  const kind = method.includes('whatsapp') ? 'whatsapp' : 'messages';
  const noun = kind === 'whatsapp' ? 'chat' : 'conversation';
  const files: string[] = [];
  let messageCount = 0;
  let extra: JobResult['extra'] = {};
  // Of a "Save all": the jobs it went on without, the first one's error, whether the engine was
  // given up on, and whether it's still busy with the last one that was (sidecar.ts)
  const failed = new Set<number>();
  let firstError: Error | null = null;
  let gaveUpWaiting = false;
  let stillOnIt: any = null;
  for (const [i, job] of jobs.entries()) {
    const report = (printing?: PdfStep['printing']) => {
      onStep?.({ kind: STEP_KIND[method] ?? kind, part: i + 1, parts: jobs.length, ...(printing ? { printing } : {}) });
    };
    try {
      report();
      // A split save's parts are one PDF each; only a "Save all" asked for in one call prints several
      const done = await runJob(sidecar, job, outputDir,
        (page, pages) => report({ file: i + page, files: jobs.length + pages - 1 }));
      files.push(...done.files);
      messageCount += done.message_count;
      extra = { ...extra, ...done.extra, ...addedUp(extra, done.extra) };
      stillOnIt = null;
    } catch (err: any) {
      if (separately) onFailed?.(job.method, String(err?.message ?? err));
      if (separately && !stopsTheSave(err)) {
        // This conversation can't be saved now, but the next one can (OE-351). If the engine
        // was given up on, it's still busy with this one, and the next waits for it to finish
        // (sidecar.ts), five minutes at most: then that one stops the save (STILL_BUSY).
        console.warn(`[pdf-export] PDF ${i + 1} of ${jobs.length} wasn't saved:`, err?.code ?? '', String(err?.message ?? err));
        failed.add(i);
        firstError ??= plainError(err);
        gaveUpWaiting ||= err?.code === TIMED_OUT;
        stillOnIt = err?.code === TIMED_OUT ? err : null; // any other answer is the engine's: it's done
        continue;
      }
      // Parts already saved stay saved: say so, so nobody saves them again.
      if (files.length === 0) throw plainError(err);
      if (separately) {
        for (let rest = i; rest < jobs.length; rest++) failed.add(rest);
        return {
          files, message_count: messageCount, splits, ...extra,
          not_saved: notSavedNames(jobs, failed), not_saved_why: whyNotSaved(err, gaveUpWaiting, noun),
        };
      }
      const message = plainError(err).message.replace(/\.?$/, '.');
      throw new Error(`${message} The first ${files.length === 1 ? 'PDF was' : `${files.length} PDFs were`} saved before this happened.`);
    }
  }
  // Nothing saved at all: as if it were one conversation that couldn't be
  if (files.length === 0 && firstError) throw firstError;
  if (!failed.size) return { files, message_count: messageCount, splits, ...extra };
  return {
    files, message_count: messageCount, splits, ...extra, not_saved: notSavedNames(jobs, failed),
    // The last one was given up on, and the engine hasn't finished it yet
    ...(stillOnIt ? { not_saved_why: whyNotSaved(stillOnIt, true, noun) } : {}),
  };
}

export { safeBaseName };

/**
 * Print a page the window built (the Timeline, saved as a PDF) to
 * `<outputDir>/<baseName>.pdf`, or "<baseName> (2).pdf" when that exists. The
 * page is printed exactly as the engine's are: in the hidden window with no
 * JavaScript, no network and no files outside its own staging folder, which
 * is deleted afterwards.
 */
export async function exportHtmlToPdf(html: unknown, outputDir: unknown, baseName: unknown): Promise<{ file: string }> {
  if (typeof html !== 'string') throw new Error('There was no page to save as a PDF.');
  if (html.length > PDF_LIMITS.pageChars) throw new Error(TOO_MUCH_PAGE);
  if (typeof outputDir !== 'string' || !outputDir || !fs.existsSync(outputDir)) throw new Error('Choose a folder to save the PDF in.');
  if (printingBroken) throw new Error(PDFS_NEED_RESTART);

  const target = path.join(outputDir, `${safeBaseName(baseName)}.pdf`);
  const staging = newStagingDir();
  activeStagingDirs.add(staging);
  try {
    const page = path.join(staging, 'page.html');
    try {
      fs.writeFileSync(page, html, 'utf-8');
    } catch (err) {
      throw writeError(err, NO_ROOM_FOR_PDF);
    }
    return { file: writeNewFile(target, await htmlFileToPdf(page)) };
  } finally {
    activeStagingDirs.delete(staging);
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch (err) {
      console.warn('[pdf-export] could not remove temporary folder', staging, err);
    }
  }
}
