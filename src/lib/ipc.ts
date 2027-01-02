/**
 * IPC client for communicating with the Python sidecar via Electron.
 * In dev mode without Electron, falls back to mock data.
 */
import { askPriceFirst } from './payItForward';
import { askedDuringSave, savePlaceAsked, savePlaceChosen } from './saving';
import type { BackupPlace } from './backupSetup';

const isElectron = typeof window !== 'undefined' && window.openextract;

/**
 * The engine can't answer now: this call ran out of time, or the engine is still busy with
 * one that did (electron/sidecar.ts). Another call would only wait behind it, or be refused.
 */
export function engineCantAnswer(error: unknown): boolean {
  return ranOutOfTime(error) || /^OpenExtract is still busy with /.test(errorText(error));
}

/** This call ran out of time: the engine is still at it (electron/sidecar.ts, giveUp). */
export function ranOutOfTime(error: unknown): boolean {
  return /^Sidecar call timed out:/.test(errorText(error));
}

const errorText = (error: unknown) => String((error as any)?.message ?? error ?? '');

/** Chat ids of a backup's conversations whose reading ran out of time before, by kind (electron/slowReads.ts). */
export async function slowReadsFor(udid: string): Promise<{ message: number[]; whatsapp: number[] }> {
  const none = { message: [] as number[], whatsapp: [] as number[] };
  if (!isElectron || typeof window.openextract.slowReads !== 'function') return none;
  try {
    const slow = await window.openextract.slowReads(udid);
    return { message: slow?.message ?? [], whatsapp: slow?.whatsapp ?? [] };
  } catch {
    return none;
  }
}

export async function sidecarCall<T = any>(method: string, params: any = {}): Promise<T> {
  if (!isElectron) {
    console.warn(`[Mock] sidecar.${method}`, params);
    throw new Error('Not running in Electron. Start with: npm run dev');
  }

  const answered = askedDuringSave(method, params);
  const result = await window.openextract.call(method, params).finally(answered);
  if (!result.success) {
    throw new Error(result.error || 'Unknown error');
  }
  return result.data as T;
}

/**
 * The engine exports that can be printed to PDF (electron/pdfExport.ts): each writes a
 * print-ready page that Electron prints with Chromium.
 */
export type PdfExportMethod =
  | 'export_conversation' | 'export_conversations' | 'export_whatsapp_chat' | 'export_whatsapp_chats'
  | 'export_person' | 'export_notes' | 'export_calls' | 'export_browser_history' | 'export_recovered_messages';

/**
 * A conversation whose PDF was split by year because one file would have been too
 * big (python/pdf_parts.py; the same shape as PdfSplit in electron/pdfExport.ts).
 */
export interface PdfSplit {
  /** The conversation's name, or null for everything saved into one file ("merged"). */
  name: string | null;
  /** The parts, in order: "2023", "2019–2021", "Jan–Jun 2024". */
  labels: string[];
  messages: number;
  images: number;
  /** About how big one PDF of all of it would have been. */
  estimate: { pages: number; megabytes: number };
}

/** What a PDF save wrote: the PDFs, the engine's message count, and its record count when it gives one. */
export interface PdfExportResult {
  files: string[];
  message_count: number;
  /** Messages: the reactions in it too, which aren't messages. */
  reaction_count?: number;
  /** Conversations split into several PDFs; empty when each fit in one file. */
  splits: PdfSplit[];
  count?: number;
  /** export_person: how many files were copied (`recordings` of them voicemails'), weren't in the backup, or couldn't be copied. */
  media?: { copied: number; not_in_backup: number; failed: number; recordings?: number };
  /** export_person: how many of each kind it saved: { message: 3876, call: 14 }. */
  counts?: Record<string, number>;
  /** export_person: the parts that couldn't be read, by kind. */
  errors?: Record<string, string>;
  /** A "Save all": the conversations or chats that weren't saved, by name ("Mom (2023)" when only some of its PDFs weren't). */
  not_saved?: string[];
  /** Why they weren't and what to do, when it's more than saving them again. Names no conversation. */
  not_saved_why?: string;
}

/** Save an engine export (conversations, chats, notes, calls…) as PDF. Resolves to the PDF paths written. */
export async function exportMessagesPdf(method: PdfExportMethod, params: any): Promise<PdfExportResult> {
  if (!isElectron) {
    throw new Error('Not running in Electron. Start with: npm run dev');
  }
  const result = await window.openextract.exportPdf(method, params);
  if (!result.success || !result.data) {
    throw new Error(result.error || 'PDF export failed');
  }
  return result.data;
}

/**
 * Print a page the window built (the Timeline's saved page) to `<outputDir>/<baseName>.pdf`,
 * or "<baseName> (2).pdf" when that exists. Resolves to the PDF's path.
 */
export async function exportHtmlPdf(html: string, outputDir: string, baseName: string): Promise<{ file: string }> {
  if (!isElectron) {
    throw new Error('Not running in Electron. Start with: npm run dev');
  }
  const result = await window.openextract.exportHtmlPdf(html, outputDir, baseName);
  if (!result.success || !result.data) {
    throw new Error(result.error || 'PDF export failed');
  }
  return result.data;
}

export async function selectFolder(): Promise<string | null> {
  if (!isElectron) return null;
  return window.openextract.selectFolder();
}

export async function saveFolder(options?: { title?: string; startIn?: string }): Promise<string | null> {
  if (!isElectron) return null;
  return window.openextract.saveFolder(options);
}

/** Where a backup goes and the room there; without a folder, the one to start on. null when it can't be told. */
export async function backupPlace(folder?: string): Promise<BackupPlace | null> {
  if (!isElectron || !window.openextract.backupPlace) return null;
  try {
    return await window.openextract.backupPlace(folder);
  } catch {
    return folder ? { folder, freeBytes: null } : null; // the room is only shown: never in the way of the backup
  }
}

/** The cloud storage app, such as "OneDrive", that syncs `folder`, or null. */
export async function syncedFolder(folder: string): Promise<string | null> {
  if (!isElectron || !window.openextract.syncedFolder) return null;
  try {
    return await window.openextract.syncedFolder(folder);
  } catch {
    return null; // only a warning: never in the way of the backup
  }
}

/**
 * The folder for a save out of a backup: on the first save of a run, "What's this worth to
 * you?" comes first (askPriceFirst), then the folder picker. null when the person backs out of
 * either, which every caller already treats like closing the picker.
 */
export async function exportFolder(): Promise<string | null> {
  if (!(await askPriceFirst())) return null;
  savePlaceAsked();
  const folder = await saveFolder();
  if (folder) savePlaceChosen();
  return folder;
}
