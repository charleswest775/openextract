/**
 * A chat's Media view (MessageExplorer's Messages | Media switch): every file
 * sent in one Messages conversation or WhatsApp chat, from the engine's
 * list_chat_media, newest first. The view shows one kind at a time (Photos &
 * videos, Documents, Voice messages), each grouped by month, so someone
 * looking for an old PDF from a group (in-app report OE-264) or every photo
 * from one person finds it without scrolling the whole chat.
 *
 * Stickers aren't shown: they're part of a conversation, not something sent
 * to keep, and WhatsApp's own media view leaves them out too. Save all still
 * saves them, as it saves every file the chat has.
 */
import type { HowTo } from './missingData';
import { attachmentKind, type AttachmentKind, type MediaSource } from './whatsapp';
import type { TimelineAttachment } from '../types/timeline';

/** One file, as list_chat_media gives it: its message's id, date and sender, and the attachment. */
export interface ChatMediaItem {
  message_id: number;
  date: string | null;
  is_from_me: boolean;
  sender: string;
  sender_handle?: string | null;
  /** "attachment" or "audio" (Messages); WhatsApp's type: "image", "document", ... */
  message_type: string;
  /** WhatsApp: the caption sent with it. */
  text?: string | null;
  attachment: TimelineAttachment;
}

export interface ChatMediaResult {
  items?: ChatMediaItem[];
  total?: number;
  error?: string;
  empty_reason?: string;
}

/** What the view sorts files into, in the order its buttons show them. */
export type MediaKind = 'photos' | 'documents' | 'voice';
export const MEDIA_KINDS: MediaKind[] = ['photos', 'documents', 'voice'];

/** What photos and videos are called, one of them and several. */
export type PictureWords = [one: string, many: string];

/** Only photos or only videos are called that: "Photos and videos 16" left people unsure whether anyone had sent a video. */
export function pictureWords(videos: number | undefined, total: number): PictureWords {
  if (total > 0 && videos === 0) return ['photo', 'photos'];
  if (total > 0 && videos === total) return ['video', 'videos'];
  return ['photo or video', 'photos and videos'];
}

/** The same for the files the view has under photos and videos, whether or not the backup has them. */
export function picturesShown(items: ChatMediaItem[], source: MediaSource): PictureWords {
  return pictureWords(items.filter(i => itemKind(i, source) === 'video').length, items.length);
}

/** "Photos", "Videos" or "Photos & videos", "Documents", "Voice messages". */
export function mediaKindName(kind: MediaKind, [, pictures]: PictureWords): string {
  if (kind === 'photos') return (pictures[0].toUpperCase() + pictures.slice(1)).replace(' and ', ' & ');
  return kind === 'documents' ? 'Documents' : 'Voice messages';
}

/** "Photos & videos 19, Documents 3": what the view's buttons say, for a screen reader, without the kinds there are none of. */
export function mediaCounts(byKind: Record<MediaKind, ChatMediaItem[]>, pictures: PictureWords): string {
  return MEDIA_KINDS.filter(k => byKind[k].length > 0).map(k => `${mediaKindName(k, pictures)} ${byKind[k].length.toLocaleString()}`).join(', ')
    || 'No photos, videos or files';
}

/** What the file is, as a chat bubble would draw it. */
export function itemKind(item: ChatMediaItem, source: MediaSource): AttachmentKind {
  return attachmentKind(item.attachment, item.message_type, source);
}

/**
 * Which part of the view a file is in, or null for one it doesn't show (a
 * sticker). Sounds that aren't voice messages (a song someone sent) are
 * documents, as WhatsApp files them.
 */
export function mediaKindOf(item: ChatMediaItem, source: MediaSource): MediaKind | null {
  switch (itemKind(item, source)) {
    case 'image':
    case 'gif':
    case 'video':
      return 'photos';
    case 'voice':
      return 'voice';
    case 'sticker':
      return null;
    default:
      return 'documents';
  }
}

