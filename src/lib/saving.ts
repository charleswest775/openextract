/**
 * The saves under way, for the one progress card every save shows (SavingCard in Notices.tsx).
 * What the card says is in savingWords.ts. useSaveAction adds each, whatever it saves, so no screen has a progress line of its own, and
 * the card stays when the person goes to another screen (Charles, 2026-12-31: every save that
 * takes more than a couple of seconds, the same for every kind of data).
 */
import { chatSaveAfter, exportProgressFor, NO_CHAT_SAVE, type ChatSave, type ExportProgress } from './exportProgress';
import type { FeedbackArea } from './feedback';

/** How long a save runs before its progress shows: a quick one only says that it's saved. */
export const SHOW_AFTER_MS = 2000;

type Notification = { method?: string; params?: Record<string, any> } | null | undefined;

/** The engine's kinds of export.progress, and which screens' saves send each. */
const SENT_BY: Record<string, FeedbackArea[]> = {
  photos: ['photos'], voicemail: ['voicemail'], voice_memos: ['voice_memos'], notes: ['notes'], files: ['files'],
  chat_media: ['messages', 'whatsapp'],
  chat_pictures: ['messages', 'whatsapp', 'timeline'], chat_lookup: ['messages', 'whatsapp', 'timeline'],
  person: ['timeline'], bundle: ['export'],
};

export interface Save {
  id: number;
  area: FeedbackArea;
  /** Whether the computer's own window for choosing a folder or file is up, or on its way. */
  choosing: boolean;
  /** Whether the folder has been chosen: until then the person is still in the dialogs, and nothing is being saved. */
  started: boolean;
  /** Whether it has run long enough to show. */
  due: boolean;
  counts: ExportProgress | null;
  chats: ChatSave;
  /** Whether it's a PDF: once the engine is done with it, it still has to be made. */
  pdf: boolean;
  /** Which PDF is being made. */
  printing: { file: number; files: number } | null;
  /** Save everything: the kind of data it's on, which is saved as on its own screen. */
  part?: SavePart;
  /** What the person has asked for since that has to wait for this save, such as opening another backup. */
  waiting?: string;
}

/** One kind of data in Save everything (saveEverything.ts). */
export interface SavePart {
  /** "Photos and videos" */
  label: string;
  /** Which it is, from 1, of how many. */
  n: number;
  of: number;
  /** How much of the whole save was done before it, and how much it is, each 0 to 1. */
  before: number;
  share: number;
  /** The save of that kind, with its own progress. */
  save: Save;
  /** The person asked it to stop once this part is done. */
  stopping: boolean;
}

export function newSave(id: number, area: FeedbackArea): Save {
  return { id, area, choosing: false, started: false, due: false, counts: null, chats: NO_CHAT_SAVE, pdf: false, printing: null };
}

export const isChats = (area: FeedbackArea): area is 'messages' | 'whatsapp' => area === 'messages' || area === 'whatsapp';

/** `save` brought up to date; the same object if the notification isn't about it. */
export function saveAfter(save: Save, notification: Notification): Save {
  if (!save.started) return save;
  if (save.part) {
    const inner = saveAfter(save.part.save, notification);
    return inner === save.part.save ? save : { ...save, part: { ...save.part, save: inner } };
  }
  if (isChats(save.area)) {
    const chats = chatSaveAfter(save.chats, save.area, notification);
    if (chats !== save.chats) return { ...save, chats, counts: null };
  }
  const kind = notification?.params?.kind;
  if (notification?.method === 'pdf.progress' && !isChats(save.area)) {
    const area = SENT_BY[kind]?.[0] ?? kind;
    if (area !== save.area) return save;
    return { ...save, pdf: true, printing: notification.params?.printing ?? null };
  }
  const counts = SENT_BY[kind]?.includes(save.area) ? exportProgressFor(kind, notification) : null;
  return counts ? { ...save, counts, printing: null } : save;
}

// ── The saves under way ──────────────────────────────────────────────────────

let saves: Save[] = [];
let lastId = 0;
let stopListening: (() => void) | undefined;
const watchers = new Set<() => void>();

