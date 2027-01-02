import { clearWithBackup } from './backupCaches';
import { sidecarCall } from './ipc';

/*
 * The small pictures on the Photos screen, kept between visits to it.
 *
 * The grid says which photos it has drawn, the ones on screen first (wantThumbnails), each time that
 * changes. Only those are asked for, a few at a time, so someone who goes straight to the end of a
 * long library sees its photos right away, not after every one before them.
 */

/** How many the engine is asked for at once: it makes them one by one, and other screens wait behind these. */
const AT_ONCE = 6;

/**
 * How many are kept. Some twenty screens of an ordinary window, so scrolling back a good way finds
 * them here, in about 10 MB; further back they're asked for again, which takes a moment. What's
 * drawn is always kept, even if a very large screen draws more than this.
 */
export const KEEP = 1000;

// By file_hash, the one seen longest ago first. Failed ones are remembered too, so they show as such
// at once and aren't asked for again.
const pictures = new Map<string, string>();
const failed = new Set<string>();
// Asked for and not back yet, so none is asked for twice
const asked = new Set<string>();
let atWork = 0;

let wanted: string[] = [];
let wantedFor = '';
// Goes up with each backup opened: a picture still on its way from the last one is dropped
let backup = 0;
let version = 0;
const watching = new Set<() => void>();

clearWithBackup(() => {
  [pictures, failed, asked].forEach(kept => kept.clear());
  wanted = [];
  backup++;
});

/** The picture of a photo, base64, once it's here. */
export const thumbnailOf = (fileHash: string) => pictures.get(fileHash);
/** The backup has no picture of it, or it couldn't be read. */
export const thumbnailFailed = (fileHash: string) => failed.has(fileHash);

/** For useSyncExternalStore: told when a picture comes in or turns out not to be there. */
export function watchThumbnails(changed: () => void): () => void {
  watching.add(changed);
  return () => { watching.delete(changed); };
}
export const thumbnailsVersion = () => version;

/** The photos drawn now, the most needed first. They replace the last ones: what's no longer drawn isn't asked for. */
export function wantThumbnails(udid: string, fileHashes: string[]): void {
  wanted = fileHashes;
  wantedFor = udid;
  // Seen again: the last to be let go of, the ones on screen last of all
  for (let i = fileHashes.length - 1; i >= 0; i--) {
    const picture = pictures.get(fileHashes[i]);
    if (picture === undefined) continue;
    pictures.delete(fileHashes[i]);
    pictures.set(fileHashes[i], picture);
  }
  askForMore();
}

function askForMore() {
  for (const fileHash of wanted) {
    if (atWork >= AT_ONCE) return;
    if (!pictures.has(fileHash) && !failed.has(fileHash) && !asked.has(fileHash)) ask(fileHash);
  }
}

async function ask(fileHash: string) {
  const from = backup;
  asked.add(fileHash);
  atWork++;
  let picture: string | undefined;
  try {
    const result = await sidecarCall<{ data: string; error?: string }>(
      'get_photo_thumbnail', { udid: wantedFor, file_hash: fileHash, size: 200 });
    if (!result.error) picture = result.data;
  } catch {
    // Shown as one that couldn't be read
  }
  atWork--;
  if (from === backup) {
    asked.delete(fileHash);
    if (picture) keep(fileHash, picture);
    else failed.add(fileHash);
    version++;
    watching.forEach(changed => changed());
  }
  askForMore();
}

function keep(fileHash: string, picture: string) {
  pictures.set(fileHash, picture);
  if (pictures.size <= KEEP) return;
  const drawn = new Set(wanted);
  for (const old of pictures.keys()) {
    if (pictures.size <= KEEP) return;
    if (!drawn.has(old)) pictures.delete(old);
  }
}
