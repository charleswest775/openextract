// The Photos sidebar (#215): All Photos, Favorites and Hidden first, then the backup's
// albums as the phone files them (albums inside folders, folders inside folders), then
// shared albums. The engine's list_albums sends them in that order, each album with the
// id of the folder it's in (parent_id). An engine from before then sends a flat list
// with no Favorites, Hidden or folders, which shows as before.

import { shownCount, shownWords, type Shown } from './photoSelection';

export interface PhotoAlbum {
  id: string;
  title: string;
  asset_count: number;
  /** How many of its photos the backup has a file for (the rest are only in iCloud). */
  in_backup?: number;
  /** 'smart', 'user', 'shared' or 'folder'. */
  kind?: string;
  /** The folder it's in; null or missing at the top level. */
  parent_id?: string | null;
}

export const ALL_PHOTOS = '__all__';
export const FAVORITES = '__favorites__';
export const HIDDEN = '__hidden__';

export interface AlbumNode {
  album: PhotoAlbum;
  /** What's inside a folder, in the phone's order; empty for an album. */
  children: AlbumNode[];
}

export interface PhotoSidebar {
  /** The engine's All Photos entry, for its count. */
  allPhotos?: PhotoAlbum;
  /** Favorites and Hidden, when the library records them. */
  smart: PhotoAlbum[];
  /** Albums and folders at the top level. */
  albums: AlbumNode[];
  shared: PhotoAlbum[];
}

/** How many photos to show next to an album: the ones the backup has. */
export function albumCount(album: PhotoAlbum): number {
  return album.in_backup ?? album.asset_count;
}

export function isFolder(album: PhotoAlbum): boolean {
  return album.kind === 'folder';
}

export function photoSidebar(list: PhotoAlbum[]): PhotoSidebar {
  const allPhotos = list.find(a => a.id === ALL_PHOTOS);
  const smart = list.filter(a => a.id === FAVORITES || a.id === HIDDEN);
  // The sidebar draws its own All Photos, so an album of that name would be a second one.
  const rest = list.filter(a =>
    a.id !== ALL_PHOTOS && a.id !== FAVORITES && a.id !== HIDDEN && a.title.trim().toLowerCase() !== 'all photos');
  const shared = rest.filter(a => a.kind === 'shared');
  const mine = rest.filter(a => a.kind !== 'shared');

  const parentOf = new Map(mine.map(a => [a.id, a.parent_id ?? null]));
  // Only a damaged library has a folder inside itself; its albums still show, at the top.
  const inLoop = (id: string) => {
    const seen = new Set<string>();
    for (let p = parentOf.get(id) ?? null; p !== null; p = parentOf.get(p) ?? null) {
      if (p === id) return true;
      if (seen.has(p)) return false;
      seen.add(p);
    }
    return false;
  };

  const nodes = new Map<string, AlbumNode>(mine.map(a => [a.id, { album: a, children: [] }]));
  const albums: AlbumNode[] = [];
  for (const a of mine) {
    const node = nodes.get(a.id)!;
    const parent = a.parent_id ? nodes.get(a.parent_id) : undefined;
    if (parent && !inLoop(a.id)) parent.children.push(node);
    else albums.push(node);
  }
  return { allPhotos, smart, albums, shared };
}

/** The folders an album is in, one inside the other. */
export function foldersOf(id: string, list: PhotoAlbum[]): Set<string> {
  const folders = new Set<string>();
  for (let at = list.find(a => a.id === id); at?.parent_id && !folders.has(at.parent_id);) {
    const { parent_id } = at;
    folders.add(parent_id);
    at = list.find(a => a.id === parent_id);
  }
  return folders;
}

/** Whether any album has photos to put in a folder of its own: not Favorites or Hidden, nor a folder of albums. */
export function hasAlbums(list: PhotoAlbum[]): boolean {
  return list.some(a => !a.id.startsWith('__') && !isFolder(a) && albumCount(a) > 0);
}

/** Whether the sidebar is worth showing: an album, or Favorites or Hidden with photos in them. */
export function hasSidebar(sidebar: PhotoSidebar): boolean {
  return sidebar.albums.length > 0 || sidebar.shared.length > 0 || sidebar.smart.some(a => albumCount(a) > 0);
}

/**
 * What the Save button saves, after "Save ": "14 videos", "17 favorites", "5 hidden photos", "3 selected"
 * for the photos picked. "Save these" beside "Save all" made people stop and work out which was which.
 * Undefined while there's no count to say. `shown` is what the grid shows.
 */
export function saveWhat({ selected, favorites }: PhotosOn, shown: Shown, picked = 0): string | undefined {
  if (picked > 0) return `${picked.toLocaleString()} selected`;
  const n = shownCount(shown);
  if (!n) return undefined;
  if (favorites && shown.kind === 'all') return `${n.toLocaleString()} ${n === 1 ? 'favorite' : 'favorites'}`;
  const words = shownWords(shown)!;
  return selected === HIDDEN ? words.replace(' ', ' hidden ') : words;
}

/** How many are in Hidden, which All Photos leaves out, as on the iPhone. */
export function hiddenCount(sidebar: Pick<PhotoSidebar, 'smart'>): number {
  const hidden = sidebar.smart.find(a => a.id === HIDDEN);
  return hidden ? albumCount(hidden) : 0;
}

/**
 * The button beside it, there when some are in Hidden: "Save all 210, hidden too". The full number, so that
 * 210 beside "Save 205 photos and videos" shows that the hidden ones are the difference: nobody could tell
 * that the other button leaves them out.
 */
export function saveAllLabel(sidebar: Pick<PhotoSidebar, 'allPhotos' | 'smart'>): string {
  const all = (sidebar.allPhotos ? albumCount(sidebar.allPhotos) : 0) + hiddenCount(sidebar);
  return `Save all ${all.toLocaleString()}, hidden too`;
}

/** Said on hover there: "Every photo and video, with the 5 in Hidden". */
export function saveAllHint(sidebar: Pick<PhotoSidebar, 'smart'>): string {
  return `Every photo and video, with the ${hiddenCount(sidebar).toLocaleString()} in Hidden`;
}

/** What's open in the sidebar: an album (Hidden too; null is All Photos), and whether only its favorites show. */
export interface PhotosOn {
  selected: string | null;
  favorites: boolean;
}

/** What the "saved" message is titled. */
export function savedTitle(on: PhotosOn, albums: PhotoAlbum[]): string {
  return `Saved ${albumTitle(on, albums) ?? 'photos and videos'}`;
}

/** What's open, by name: "Dad", "Favorites", "Favorites in Dad", or null for All Photos. */
export function albumTitle({ selected, favorites }: PhotosOn, albums: PhotoAlbum[]): string | null {
  const title = selected === null ? null : albums.find(a => a.id === selected)?.title ?? null;
  if (!favorites) return title;
  return title === null ? 'Favorites' : `Favorites in ${title}`;
}
