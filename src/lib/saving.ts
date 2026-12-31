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
  chat_media: ['messages', 'whatsapp'], person: ['timeline'], bundle: ['export'],
};

export interface Save {
  id: number;
  area: FeedbackArea;
  /** Whether the folder has been chosen: until then the person is still in the dialogs. */
  started: boolean;
  /** Whether it has run long enough to show. */
  due: boolean;
  counts: ExportProgress | null;
  chats: ChatSave;
  /** Whether it's a PDF: once the engine is done with it, it still has to be made. */
  pdf: boolean;
  /** Which PDF is being made. */
  printing: { file: number; files: number } | null;
}

export function newSave(id: number, area: FeedbackArea): Save {
  return { id, area, started: false, due: false, counts: null, chats: NO_CHAT_SAVE, pdf: false, printing: null };
}

export const isChats = (area: FeedbackArea): area is 'messages' | 'whatsapp' => area === 'messages' || area === 'whatsapp';

/** `save` brought up to date; the same object if the notification isn't about it. */
export function saveAfter(save: Save, notification: Notification): Save {
  if (!save.started) return save;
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

/** The folder or file was chosen for the save just begun, so the time it takes counts from now. */
export function savePlaceChosen(): void {
  const save = [...saves].reverse().find(s => !s.started);
  if (!save) return;
  const change = (now: Partial<Save>) => set(saves.map(s => (s.id === save.id ? { ...s, ...now } : s)));
  change({ started: true });
  setTimeout(() => change({ due: true }), SHOW_AFTER_MS);
}

export function watchSaves(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

export const currentSaves = (): Save[] => saves;