function set(next: Save[]) {
  saves = next;
  watchers.forEach(w => w());
}

/** A save has begun, with its dialogs. Returns what to call when it's over, however it went. */
export function beginSave(area: FeedbackArea): () => void {
  const id = ++lastId;
  stopListening ??= window.openextract?.onNotification?.(notification => {
    const next = saves.map(s => saveAfter(s, notification));
    if (next.some((s, i) => s !== saves[i])) set(next);
  });
  set([...saves, newSave(id, area)]);
  return () => {
    set(saves.filter(s => s.id !== id));
    if (!saves.length) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** The save still in its dialogs: the last one begun, as they take the window. */
const inDialogs = () => [...saves].reverse().find(s => !s.started);

function change(save: Save, now: Partial<Save>) {
  set(saves.map(s => (s.id === save.id ? { ...s, ...now } : s)));
}

/**
 * The computer's window for choosing where to save is about to open for the save just begun.
 * It can take a moment, and until it does nothing else on screen changes, so the card says what
 * to do (SavingCards in Notices.tsx).
 */
export function savePlaceAsked(): void {
  const save = inDialogs();
  if (save) change(save, { choosing: true });
}

/** The folder or file was chosen for the save just begun, so the time it takes counts from now. */
export function savePlaceChosen(): void {
  const save = inDialogs();
  if (!save) return;
  change(save, { choosing: false, started: true });
  setTimeout(() => change(save, { due: true }), SHOW_AFTER_MS);
}

/**
 * What can't be done in the middle of a save, and what the save's card says of it. The screens themselves
 * are answered then (python/main.py, _answer_meanwhile).
 */
const WAITS: [RegExp, string][] = [
  [/^(open_backup|validate_password)$/, 'The backup you chose opens when this is done.'],
  [/^backup\.list_devices$/, 'OpenExtract looks for your iPhone when this is done.'],
  [/^backup\.start$/, 'The backup of your iPhone starts when this is done.'],
];

/** The engine has been asked for this: when a save is in its way, its card says so until the returned function is called. */
export function askedDuringSave(method: string, params?: { quiet?: boolean }): () => void {
  const words = WAITS.find(([which]) => which.test(method))?.[1];
  const first = saves.find(s => s.started);
  if (!words || !first || params?.quiet) return () => {};
  change(first, { waiting: words });
  return () => change(first, { waiting: undefined });
}

/** Whether `save` is behind another one: the engine does one save at a time. */
export const isBehind = (save: Save, all: Save[]): boolean =>
  save.started && !save.counts && !save.part && !save.printing && all.some(s => s.started && s.id < save.id);

/** Whether a save is still waiting for the person to say where: it isn't saving yet, so no button says it is. */
export const waitingForPlace = (): boolean => !!inDialogs();

export function watchSaves(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

export const currentSaves = (): Save[] => saves;

/**
 * For Save everything, the save that has just had its folder chosen: `on` says which part it has
 * gone on to, and `stopAsked` whether the person asked it to stop there.
 */
export function partsOfSave(area: FeedbackArea): {
  on: (part: Omit<SavePart, 'save' | 'stopping'>, area: FeedbackArea) => void;
  stopAsked: () => boolean;
} {
  const id = [...saves].reverse().find(s => s.started && s.area === area)?.id;
  const mine = () => saves.find(s => s.id === id);
  return {
    on: (part, of) => set(saves.map(s => (s.id === id
      ? { ...s, part: { ...part, save: { ...newSave(s.id, of), started: true }, stopping: s.part?.stopping ?? false } } : s))),
    stopAsked: () => mine()?.part?.stopping ?? false,
  };
}

/** Stop Save everything once the part it's on is done: the engine can't leave one halfway. */
export function stopAfterPart(id: number): void {
  set(saves.map(s => (s.id === id && s.part ? { ...s, part: { ...s.part, stopping: true } } : s)));
}

/** Whether Save everything is running, wherever it was started from: there's one at a time. */
export const savingEverything = (): boolean => saves.some(s => s.part);
