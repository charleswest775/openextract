// The folder a picked set of photos is saved in, named for what was picked: "Videos",
// "Yellowstone 2025", "Photos and videos, Aug 2025". People who saved 14 videos and found a
// "2025" folder with an "08" in it read those as dates and thought the save hadn't worked, and
// couldn't drag "the videos" anywhere (OE-359, OE-380). So a set goes into one folder, with no
// folders in it. The whole library went into year and month folders until 0.27.7; now the Save window
// asks, and offers one folder first (LIBRARY_FOLDERS). The engine makes the name safe for Windows and,
// when the same is saved there again, finds the folder by it (python/photos.py _folder_for_set), so a
// name must come out the same each time for the same set.

import type { ExportOptions } from '../types';
import type { PersonMatch, PhotoPerson } from './photoPeople';

export interface PhotoSet {
  /** What it holds, in words: "videos", "photos and videos" (shownNoun, pickedNoun). */
  holds: string;
  /** The album's title ("Favorites", "Hidden" and "Favorites in Dad" too), or null in All Photos. */
  album: string | null;
  /** The Show menu's kind, 'all' for every kind. */
  kind: string;
  /** The days picked, 'YYYY-MM-DD' or ''. */
  from: string;
  to: string;
  people: readonly Pick<PhotoPerson, 'name'>[];
  match: PersonMatch;
  /** The photos ticked, when any are: then only they are saved. */
  ticked: readonly { date_created: string | null }[];
}

/** The longest album title kept, so the kind and the dates after it fit in the name too. */
const ALBUM_MAX = 50;

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Where a save of the whole library puts the photos: "Put them in", in the Save window. */
export type LibraryFolders = 'one' | 'album' | 'month';
export const LIBRARY_FOLDERS: Record<LibraryFolders, string> = {
  one: 'One folder',
  album: 'A folder for each album',
  month: 'Folders by year and month',
};

/**
 * What a save tells the engine of folders, for a set of that name (photoSetFolder) or, with undefined, the
 * whole library. JPEGs have a folder apart from the originals: both in one, nobody could tell which to send.
 */
export function savedInto(set: string | undefined, format: 'original' | 'jpeg', library: LibraryFolders): Pick<ExportOptions, 'folder_structure' | 'folder' | 'keep_months'> {
  // The engine cuts a name at 100 characters, and that mustn't be what tells the two apart
  const named = (name: string) => (format === 'jpeg' ? `${[...name].slice(0, 90).join('').trim()} (JPEG)` : name);
  if (set !== undefined) return { folder_structure: 'flat', folder: named(set) };
  if (library === 'month') return { folder_structure: 'by_date' };
  return library === 'album' ? { folder_structure: 'by_album', folder: named('Photos by album') }
    // Save to computer has called it Photos all along, so saving there again finds it
    : { folder_structure: 'flat', folder: named('Photos'), keep_months: true };
}

/** The folder for a set, or undefined for All Photos with nothing picked out of it: the whole library. */
export function photoSetFolder(set: PhotoSet): string | undefined {
  if (set.ticked.length > 0) return withDates(`Selected ${set.holds}`, tickedDates(set.ticked));
  const dates = rangeWords(set.from, set.to);
  const ofWhom = set.people.length > 0 ? `${set.holds} of ${peopleWords(set.people, set.match)}` : '';
  if (set.album !== null) {
    const title = [...set.album.trim()].slice(0, ALBUM_MAX).join('').trim();
    const what = ofWhom || (set.kind === 'all' ? '' : set.holds);
    return withDates(what ? `${title}, ${what}` : title, dates);
  }
  if (ofWhom) return withDates(capital(ofWhom), dates);
  if (set.kind === 'all' && !dates) return undefined;
  // "Photos" is the whole library's (savedInto)
  return set.holds === 'photos' && !dates ? 'Photos only' : withDates(capital(set.holds), dates);
}

const withDates = (name: string, dates: string) => (dates ? `${name}, ${dates}` : name);

function peopleWords(people: PhotoSet['people'], match: PersonMatch): string {
  const names = people.map(p => p.name?.trim() || 'an unnamed person');
  const together = match === 'all' && names.length > 1 ? ' together' : '';
  const who = names.length > 2 ? `${names.length} people` : names.join(match === 'all' ? ' and ' : ' or ');
  return who + together;
}

/** A day 'YYYY-MM-DD' at its start here, or null for '' or a day that doesn't exist. */
function dayOf(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const date = new Date(2000, 0, 1);
  date.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return date.getMonth() === Number(m[2]) - 1 && date.getDate() === Number(m[3]) ? date : null;
}

const words = (date: Date, parts: Intl.DateTimeFormatOptions) => date.toLocaleDateString(undefined, parts);
const month = (d: Date) => words(d, { month: 'short', year: 'numeric' });
const fullDay = (d: Date) => words(d, { month: 'short', day: 'numeric', year: 'numeric' });

const startsMonth = (d: Date) => d.getDate() === 1;
const endsMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getDate() === 1;

/**
 * The days From and To pick, as short as they can be said: "Aug 2025" for the whole month,
 * "2025", "Jun to Aug 2025", "Aug 3 to Aug 17, 2025", "Aug 14, 2025", "from Aug 2025", "up to
 * Aug 17, 2025", or "" for no limit.
 */
export function rangeWords(from: string, to: string): string {
  let [first, last] = [dayOf(from), dayOf(to)];
  if (first && last && first > last) [first, last] = [last, first];
  if (first && last) return betweenWords(first, last);
  if (first) return `from ${startsMonth(first) ? month(first) : fullDay(first)}`;
  return last ? `up to ${endsMonth(last) ? month(last) : fullDay(last)}` : '';
}

function betweenWords(first: Date, last: Date): string {
  const sameYear = first.getFullYear() === last.getFullYear();
  if (startsMonth(first) && endsMonth(last)) {
    if (first.getMonth() === 0 && last.getMonth() === 11) {
      return sameYear ? String(first.getFullYear()) : `${first.getFullYear()} to ${last.getFullYear()}`;
    }
    if (sameYear && first.getMonth() === last.getMonth()) return month(first);
    return `${sameYear ? words(first, { month: 'short' }) : month(first)} to ${month(last)}`;
  }
  if (first.getTime() === last.getTime()) return fullDay(first);
  return `${sameYear ? words(first, { month: 'short', day: 'numeric' }) : fullDay(first)} to ${fullDay(last)}`;
}

/** When the ticked photos were taken: their day, or the months they're from. "" when none has a date. */
function tickedDates(photos: PhotoSet['ticked']): string {
  const days = photos.map(p => (p.date_created ? new Date(p.date_created) : null))
    .filter((d): d is Date => !!d && !Number.isNaN(d.getTime()))
    .map(d => new Date(d.getFullYear(), d.getMonth(), d.getDate()))
    .sort((a, b) => a.getTime() - b.getTime());
  if (days.length === 0) return '';
  const [first, last] = [days[0], days[days.length - 1]];
  if (first.getTime() === last.getTime()) return fullDay(first);
  return betweenWords(new Date(first.getFullYear(), first.getMonth(), 1), new Date(last.getFullYear(), last.getMonth() + 1, 0));
}
