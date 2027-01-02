// Wording for photos the Photos library lists but the backup has no file for:
// with iCloud Photos and "Optimize iPhone Storage" most originals can be in
// iCloud only, and Shared Album items always are (#106). And for a video on its
// way to the computer's video player (#297).

import type { HowTo } from './missingData';

/** Under the Photos title, when some of the photos in view aren't in the backup. */
export function moreOnlyInIcloud(count: number): string {
  return count === 1
    ? "1 more is only in iCloud, so this backup doesn't have it."
    : `${count.toLocaleString()} more are only in iCloud, so this backup doesn't have them.`;
}

/**
 * Behind "How to get them" after those lines: how they come into a backup. The help answer
 * pictures-only-in-icloud (website/static/api/_lib/known-fixes.js) says the same at more
 * length. On iOS 27 the setting is under iPhone Storage.
 */
export const ICLOUD_PHOTOS_HOW_TO: HowTo = {
  why: 'With iCloud Photos, the iPhone can keep the full photos and videos only in iCloud, and a backup has only what was on the iPhone.',
  steps: [
    'On the iPhone, open Settings > your name > iCloud > Photos and choose Download and Keep Originals (on iOS 27, '
      + "it's under iPhone Storage there). The iPhone needs room for all of them.",
    "Once they've downloaded, back up the iPhone again and open the new backup.",
  ],
  also: 'You can also download them from iCloud.com. Photos in Shared Albums are never in a backup.',
};

/**
 * The Photos tile's second line on a backup's main page when its number has videos in it: "191
 * photos, 14 videos". People looking for their videos didn't know to open Photos. Undefined without
 * any. `byKind` is the backup's photos by kind (python/stats.py).
 */
export function photosHomeLine(byKind: Record<string, number>): string | undefined {
  const videos = byKind.video ?? 0;
  if (!videos) return undefined;
  const photos = Object.values(byKind).reduce((sum, n) => sum + n, 0) - videos;
  const videoWords = `${videos.toLocaleString()} ${videos === 1 ? 'video' : 'videos'}`;
  return photos ? `${photos.toLocaleString()} ${photos === 1 ? 'photo' : 'photos'}, ${videoWords}` : videoWords;
}

/** In place of the grid, when none of the photos in view are in the backup. */
export function allOnlyInIcloud(count: number): string {
  return count === 1
    ? "The 1 photo here is only in iCloud, so this backup doesn't have it."
    : `All ${count.toLocaleString()} photos here are only in iCloud, so this backup doesn't have them.`;
}

// Photos the backup lists but whose files aren't in its folder (OE-102): the engine
// leaves them out of the grid too, and the banner above the backup says what to do.

/** Under the Photos title, when some of the photos in view are missing from the folder. */
export function moreMissingFromFolder(count: number): string {
  return count === 1
    ? "1 more is missing from the backup's folder, though the backup lists it."
    : `${count.toLocaleString()} more are missing from the backup's folder, though the backup lists them.`;
}

/** There too, when some were edited on the iPhone and the backup has only what they were made from. */
export function editsNotInBackup(count: number): string {
  return count === 1
    ? "1 was edited on the iPhone, but the edit isn't in this backup, so it's shown as it was taken."
    : `${count.toLocaleString()} were edited on the iPhone, but the edits aren't in this backup, so they're shown as they were taken.`;
}

/**
 * In place of the grid, when none of the photos in view can be shown: why, for the ones
 * missing from the folder and the ones only in iCloud. Undefined when there are neither.
 */
