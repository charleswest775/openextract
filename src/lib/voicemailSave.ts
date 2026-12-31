// Saving voicemails: which ones are picked on the Voicemail screen, and what the "saved"
// notice says. The engine makes an MP3 of each recording and keeps the iPhone's own file
// too (python/voicemail_audio.py, OE-385), in one folder with a page to play them on.
import { plural } from './saveData';

/** What export_voicemails returns (python/voicemail.py). */
export interface VoicemailSaveResult {
  exported: number;
  /** The new folder everything is in. */
  path?: string;
  /** Its page, with a player for each voicemail. */
  file?: string;
  /** How many of the saved ones are in each of the Phone app's lists. */
  lists?: { voicemail?: number; spam?: number; deleted?: number };
  /** Voicemails whose recording isn't in the backup. */
  no_recording?: number;
  /** Recordings that couldn't be made into an MP3: only the iPhone's own file was saved. */
  not_converted?: number;
}

/**
 * The notice under "Saved 12 voicemails": the folder they're in and the page to open. A voicemail
 * without its recording, or with one that's only the iPhone's own file, is said, rather than letting
 * "Saved N voicemails" stand for an MP3 of each (OE-342/343).
 */
export function voicemailSaveDetail(result: VoicemailSaveResult): string {
  const missing = result.no_recording ?? 0;
  const kept = result.not_converted ?? 0;
  const parts: string[] = [];
  if (result.path && result.file) {
    const last = (p: string) => p.split(/[\\/]/).pop();
    parts.push(`In a new “${last(result.path)}” folder. Open ${last(result.file)} in it to `
      + `${result.exported > missing + kept ? 'play' : 'see'} ${result.exported === 1 ? 'it' : 'them'}`);
  }
  if (kept) {
    parts.push(`${kept.toLocaleString()} couldn't be made into an MP3, so ${kept === 1 ? "it's" : "they're"} saved only as the iPhone's own ${kept === 1 ? 'file' : 'files'}, in the Original AMR folder`);
  }
  if (missing) {
    parts.push(`${missing.toLocaleString()} had no recording in the backup, so ${missing === 1 ? "it's" : "they're"} listed without audio`);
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
