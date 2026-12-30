// How much a backup has copied from the iPhone so far, as Back up my iPhone shows it.
//
// Decimal units, like Finder, iPhone Storage and the engine's disk-space messages. GB has two
// decimals, so the figure visibly moves every few seconds even on a slow transfer. A backup that
// starts from the last one (python/backup_incremental.py) often copies less than a megabyte, which
// shows in KB rather than as "0 MB copied".
export function formatCopied(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB copied`;
  // From 999.5 KB, which would round to "1000 KB".
  if (bytes >= 999_500) return `${Math.round(bytes / 1e6)} MB copied`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB copied`;
}

// How long a backup that has started copying can go without a word from the iPhone before the
// screen says so (OE-386: it sat at 10.88 GB for 20 minutes with nothing to explain it).
//
// "A word" is any backup.progress message. The engine (python/device_backup.py) sends one when the
// bytes on disk have grown, looking once a second, and one with each batch of files the iPhone sends,
// moves or removes. So these are normal, and never count as quiet:
// - a large video: its bytes count as they stream in, while the percentage waits
// - the files being moved into place near the end: no new bytes for a long time on a full iPhone,
//   but a message for every 128 files
// What is normal and does send nothing: the iPhone's own list of the backup (Manifest.db), which
// isn't counted and can be hundreds of MB, so a few minutes over a slow cable; a slow drive catching
// up; and the iPhone preparing its next batch. No report so far says how long a backup went quiet and
// then finished, so this isn't a measured limit: 5 minutes is meant to outlast those, and is still
// well short of the 20 minutes in OE-386. Being early costs little, as the notice only says what's
// known, stops nothing, and goes at the next message.
//
// Not in the other steps: before copying, a wait is normal and has its own clock, and while
// finishing, the last work is on this computer, not the iPhone.
export const QUIET_AFTER_MS = 5 * 60_000;

/** How long nothing has arrived, in ms, once that's worth saying; null while all is well. */
export function quietFor(
  { phase, bytesDone, lastHeard, now }: { phase?: string; bytesDone?: number; lastHeard: number; now: number },
): number | null {
  if (phase !== 'backing_up' || !bytesDone) return null;
  const quiet = now - lastHeard;
  return quiet >= QUIET_AFTER_MS ? quiet : null;
}

/** "7 minutes", "1 hour 5 minutes": whole minutes, rounded down, so it never says more than passed. */
export function formatQuiet(ms: number): string {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (!hours) return count(minutes, 'minute');
  return minutes % 60 ? `${count(hours, 'hour')} ${count(minutes % 60, 'minute')}` : count(hours, 'hour');
}