export function noPhotosHere(missingFromFolder: number, onlyInIcloud: number): string | undefined {
  if (missingFromFolder > 0 && onlyInIcloud > 0) {
    const missing = missingFromFolder === 1
      ? '1 is missing from it, though the backup lists it'
      : `${missingFromFolder.toLocaleString()} are missing from it, though the backup lists them`;
    const icloud = onlyInIcloud === 1 ? '1 is only in iCloud' : `${onlyInIcloud.toLocaleString()} are only in iCloud`;
    return `None of the photos here are in the backup's folder: ${missing}, and ${icloud}.`;
  }
  if (missingFromFolder > 0) {
    return missingFromFolder === 1
      ? "The 1 photo here is missing from the backup's folder, though the backup lists it."
      : `All ${missingFromFolder.toLocaleString()} photos here are missing from the backup's folder, though the backup lists them.`;
  }
  return onlyInIcloud > 0 ? allOnlyInIcloud(onlyInIcloud) : undefined;
}

export interface PhotoExportResult {
  /** Photos now in the folder, the ones already_there included. */
  exported: number;
  /** Of those, how many an earlier save had put there, so they weren't copied again. */
  already_there?: number;
  errors: number;
  not_in_backup?: number;
  missing_from_folder?: number;
  /** How many edited ones have their original beside them, and how many couldn't get it. */
  originals?: number;
  originals_not_copied?: number;
  /** Edited on the iPhone, but saved as they were taken: the backup hasn't got the edits. */
  edits_not_in_backup?: number;
  /** The subfolders they're in, relative to the folder chosen: "2026/12", "Unknown Date". */
  folders?: string[];
  /** The folder chosen. */
  output_dir?: string;
  /** For a set or a library with a folder of its own, that folder (photoFolder.ts); null when nothing was saved. */
  folder?: string | null;
  /** Whether this save made that folder, or added to the one an earlier save of the same made. */
  folder_is_new?: boolean;
  /** HEIC photos that couldn't be made into JPEGs, so they were copied as they are. In `exported` too. */
  kept_heic?: number;
  /** With a folder for each album: how many are in more than one, and so in each of their folders. */
  in_several?: number;
  /** One folder was asked for, but the folder chosen had the library by year and month from an earlier save. */
  kept_months?: boolean;
}

/**
 * "300 exported · 5,700 only in iCloud, not in this backup · 12 missing from the backup's folder · 3 couldn't be copied".
 * Saving into a folder used before copies only what isn't there yet: "40 exported · 1,200 were already in that folder".
 * When there are more files than photos it says why: "210 exported · 3 originals beside the edited ones".
 */
export function photoExportSummary(result: PhotoExportResult): string {
  const there = result.already_there ?? 0;
  const parts = [`${(result.exported - there).toLocaleString()} exported`];
  const heic = result.kept_heic ?? 0;
  if (there > 0) {
    parts.push(there === 1 ? '1 was already in that folder' : `${there.toLocaleString()} were already in that folder`);
  }
  if (result.in_several) {
    parts.push(`${result.in_several.toLocaleString()} in more than one album, with a copy in each`);
  }
  if (result.originals) {
    parts.push(result.originals === 1 ? '1 original beside the edited one' : `${result.originals.toLocaleString()} originals beside the edited ones`);
  }
  if (heic > 0) {
    parts.push(heic === 1 ? "1 couldn't be made a JPEG, so it's saved as HEIC"
      : `${heic.toLocaleString()} couldn't be made JPEGs, so they're saved as HEIC`);
  }
  if (result.edits_not_in_backup) {
    parts.push(result.edits_not_in_backup === 1 ? "1 edited one as it was taken, as the edit isn't in this backup"
      : `${result.edits_not_in_backup.toLocaleString()} edited ones as they were taken, as the edits aren't in this backup`);
  }
  if (result.not_in_backup) {
    parts.push(`${result.not_in_backup.toLocaleString()} only in iCloud, not in this backup`);
  }
  if (result.missing_from_folder) {
    parts.push(`${result.missing_from_folder.toLocaleString()} missing from the backup's folder`);
  }
  if (result.errors) {
    parts.push(`${result.errors.toLocaleString()} couldn't be copied`);
  }
  if (result.originals_not_copied) {
    parts.push(result.originals_not_copied === 1 ? "1 original couldn't be copied" : `${result.originals_not_copied.toLocaleString()} originals couldn't be copied`);
  }
  return parts.join(' · ');
}

