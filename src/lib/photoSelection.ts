// Picking photos on the Photos screen and narrowing it to some dates, so Save saves only
// those (OE-193, OE-195: Photos could save every photo or a whole album, nothing less).
// What a click picks, what the screen and the Save button say, and the dates as the
// engine takes them. Picks are keyed by file_hash, the key each tile already has.
import { daysInOrder, daysWords, localDay } from './dates';

export interface PickablePhoto {
  file_hash: string;
  kind: string;
  duration: number;
}

/** Whether a tile is a video: the grid shows a play triangle and a length on these. */
export function isVideo(photo: { kind: string; duration: number }): boolean {
  return photo.kind === 'video' || photo.duration > 0;
}

/** The kinds that are a still picture: what the Show menu's "Photos" means (python/photos.py STILL_KINDS). */
const STILL_KINDS = ['photo', 'live_photo', 'screenshot'];

/**
 * Whether the Show menu's `kind` lists a photo. "Photos" is every still picture, Live Photos and
 * screenshots too: most photos an iPhone takes are Live Photos. The engine saves by the same rule.
 */
export function isOfKind(photo: { kind: string }, kind: string): boolean {
  if (kind === 'all') return true;
  return kind === 'photo' ? STILL_KINDS.includes(photo.kind) : photo.kind === kind;
}

/**
 * The picks after a click on the photo `key`. With Shift, every photo from the last one
 * clicked (`anchor`) to this one is picked, as in Finder and File Explorer; otherwise this
 * one is picked, or unpicked if it was. `order` is the keys in the grid's order.
 */
export function pickPhoto(
  picked: ReadonlySet<string>, order: readonly string[], key: string, anchor: string | null, shift: boolean,
): Set<string> {
  const next = new Set(picked);
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(key);
  if (shift && from >= 0 && to >= 0) {
    const [first, last] = from < to ? [from, to] : [to, from];
    for (let i = first; i <= last; i++) next.add(order[i]);
    return next;
  }
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** How many of each kind are listed, all pages of them, as list_photos says: { photo: 170, video: 14 }. */
export type KindCounts = Record<string, number>;

/** What the grid shows: every photo listed (`total`) and how many of each kind, and the Show menu's kind. */
export interface Shown {
  total: number;
  /** Missing when the engine couldn't count them. */
  kinds?: KindCounts | null;
  kind: string;
}

/** How many photos the grid shows once every page is read, or null when that can't be told before then. */
export function shownCount({ total, kinds, kind }: Shown): number | null {
  if (kind === 'all') return total;
  if (!kinds) return null;
  return Object.entries(kinds).reduce((n, [k, many]) => n + (isOfKind({ kind: k }, kind) ? many : 0), 0);
}

/** What the grid shows is called: one, and several. */
function shownNouns({ total, kinds, kind }: Shown): [string, string] {
  if (kind === 'video') return ['video', 'videos'];
  if (kind === 'live_photo') return ['Live Photo', 'Live Photos'];
  if (kind === 'screenshot') return ['screenshot', 'screenshots'];
  if (kind === 'photo' || (kinds && !kinds.video)) return ['photo', 'photos'];
  if (kinds && kinds.video === total) return ['video', 'videos'];
  return ['photo or video', 'photos and videos'];
}

/** "14 videos", "47 photos and videos": what the grid shows, or null when that can't be counted. */
export function shownWords(shown: Shown): string | null {
  const n = shownCount(shown);
  return n === null ? null : count(n, ...shownNouns(shown));
}

/**
 * The title line: "205 photos and videos", "14 videos from these dates". An open album's name goes
 * before it: "Olympic 2025: 20 photos". It doesn't say "in this backup": that has the hidden ones too.
 */
export function shownLine(shown: Shown, dated: boolean): string {
  const words = shownWords(shown) ?? count(shown.total, 'photo or video', 'photos and videos');
  return dated ? `${words} from these dates` : words;
}

/** The same without the number, for the folder it's saved in: "videos". */
export function shownNoun(shown: Shown): string {
  return shownNouns(shown)[1];
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** "3 photos", "1 video", "2 photos and 1 video": what's picked, for the bar and the notice. */
export function pickedWords(photos: readonly { kind: string; duration: number }[]): string {
  const videos = photos.filter(isVideo).length;
  const stills = photos.length - videos;
  if (videos > 0 && stills > 0) return `${count(stills, 'photo')} and ${count(videos, 'video')}`;
  return videos > 0 ? count(videos, 'video') : count(stills, 'photo');
}

/** The same without the numbers, for the folder they're saved in: "photo", "videos", "photos and videos". */
export function pickedNoun(photos: readonly { kind: string; duration: number }[]): string {
  const videos = photos.filter(isVideo).length;
  if (videos > 0 && videos < photos.length) return 'photos and videos';
  return `${videos > 0 ? 'video' : 'photo'}${photos.length === 1 ? '' : 's'}`;
}

/**
 * Whether what's being saved can have HEIC photos in it, so it's worth asking whether to save
 * them as JPEGs: the photos picked say by their names; otherwise anything but videos can.
 */
export function mayHaveHeic(picked: readonly { filename: string }[], kind: string): boolean {
  return picked.length > 0 ? picked.some(p => /\.hei[cf]$/i.test(p.filename)) : kind !== 'video';
}

/** Under the header while picking: what's picked, or how to pick. */
export function pickingHint(photos: readonly { kind: string; duration: number }[]): string {
  return photos.length > 0
    ? `${pickedWords(photos)} selected`
    : 'Click the photos and videos to save. Shift-click selects every one in between.';
}

export interface PhotoDates {
  /** Unix seconds: the start of From, in this computer's time zone. */
  date_from?: number;
  /** Unix seconds: the start of the day after To, which is left out. */
  date_to?: number;
}

/**
 * From and To ('YYYY-MM-DD', or '' for no limit) as list_photos and export_photos take
 * them: each whole local day, both included. Days given the wrong way round are swapped.
 */
export function photoDates(from: string, to: string): PhotoDates {
  const [first, last] = daysInOrder(from, to);
  const start = localDay(first);
  const end = localDay(last, 1);
  const out: PhotoDates = {};
  if (start) out.date_from = start.getTime() / 1000;
  if (end) out.date_to = end.getTime() / 1000;
  return out;
}

export function hasDates(dates: PhotoDates): boolean {
  return dates.date_from !== undefined || dates.date_to !== undefined;
}

function longDay(day: string): string {
  return localDay(day)!.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** " from July 1, 2024 to July 31, 2024", " on July 4, 2024", " from July 1, 2024 on", " up to July 31, 2024", or "". */
export function datesWords(from: string, to: string): string {
  const words = daysWords(from, to, longDay);
  return words && ` ${words}`;
}

/** The Photos screen's kinds (its "All types" menu), as said in a sentence. */
const KIND_WORDS: Record<string, string> = {
  photo: 'photos', video: 'videos', live_photo: 'Live Photos', screenshot: 'screenshots',
};

/**
 * The "saved" notice's title when the dates or a kind narrowed what was saved:
 * "Saved videos in Trip from July 1, 2024 to July 31, 2024". `album` is the album's
 * title, or null for All Photos.
 */
export function savedNarrowedTitle(album: string | null, kind: string, from: string, to: string): string {
  const what = KIND_WORDS[kind] ?? 'photos and videos';
  return `Saved ${what}${album ? ` in ${album}` : ''}${datesWords(from, to)}`;
}
