/**
 * What a sound sent in a chat is called when it's saved from its player's own Download, the only way to save
 * just one: Chromium names that file by the player's `title`, and without one it's a random name (and, on
 * Linux, one with no ending).
 */
import { cleanFileName, documentName, splitExtension, type AttachmentKind } from './whatsapp';

/** When a file was sent and by whom, as messages and a chat's files carry it. */
export interface Sent {
  date: string | null;
  is_from_me: boolean;
  sender: string;
}

// By the type of what the player holds
const ENDINGS: Record<string, string> = {
  'audio/wav': '.wav', 'audio/ogg': '.ogg', 'audio/opus': '.opus', 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3',
  'audio/mp4': '.m4a', 'audio/m4a': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac',
};
const SOUND = /^\.(ogg|oga|opus|m4a|mp3|aac|wav|flac)$/i;
// "3d9bf4d4-1a2a-ee01-e4de-2c166b51368a", as WhatsApp names its files
const NO_NAME = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;

// What a file's name can't hold on one system or another
const plain = (text: string) => cleanFileName(text).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
const two = (n: number) => String(n).padStart(2, '0');

/**
 * "Lucía Navarro 2026-06-06 11.43.ogg": who sent it and when, in local time, as the saves name a chat's photos
 * (python/chat_media.py, picture_name). A song sent under a name of its own keeps it. `type` is that of the
 * sound in the player, which isn't always the file's: an iMessage voice message plays as a WAV.
 */
export function soundName(
  attachment: { transfer_name: string; filename: string }, kind: AttachmentKind, type: string, sent?: Sent,
): string {
  const own = splitExtension(documentName(attachment));
  const ending = ENDINGS[type.split(';')[0].trim().toLowerCase()] ?? (SOUND.test(own.ext) ? own.ext.toLowerCase() : '');
  const stem = plain(own.stem);
  if (kind === 'audio' && stem && !NO_NAME.test(stem)) return stem + ending;
  const who = (sent?.is_from_me ? 'Me' : plain(sent?.sender ?? '')) || (kind === 'voice' ? 'Voice message' : 'Audio');
  const at = new Date(sent?.date ?? NaN);
  const when = isNaN(at.getTime()) ? ''
    : ` ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}`;
  return `${who}${when}${ending}`;
}
