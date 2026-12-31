// Saving voicemails: which ones are picked on the Voicemail screen, and what the "saved"
// notice says. The engine makes an MP3 of each recording and keeps the iPhone's own file
// beside it (python/voicemail_audio.py, OE-385).
import { plural } from './saveData';

/** What export_voicemails returns (python/voicemail.py). */
export interface VoicemailSaveResult {
  exported: number;
  path?: string;
  /** How many of the saved ones are in each of the Phone app's lists. */
  lists?: { voicemail?: number; spam?: number; deleted?: number };
  /** Voicemails whose recording isn't in the backup. */
  no_recording?: number;
  /** Recordings that couldn't be made into an MP3: only the iPhone's own file was saved. */
  not_converted?: number;
}

/**
 * The notice under "Saved 12 voicemails": what the files are and where. A voicemail without its
 * recording, or with one that's only the iPhone's own file, is said, rather than letting
 * "Saved N voicemails" stand for an MP3 of each (OE-342/343).
 */
export function voicemailSaveDetail(result: VoicemailSaveResult): string {
  const missing = result.no_recording ?? 0;
  const kept = result.not_converted ?? 0;
  const mp3s = result.exported - missing - kept;
  const { voicemail = 0, spam = 0, deleted = 0 } = result.lists ?? {};
  const parts: string[] = [];
  if (mp3s > 0) {
    const where = !spam && !deleted ? ''
      : !voicemail && !deleted ? ', in a Spam folder'
        : !voicemail && !spam ? ', in a Deleted folder'
          : ', with spam and deleted ones in their own folders';
    parts.push(`MP3 files${where}. The iPhone's originals are in the Original AMR folder`);
  }
  if (kept) {
    parts.push(`${kept.toLocaleString()} couldn't be made into an MP3, so ${kept === 1 ? "it's" : "they're"} saved only as the iPhone's own ${kept === 1 ? 'file' : 'files'}, in the Original AMR folder`);
  }
  if (missing) {
    parts.push(`${missing.toLocaleString()} had no recording in the backup, so ${missing === 1 ? "it's" : "they're"} in voicemails.csv without audio`);
  }
  return parts.join('. ');
}

/**
 * Beside the list while picking: how many are picked, or how to pick. Picks stay when a search
 * hides them, as ticked chats do in Messages, so any it hides (`hidden`) are said: Save saves them too.
 */
export function voicemailPickingHint(picked: number, hidden = 0): string {
  if (picked === 0) return 'Click the voicemails to save. Shift-click selects every one in between.';
  const words = `${plural(picked, 'voicemail')} selected`;
  return hidden > 0 ? `${words}, ${hidden.toLocaleString()} not in this search` : words;
}
