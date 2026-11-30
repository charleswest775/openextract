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
