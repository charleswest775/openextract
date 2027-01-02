// Saving voicemails: which ones are picked on the Voicemail screen, and what the "saved"
// notice says. The engine makes an MP3 of each recording and keeps the iPhone's own file
// too (python/voicemail_audio.py, OE-385), in one folder with a page to play them on.
import { plural } from './saveData';

/** What export_voicemails returns (python/voicemail.py). */
export interface VoicemailSaveResult {
  exported: number;
  /** The new folder everything is in. */
  path?: string;
  /** Its page, with a player for each voicemail: what "Show in folder" points at. */
  file?: string;
  /** How many of the saved ones are in each of the Phone app's lists. */
  lists?: { voicemail?: number; spam?: number; deleted?: number };
  /** Voicemails whose recording isn't in the backup. */
  no_recording?: number;
  /** Recordings that couldn't be made into an MP3: only the iPhone's own file was saved. */
  not_converted?: number;
}

/**
 * The notice under "Saved 12 voicemails": how many sound files there are, of which kind, and the folder
 * they're in. Told to open its page to play them, people thought a page was all they had. A voicemail
 * without its recording, or with one that's only the iPhone's own file, is said, rather than letting
 * "Saved N voicemails" stand for an MP3 of each (OE-342/343).
 */
export function voicemailSaveDetail(result: VoicemailSaveResult): string {
  const missing = result.no_recording ?? 0;
  const kept = result.not_converted ?? 0;
  const parts: string[] = [];
  if (result.path) {
    const mp3 = result.exported - missing - kept;
    const sounds = mp3 > 0 ? plural(mp3, 'MP3 file') : kept > 0 ? plural(kept, 'AMR file') : '';
    parts.push(`${sounds ? `${sounds}, in` : 'In'} a new “${result.path.split(/[\\/]/).pop()}” folder`);
  }
  if (kept) {
    parts.push(`${kept.toLocaleString()} couldn't be made into an MP3, so ${kept === 1 ? "it's" : "they're"} saved only as the iPhone's own ${kept === 1 ? 'file' : 'files'}, in the Original AMR folder`);
  }
  if (missing) {
    parts.push(`${missing.toLocaleString()} had no recording in the backup, so ${missing === 1 ? "it's" : "they're"} listed without audio`);
  }
  return parts.join('. ');
}