const NO_DATE = 'Unknown Date';

/** The path without a slash at its end, and its last part. */
const trimmed = (path: string) => path.replace(/[\\/]+$/, '');
const lastPart = (path: string) => trimmed(path).split(/[\\/]/).pop() ?? '';

/**
 * Where a save put the photos. They're in one folder named for what they are: "They're in a new folder
 * called “Videos”, inside the folder you chose", with a folder in it for each album if that was asked
 * for. Saved by year and month, someone who opened the folder they chose saw only "2026" and thought
 * nothing was saved (OE-359): "Inside the folder you chose, they're in 2026/12." Undefined when the save
 * used no folders of its own.
 */
export function photoSaveWhere(result: PhotoExportResult): string | undefined {
  if (result.folder) {
    const start = result.exported === 1 ? "It's in" : "They're in";
    const name = `“${lastPart(result.folder)}”`;
    const albums = result.folders?.length ? ', with a folder for each album' : '';
    if (result.output_dir && trimmed(result.output_dir) === trimmed(result.folder)) return `${start} ${name}, the folder you chose${albums}.`;
    return `${start} ${result.folder_is_new ? 'a new folder called' : 'the folder'} ${name}, inside the folder you chose${albums}.`;
  }
  const folders = result.folders ?? [];
  if (folders.length === 0) return undefined;
  const dated = folders.filter(f => f !== NO_DATE).sort();
  const undated = folders.includes(NO_DATE);
  const they = result.exported === 1 ? "it's" : "they're";
  const start = `Inside the folder you chose, ${they} in`;
  if (dated.length === 0) return `${start} ${NO_DATE}, as ${result.exported === 1 ? 'it has' : 'they have'} no date.`;
  const where = dated.length === 1 ? dated[0]
    : `folders by year and month, ${dated[0]} to ${dated[dated.length - 1]}`;
  return `${start} ${where}${undated ? `, and in ${NO_DATE} for those with no date` : ''}${result.kept_months ? ', as an earlier save put them' : ''}.`;
}

/** The notice's detail after a Photos save: the counts, then where they are. */
export function photoSaveDetail(result: PhotoExportResult): string {
  const where = photoSaveWhere(result);
  return where ? `${photoExportSummary(result)}. ${where}` : photoExportSummary(result);
}

/**
 * What the notice's Show in folder shows: the folder of the set, or the one folder they're all in,
 * else the folder chosen.
 * Joined with the separator the chosen folder's path uses, so Windows gets backslashes.
 */
export function photoSavePath(outputDir: string, result: PhotoExportResult): string {
  if (result.folder) return result.folder;
  const folders = result.folders ?? [];
  if (folders.length !== 1) return outputDir;
  const sep = outputDir.includes('\\') && !outputDir.includes('/') ? '\\' : '/';
  return `${trimmed(outputDir)}${sep}${folders[0].split('/').join(sep)}`;
}

/** "Saving 1,234 of 5,678 photos and videos…", counting the file it's on. */
export function photoSaveProgress(done: number, total: number): string {
  const current = Math.min(done + 1, total);
  const what = total === 1 ? 'photo or video' : 'photos and videos';
  return `Saving ${current.toLocaleString()} of ${total.toLocaleString()} ${what}…`;
}

/** Under that, once any have failed: "3 couldn't be copied". Matches photoExportSummary. */
export function photoSaveFailures(failed: number): string {
  return failed > 0 ? `${failed.toLocaleString()} couldn't be copied` : '';
}

/** Shown while a video is copied out of the backup for the computer's video player. */
export const VIDEO_GETTING_READY = 'Getting the video ready…';

/**
 * Why a video couldn't be opened, for under "This video couldn't be opened". The engine says
 * "File not found" when the video's file isn't in the backup's folder (OE-102); anything else
 * it or the computer says is already in words for people.
 */
export function videoProblem(error?: string): string | undefined {
  if (!error || /^file not found\.?$/i.test(error.trim())) return "Its file isn't in the backup's folder.";
  return error;
}