/** The files of each kind, newest first as the engine gave them. */
export function sortByKind(items: ChatMediaItem[], source: MediaSource): Record<MediaKind, ChatMediaItem[]> {
  const out: Record<MediaKind, ChatMediaItem[]> = { photos: [], documents: [], voice: [] };
  for (const item of items) {
    const kind = mediaKindOf(item, source);
    if (kind) out[kind].push(item);
  }
  return out;
}

/** The kind the view opens on: photos and videos when there are any, else the first kind there is. */
export function firstKind(byKind: Record<MediaKind, ChatMediaItem[]>): MediaKind {
  return MEDIA_KINDS.find(k => byKind[k].length > 0) ?? 'photos';
}

export interface MonthGroup {
  key: string;
  /** "December 2026", or "No date". */
  label: string;
  items: ChatMediaItem[];
}

/**
 * The files by the month they were sent in this computer's time zone, newest
 * month first, keeping the order they came in. Files with no date go last.
 */
export function groupByMonth(items: ChatMediaItem[], locale?: string): MonthGroup[] {
  const groups = new Map<string, MonthGroup>();
  const undated: ChatMediaItem[] = [];
  for (const item of items) {
    const t = item.date ? Date.parse(item.date) : NaN;
    if (!Number.isFinite(t)) {
      undated.push(item);
      continue;
    }
    const d = new Date(t);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    let group = groups.get(key);
    if (!group) {
      const label = d.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
      group = { key, label, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  const out = [...groups.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  if (undated.length > 0) out.push({ key: 'undated', label: 'No date', items: undated });
  return out;
}

/** Whether the file is in the backup (a file the engine says nothing about is). */
export function inBackup(item: ChatMediaItem): boolean {
  return item.attachment.available !== false;
}

/**
 * Under the buttons, when some of what's shown isn't in the backup:
 * "3 of these aren't in this backup", or null.
 */
export function notInBackupLine(items: ChatMediaItem[]): string | null {
  const gone = items.filter(i => !inBackup(i)).length;
  if (gone === 0) return null;
  if (gone === items.length) {
    return gone === 1 ? "This file isn't in this backup." : `None of these ${gone.toLocaleString()} files are in this backup.`;
  }
  return gone === 1 ? "1 of these isn't in this backup." : `${gone.toLocaleString()} of these aren't in this backup.`;
}

/**
 * Behind "How to get them" after notInBackupLine: why a chat's files can be missing, and what
 * can bring one into a backup. A backup has only what was on the iPhone: WhatsApp shows a
 * preview of a file it hasn't downloaded, and Messages in iCloud can keep older ones only in
 * iCloud (the help answers whatsapp-files-not-in-backup and pictures-only-in-icloud). WhatsApp
 * can't always download an old one, and never one deleted in its Manage storage ("You won't be
 * able to redownload it from the chat it was in", faq.whatsapp.com/5503646096388294).
 */
export function notInBackupHowTo(source: MediaSource): HowTo {
  return source === 'whatsapp' ? WHATSAPP_HOW_TO : MESSAGES_HOW_TO;
}

const WHATSAPP_HOW_TO: HowTo = {
  why: "A backup has only the files that were on the iPhone. WhatsApp shows a preview of a photo, video or document it hasn't downloaded.",
  steps: [
    'In WhatsApp on the iPhone, open the chat and tap the file to download it.',
    'Back up the iPhone again, then open the new backup.',
  ],
  also: "If WhatsApp can't download it any more, because it's old or was deleted to free up space, ask whoever sent it to send it again.",
};

// Download Attachments, with 30 Days or Download All, is in recent iOS only (sixcolors.com,
// 2026-11-30; Apple's own pages don't mention it), hence "if".
const MESSAGES_HOW_TO: HowTo = {
  why: 'A backup has only the files that were on the iPhone. With Messages in iCloud turned on, the iPhone can keep older pictures and files only in iCloud.',
  steps: [
    'On the iPhone, open the conversation and tap each picture or file you want, to download it.',
    "To get them all at once, look in Settings > your name > iCloud > Messages. If there's a Download Attachments setting, "
      + 'choose Download All, then leave the iPhone on its charger and Wi-Fi until they\'ve arrived. It needs room for them.',
    'Back up the iPhone again, then open the new backup.',
  ],
};

/** The photos and videos the viewer steps through: the ones in the backup, in the order shown. */
export function steppable(items: ChatMediaItem[], source: MediaSource): ChatMediaItem[] {
  return items.filter(i => inBackup(i) && mediaKindOf(i, source) === 'photos');
}

/** "3 of 120" in the viewer, or '' when there's only the one. */
export function positionText(at: number, count: number): string {
  return count > 1 && at >= 0 ? `${(at + 1).toLocaleString()} of ${count.toLocaleString()}` : '';
}

/** What save_chat_media reports. */
export interface ChatMediaSaveResult {
  exported: number;
  already_there: number;
  not_in_backup: number;
  errors: number;
  /** The "<chat> media" folder, or null when there was nothing to copy. */
  folder: string | null;
  /** The save stopped (no room, a folder it can't write to); what was saved before stays. */
  error?: string;
}

/** The notice after a save: "10 saved · 2 were already in that folder · 3 not in this backup". */
export function mediaSaveSummary(r: ChatMediaSaveResult): string {
  const there = r.already_there ?? 0;
  const parts = [`${((r.exported ?? 0) - there).toLocaleString()} saved`];
  if (there > 0) parts.push(there === 1 ? '1 was already in that folder' : `${there.toLocaleString()} were already in that folder`);
  if (r.not_in_backup) parts.push(`${r.not_in_backup.toLocaleString()} not in this backup`);
  if (r.errors) parts.push(`${r.errors.toLocaleString()} couldn't be copied`);
  return parts.join(' · ');
}

/** What save_chat_pictures reports: the same, with how many chats the saved photos and videos came from. */
export interface ChatPicturesResult extends ChatMediaSaveResult {
  chats: number;
  /** How many were videos, of all that were sent: those not in this backup too. */
  videos?: number;
}

/**
 * The notice after saving only the photos and videos of one or more chats. `from` is whose
 * they are: a chat's name, or "43 conversations".
 *   "Saved 460 photos and videos", "From 43 conversations · 12 not in this backup"
 */
export function picturesSaved(r: ChatPicturesResult, from: string): { title: string; detail: string } {
  const [one, many] = pictureWords(r.videos, r.exported + r.not_in_backup + r.errors);
  const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const saved = r.exported - r.already_there;
  const parts: string[] = [];
  if (r.exported > 0) parts.push(`From ${from}`);
  if (saved > 0 && r.already_there > 0) parts.push(`${r.already_there.toLocaleString()} more ${r.already_there === 1 ? 'was' : 'were'} already in that folder`);
  if (r.not_in_backup > 0) parts.push(`${r.not_in_backup.toLocaleString()} not in this backup`);
  if (r.errors > 0) parts.push(`${r.errors.toLocaleString()} couldn't be copied`);
  const title = saved > 0 ? `Saved ${count(saved)}`
    : r.exported > 0 ? `${count(r.exported)} ${r.exported === 1 ? 'was' : 'were'} already saved there` : 'Nothing saved';
  return { title, detail: parts.length > 0 ? parts.join(' · ') : 'There are no photos or videos to save here' };
}

/** "Saving 3 of 12 files…", counting the file it's on. */
export function mediaSaveProgress(done: number, total: number): string {
  const current = Math.min(done + 1, total);
  return `Saving ${current.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}…`;
}

/** What Save on the Media view is called: "Save 120 photos", "Save 1 document". */
export function saveShownLabel(kind: MediaKind, count: number, pictures: PictureWords): string {
  if (count === 0) return 'Save';
  const n = count.toLocaleString();
  if (kind === 'photos') return `Save ${n} ${count === 1 ? pictures[0] : pictures[1].replace(' and ', ' & ')}`;
  if (kind === 'documents') return `Save ${n} ${count === 1 ? 'document' : 'documents'}`;
  return `Save ${n} ${count === 1 ? 'voice message' : 'voice messages'}`;
}
