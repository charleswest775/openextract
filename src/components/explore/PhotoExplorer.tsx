import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { SELECT_NOTE } from '../../lib/goTo';
import { clearWithBackup } from '../../lib/backupCaches';
import { sidecarCall, exportFolder } from '../../lib/ipc';
import { CameraIcon, ChevronRightIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import {
  editsNotInBackup, ICLOUD_PHOTOS_HOW_TO, moreMissingFromFolder, moreOnlyInIcloud, noPhotosHere, photoSaveDetail, photoSavePath,
  PhotoExportResult, VIDEO_GETTING_READY, videoProblem,
} from '../../lib/photoCounts';
import { CopiedFile, handOver } from '../../lib/openFile';
import { useNotice } from '../shared/Notices';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import SomeUnreadable from '../shared/SomeUnreadable';
import MissingFilesNote from '../shared/MissingFilesNote';
import DateRange from '../shared/DateRange';
import SaveDialog, { FORMATS, SaveButtons, type SaveScope } from '../shared/SaveDialog';
import { useListKeys } from '../../hooks/useListKeys';
import { useSaveAction } from '../../hooks/useSaveAction';
import { checkEngineResult } from '../../lib/saveData';
import { windowOnTop } from '../../lib/focus';
import { photoSetFolder, savedInto, type LibraryFolders } from '../../lib/photoFolder';
import { TimelinePhotoLightbox } from '../timeline/TimelineEntryCard';
import PhotoFolders from './PhotoFolders';
import PhotoGrid, { type PhotoAsset } from './PhotoGrid';
import type { TimelineEntry } from '../../types/timeline';
import {
  albumCount, AlbumNode, albumTitle, FAVORITES, foldersOf, hasAlbums, hasSidebar, HIDDEN, hiddenCount, isFolder, PhotoAlbum, photoSidebar, PhotosOn, saveAllHint, saveAllLabel, savedTitle, saveWhat,
} from '../../lib/photoAlbums';
import {
  datesWords, hasDates, isOfKind, isVideo, KindCounts, mayHaveHeic, PhotoDates, photoDates, pickedNoun, pickedWords, pickingHint, pickPhoto,
  savedNarrowedTitle, Shown, shownCount, shownLine, shownNoun,
} from '../../lib/photoSelection';
import {
  PersonMatch, PhotoPerson, PhotoPersonFace, peopleSavedTitle, peopleShowing, peopleShown, personDescription,
  personLabel, showMorePeople, togglePerson,
} from '../../lib/photoPeople';

// total counts rows in the Photos library (paging steps through it); in_backup
// is how many photos the pages hold and kinds how many of each kind, not_in_backup the rows left out because
// the backup has no file for them (only in iCloud), missing_from_folder the rows
// left out because the backup lists their file but its folder doesn't have it (OE-102), and
// edits_not_in_backup those shown as they were taken because the backup hasn't got the edit.
interface PhotoPage {
  photos: PhotoAsset[];
  total: number;
  in_backup?: number;
  kinds?: KindCounts;
  not_in_backup?: number;
  missing_from_folder?: number;
  edits_not_in_backup?: number;
  /** 'dcim_scan' when the backup has no Photos library: then nothing has a date to narrow by. */
  source?: string;
  /** Said when the backup has a Photos library and it couldn't be read. */
  incomplete?: string;
}

const ANY_DATE = { from: '', to: '' };

/** What's on in the sidebar: an album, the favorites and people all stay on together. */
interface Selection extends PhotosOn {
  people: string[];
  match: PersonMatch;
}
const ALL: Selection = { selected: null, favorites: false, people: [], match: 'any' };

const BATCH_SIZE = 100;

// Face thumbnails for the People list, by face (photo and box).
const faceDataCache = new Map<string, string>();
clearWithBackup(() => faceDataCache.clear());
const faceKey = (face: PhotoPersonFace) => JSON.stringify(face);
const FACE_PX = 64; // drawn at 28 px; twice that and more for sharp screens

interface Props {
  udid: string;
  /** A photo a search found: shown full size over the grid. */
  open?: TimelineEntry;
  /** An album a search found: open first. */
  albumId?: string;
}

export default function PhotoExplorer({ udid, open, albumId }: Props) {
  const [viewing, setViewing] = useState<{ fileHash: string; filename: string } | null>(
    open?.photo ? { fileHash: open.photo.fileHash, filename: open.photo.filename } : null,
  );
  const [photos, setPhotos] = useState<PhotoAsset[]>([]);
  const [albums, setAlbums] = useState<PhotoAlbum[]>([]);
  const [on, setOn] = useState<Selection>(albumId ? { ...ALL, selected: albumId } : ALL);
  // Folders open in the sidebar; they start closed, as on the phone.
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set());
  const [total, setTotal] = useState(0);
  const [inBackup, setInBackup] = useState<number | null>(null);
  const [kinds, setKinds] = useState<KindCounts | null>(null);
  const [notInBackup, setNotInBackup] = useState(0);
  const [missingFromFolder, setMissingFromFolder] = useState(0);
  const [asTaken, setAsTaken] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<string>('all');
  // The days the grid is narrowed to ('YYYY-MM-DD', '' for no limit), and those days as the engine takes them
  const [range, setRange] = useState(ANY_DATE);
  const datesRef = useRef<PhotoDates>({});
  // Without a Photos library the grid is the DCIM folders, which have no dates
  const [undated, setUndated] = useState(false);
  /** The Photos library couldn't be read, so they're listed from their folder: the engine's words for it. */
  const [incomplete, setIncomplete] = useState<string | null>(null);
  // Picking photos to save: Select was clicked, and the file_hash of each photo picked
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The last photo clicked, where a Shift-click's run starts
  const anchorRef = useRef<string | null>(null);
  // The People list: the groups the iPhone's Photos app made of faces
  const [people, setPeople] = useState<PhotoPerson[]>([]);
  const [showAllPeople, setShowAllPeople] = useState(false);
  const [faces, setFaces] = useState<Record<string, string>>({});
  const { busy, run } = useSaveAction('photos');
  const [videoLoading, setVideoLoading] = useState(false);
  // Something else was picked to show since the screen opened: a screen reader is told what came up
  const [changed, setChanged] = useState(false);
  const notify = useNotice();
  const listKeys = useListKeys();

  const offsetRef = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);
  // Bumped by every load, so a load still running when the album changes drops its results.
  const requestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    // Another backup's albums and people have other ids: start again from All Photos, any date.
    setOn(albumId ? { ...ALL, selected: albumId } : ALL);
    setShowAllPeople(false);
    setPeople([]);
    setFaces({});
    setOpenFolders(new Set());
    setRange(ANY_DATE);
    datesRef.current = {};
    setUndated(false);
    setIncomplete(null);
    setChanged(false);
    clearPicks();
    loadAlbums();
    loadPeople();
    loadPhotos(0, albumId ? { ...ALL, selected: albumId } : ALL);
    return () => { mountedRef.current = false; };
  }, [udid]);

  async function loadAlbums() {
    try {
      const result = await sidecarCall<{ albums: PhotoAlbum[] }>('list_albums', { udid });
      if (!mountedRef.current) return;
      setAlbums(result.albums);
      if (albumId) setOpenFolders(foldersOf(albumId, result.albums));
    } catch {
      // Non-critical
    }
  }
  // The album a search found can be far down the list
  useEffect(() => {
    if (albumId) listKeys.ref.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [albums]);

  async function loadPeople() {
    try {
      const result = await sidecarCall<{ people?: PhotoPerson[] }>('list_photo_people', { udid });
      if (mountedRef.current) setPeople(result.people ?? []);
    } catch {
      // Non-critical: an engine without People, or a library it couldn't read, lists no one.
    }
  }

  /** The sidebar's choices, as list_photos and export_photos take them. */
  const asOptions = ({ selected, favorites, people, match }: Selection) => ({
    album_id: selected ?? undefined,
    ...(favorites ? { favorites } : {}),
    ...(people.length > 0 ? { person_ids: people, person_match: match } : {}),
  });

  async function loadPhotos(offset: number, selection: Selection) {
    if (loadingRef.current) return;
    loadingRef.current = true;
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      // offset and total count rows in the Photos library, not photos returned:
      // the engine leaves out assets it can't show (Shared Album items, files
      // not in the backup), so a page can come back short or even empty with
      // more photos after it. Step by the page size and skip empty pages.
      let next = offset;
      let result: PhotoPage;
      do {
        result = await sidecarCall<PhotoPage>(
          'list_photos',
          { udid, offset: next, limit: BATCH_SIZE, ...asOptions(selection), ...datesRef.current }
        );
        if (!mountedRef.current || request !== requestRef.current) return;
        next += BATCH_SIZE;
      } while (result.photos.length === 0 && next < result.total);

      if (offset === 0) {
        setPhotos(result.photos);
      } else {
        setPhotos(prev => [...prev, ...result.photos]);
      }
      setInBackup(result.in_backup ?? null);
      setKinds(result.kinds ?? null);
      setNotInBackup(result.not_in_backup ?? 0);
      setMissingFromFolder(result.missing_from_folder ?? 0);
      setAsTaken(result.edits_not_in_backup ?? 0);
      setTotal(result.total);
      if (!hasDates(datesRef.current)) {
        setUndated(result.source === 'dcim_scan');
        setIncomplete(result.incomplete ?? null);
      }
      offsetRef.current = next;
      setHasMore(next < result.total);
    } catch (err: any) {
      // Stop paging: retrying on every render would hammer a failing engine.
      if (mountedRef.current && request === requestRef.current) {
        setHasMore(false);
        setLoadError(err?.message || 'Unknown error');
      }
    } finally {
      if (request === requestRef.current) {
        setLoading(false);
        loadingRef.current = false;
      }
    }
  }

  // Show a new selection from its first page, within the dates set. What was picked goes: it was
  // picked from what was shown.
  function showSelection(selection: Selection) {
    setOn(selection);
    setPhotos([]);
    // The counts were the last view's: none is shown until the new one's first page says them
    setTotal(0);
    setInBackup(null);
    setKinds(null);
    setNotInBackup(0);
    setMissingFromFolder(0);
    setAsTaken(0);
    setChanged(true);
    clearPicks();
    offsetRef.current = 0;
    loadingRef.current = false;
    loadPhotos(0, selection);
  }

  // Hidden is on by itself, as on the iPhone: anything else picked leaves it
  const besideOthers = (selection: Selection): Selection => (selection.selected === HIDDEN ? { ...selection, selected: null } : selection);
  const handleAlbumSelect = (id: string) => showSelection(id === HIDDEN ? { ...ALL, selected: id } : { ...on, selected: id });
  const handleFavorites = () => showSelection(besideOthers({ ...on, favorites: !on.favorites }));
  const handlePeople = (ids: string[]) => showSelection(besideOthers({ ...on, people: ids }));

  function handleRange(next: { from: string; to: string }) {
    setRange(next);
    datesRef.current = photoDates(next.from, next.to);
    showSelection(on);
  }

  function handleKind(kind: string) {
    setKindFilter(kind);
    setChanged(true);
    clearPicks();
  }

  function clearPicks() {
    setPicked(new Set());
    setPicking(false);
    anchorRef.current = null;
  }

  // A click picks the photo once Select is on or something is picked, or with Shift, Cmd or Ctrl held;
  // otherwise it opens the photo.
  function handleTileClick(photo: PhotoAsset, e: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>) {
    if (selecting || e.shiftKey || e.metaKey || e.ctrlKey) togglePick(photo, e.shiftKey);
    else handlePhotoClick(photo);
  }

  function togglePick(photo: PhotoAsset, shift: boolean) {
    const order = filteredPhotos.map(p => p.file_hash);
    // Read now: React runs the update later, by when another click may have moved the anchor
    const anchor = anchorRef.current;
    setPicked(prev => pickPhoto(prev, order, photo.file_hash, anchor, shift));
    if (!shift || anchor === null) anchorRef.current = photo.file_hash;
  }

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400 && hasMore && !loadingRef.current) {
      loadPhotos(offsetRef.current, on);
    }
  }, [hasMore, on]);

  // What a save takes, what its notice calls it, and the folder it's named for. Save: what's shown, which is
  // the photos picked, else what the favorites, the people, the dates and the kind leave of the album, in one
  // folder named for them (photoFolder.ts). Save all: every photo and video, hidden ones too
  // (python/photos.py LIBRARY), whatever the screen shows. Without `folder` it's the whole library: the
  // window asks how to put that in folders, and each edited photo's original is kept beside it, as a copy
  // of a library should leave nothing behind.
  function whatToSave(scope: SaveScope): { title: string; folder?: string; only: Record<string, unknown> } {
    if (scope === 'all') return { title: 'Saved all photos and videos', only: { album_id: '__library__' } };
    const chosen = pickedPhotos;
    const dates = datesRef.current;
    const { from, to } = range;
    const album = albumTitle(on, albums);
    const whose = on.people.map(id => people.find(p => p.id === id) ?? { name: null });
    const folder = photoSetFolder({
      holds: chosen.length > 0 ? pickedNoun(chosen) : shownNoun(shown),
      album, kind: kindFilter, from, to, people: whose, match: on.match, ticked: chosen,
    });
    if (chosen.length > 0) return { title: `Saved ${pickedWords(chosen)}`, folder, only: { uuids: chosen.map(p => p.uuid) } };
    return {
      title: whose.length > 0 ? peopleSavedTitle(whose, on.match, album) + datesWords(from, to)
        : hasDates(dates) || kindFilter !== 'all' ? savedNarrowedTitle(album, kindFilter, from, to)
        : savedTitle(on, albums),
      folder,
      only: { ...asOptions(on), ...dates, kind: kindFilter !== 'all' ? kindFilter : undefined },
    };
  }

  const [savingScope, setSavingScope] = useState<SaveScope>('shown');
  const [choosing, setChoosing] = useState<SaveScope | null>(null);
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolders>('one');
  // Videos alone, or photos picked that are all JPEGs or PNGs already, have nothing to choose between.
  function chooseSave(scope: SaveScope) {
    if (scope === 'all' || mayHaveHeic(pickedPhotos, kindFilter)) setChoosing(scope);
    else save(scope, 'original');
  }

  function save(scope: SaveScope, format: 'original' | 'jpeg') {
    const { title, folder, only } = whatToSave(scope);
    setChoosing(null);
    setSavingScope(scope);
    run(async () => {
      const outputDir = await exportFolder();
      if (!outputDir) return null;
      const result = checkEngineResult(await sidecarCall<PhotoExportResult>('export_photos', {
        udid,
        output_dir: outputDir,
        options: {
          include_videos: true,
          format,
          jpeg_quality: 90,
          ...savedInto(folder, format, undated ? 'one' : libraryFolders),
          export_originals_if_edited: folder === undefined,
          include_metadata_sidecar: false,
          ...only,
        },
      }));
      return { title, detail: photoSaveDetail(result), path: photoSavePath(outputDir, result) };
    });
  }

  async function handlePhotoClick(photo: PhotoAsset) {
    if (!isVideo(photo)) {
      setViewing({ fileHash: photo.file_hash, filename: photo.filename });
      return;
    }

    setVideoLoading(true);
    try {
      // The computer's own video player opens it (it handles HEVC, MOV, etc.). The engine
      // hands over a copy named as on the iPhone ("IMG_0042.MOV"), never the backup's own
      // file: that one has no file type in its name, so the computer couldn't tell it was
      // a video, and from some drives macOS ran it in Terminal instead (#297).
      const result = await sidecarCall<CopiedFile>('get_photo_path', { udid, file_hash: photo.file_hash });
      // Whatever goes wrong is said. Nothing happened before when the video's file
      // wasn't there (OE-102) or when the computer couldn't open it.
      const problem = await handOver(result, window.openextract);
      if (problem) {
        notify({ kind: 'error', title: "This video couldn't be opened", detail: videoProblem(problem), area: 'photos' });
      }
    } catch (err: any) {
      notify({ kind: 'error', title: "This video couldn't be opened", detail: videoProblem(err?.message), area: 'photos' });
    } finally {
      setVideoLoading(false);
    }
  }

  // The photos listed that the backup has, of every kind, falling back to library
  // rows for an engine that doesn't report in_backup.
  const listedCount = inBackup ?? total;
  // What the grid shows of them, which is what the header counts and Save saves
  const shown: Shown = { total: listedCount, kinds, kind: kindFilter };

  const sidebar = photoSidebar(albums);
  const showingAll = on.selected === null && !on.favorites && on.people.length === 0;
  // All Photos counts what the grid shows while it's open (the DCIM scan, when Photos.sqlite
  // lists nothing), else the engine's count, so it doesn't change with the album picked. Dates
  // don't change it either: the albums beside it count all their photos too.
  const allPhotosCount = showingAll && !(range.from || range.to)
    ? listedCount : sidebar.allPhotos && albumCount(sidebar.allPhotos);
  const listedPeople = peopleShown(people, showAllPeople, on.people);
  const morePeople = people.length - listedPeople.length;
  const pickedPersons = on.people.map(id => people.find(p => p.id === id)).filter((p): p is PhotoPerson => !!p);

  // Face thumbnails for the people listed, a few at a time.
  useEffect(() => {
    let cancelled = false;
    const wanted = listedPeople.filter(p => p.face && !faces[p.id]);
    (async () => {
      for (let i = 0; i < wanted.length; i += 4) {
        const found: Record<string, string> = {};
        await Promise.all(wanted.slice(i, i + 4).map(async person => {
          const face = person.face!;
          const key = faceKey(face);
          let data = faceDataCache.get(key);
          if (!data) {
            try {
              const result = await sidecarCall<{ data?: string; error?: string }>(
                'get_face_thumbnail', { udid, ...face, px: FACE_PX });
              if (result.data && !result.error) {
                data = result.data;
                if (faceDataCache.size >= 500) faceDataCache.delete(faceDataCache.keys().next().value!);
                faceDataCache.set(key, data);
              }
            } catch {
              // The row keeps its plain circle.
            }
          }
          if (data) found[person.id] = data;
        }));
        if (cancelled || !mountedRef.current) return;
        if (Object.keys(found).length > 0) setFaces(prev => ({ ...prev, ...found }));
      }
    })();
    return () => { cancelled = true; };
  }, [udid, people, showAllPeople]);

  function toggleFolder(id: string) {
    setOpenFolders(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function sidebarItem(album: PhotoAlbum, depth = 0) {
    // Favorites goes on and off, as people do; an album takes the place of the one open
    if (album.id === FAVORITES) {
      return <SidebarButton key={album.id} title={album.title} count={albumCount(album)} selected={on.favorites} toggles onClick={handleFavorites} />;
    }
    return (
      <SidebarButton
        key={album.id}
        title={album.title}
        count={albumCount(album)}
        depth={depth}
        selected={on.selected === album.id}
        onClick={() => handleAlbumSelect(album.id)}
      />
    );
  }

  function albumTree(nodes: AlbumNode[], depth: number): JSX.Element[] {
    return nodes.flatMap(({ album, children }) => {
      if (!isFolder(album)) return [sidebarItem(album, depth)];
      const open = openFolders.has(album.id);
      return [
        <button
          key={album.id}
          onClick={() => toggleFolder(album.id)}
          aria-expanded={open}
          title={album.title}
          data-list-row=""
          className="w-full py-2 pr-3 rounded-lg text-left text-sm flex items-center gap-1 hover:bg-surface"
          style={{ paddingLeft: 4 + depth * 12 }}
        >
          <ChevronRightIcon size={14} className={`flex-shrink-0 text-text-tertiary transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className="truncate">{album.title}</span>
        </button>,
        ...(open ? albumTree(children, depth + 1) : []),
      ];
    });
  }

  const filteredPhotos = useMemo(() => photos.filter(p => isOfKind(p, kindFilter)), [photos, kindFilter]);
  const pickedPhotos = filteredPhotos.filter(p => picked.has(p.file_hash));
  const selecting = picking || picked.size > 0;
  const dated = !!(range.from || range.to);
  const narrowed = dated || kindFilter !== 'all';
  const openAlbum = albumTitle(on, albums);
  const saves = (picks = 0) => saveWhat(on, shown, picks);
  const saveWords = (what?: string) => (what ? `Save ${what}` : 'Save');
  // The smallest window with the largest text has no room for the last words
  const [all, hiddenToo] = saveAllLabel(sidebar).split(/(?=, )/);
  const nothingShown = !loading && !hasMore && filteredPhotos.length === 0;
  const howMany = shownLine(shown, dated);
  // Said once its first page is here, in the words on the screen: "Trip: 19 photos", "Photos of Mom in Trip: 12 photos"
  const whose = pickedPersons.length > 0
    ? `${peopleShowing(pickedPersons.length, on.match)} ${pickedPersons.map(personLabel).join(', ')}${openAlbum !== null ? ` in ${openAlbum}` : ''}` : openAlbum;
  const cameUp = !changed || (loading && photos.length === 0) ? ''
    : loadError && photos.length === 0 ? `Couldn't load more photos: ${loadError}`
    : `${whose !== null ? `${whose}: ` : ''}${howMany}`;

  // Escape stops picking, unless a photo or the Save dialog is open on top (Escape closes that).
  useEffect(() => {
    if (!selecting || viewing || choosing) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !windowOnTop()) clearPicks(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, viewing, choosing]);

  // A short page (or a filter that hides most of it) can leave the grid too
  // short to scroll, and then no scroll event comes to load the next page.
  useEffect(() => {
    const el = gridRef.current;
    if (!el || loading || !hasMore) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) {
      loadPhotos(offsetRef.current, on);
    }
  }, [filteredPhotos.length, loading, hasMore, on]);

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Photos"
        count={total > 0 || ((dated || !showingAll) && !loading) ? (
          <>
            {/* The open album by its name; a long one is cut short, not the count after it */}
            {openAlbum !== null && (
              <span title={openAlbum}><span className="inline-block align-bottom truncate max-w-[max(6rem,calc(100vw-690px))]">{openAlbum}</span>: </span>
            )}
            {howMany}
          </>
        ) : undefined}
        actions={
          // Each says how many it saves
          <SaveButtons
            onSave={chooseSave}
            opening={showingAll && !narrowed && pickedPhotos.length === 0}
            // All Photos leaves out the hidden ones, as on the iPhone
            narrowed={hiddenCount(sidebar) > 0}
            busy={busy}
            busyScope={savingScope}
            disabled={pickedPhotos.length === 0 && (shownCount(shown) === 0 || (narrowed && nothingShown))}
            what={saves(pickedPhotos.length)}
            label={saveWords(saves(pickedPhotos.length))}
            // Picking changes only the words: nothing beside it moves as the count goes up
            room={[saveWords(saves()), saveWords(saves(shownCount(shown) ?? listedCount))]}
            allLabel={<span>{all}<span className="max-[680px]:hidden">{hiddenToo}</span></span>}
            allHint={saveAllHint(sidebar)}
          />
        }
      />
      <span role="status" className="sr-only">{cameUp}</span>
      <SomeUnreadable words={incomplete} area="photos" />
      {/* What narrows the grid, on a row of its own: the Save buttons say what they save, and need the room above */}
      {(total > 0 || loading || dated || selecting || !showingAll) && (
        <div className="px-6 py-2 min-h-[53px] border-b border-rule flex flex-wrap items-center gap-x-4 gap-y-2">
          {!undated && <DateRange from={range.from} to={range.to} onChange={handleRange} />}
          <select
            aria-label="Show"
            value={kindFilter}
            onChange={(e) => handleKind(e.target.value)}
            className="h-9 text-sm bg-surface border border-rule rounded-full px-4"
          >
            <option value="all">All types</option>
            <option value="photo">Photos</option>
            <option value="video">Videos</option>
            <option value="live_photo">Live Photos</option>
            <option value="screenshot">Screenshots</option>
          </select>
          <div className="ml-auto flex items-center gap-4">
            {selecting && (
              <p role="status" className={`text-sm text-right ${pickedPhotos.length > 0 ? 'text-text-primary font-medium' : 'text-text-secondary'}`}>
                {pickingHint(pickedPhotos)}
              </p>
            )}
            <button
              onClick={() => (selecting ? clearPicks() : setPicking(true))}
              disabled={!selecting && shownCount(shown) === 0}
              aria-pressed={selecting}
              className="hearth-ghost-btn"
            >
              {selecting ? 'Cancel' : 'Select'}
            </button>
          </div>
        </div>
      )}
      {/* Only once Select is pressed: a photo ticked on its corner mustn't move the rest */}
      {picking && <p className="px-6 py-2 text-sm text-text-secondary border-b border-rule">{SELECT_NOTE}</p>}
      {missingFromFolder > 0 && listedCount > 0 && (
        <p className="px-6 py-2 text-sm text-text-secondary border-b border-rule">{moreMissingFromFolder(missingFromFolder)}</p>
      )}
      {asTaken > 0 && (
        <p className="px-6 py-2 text-sm text-text-secondary border-b border-rule">{editsNotInBackup(asTaken)}</p>
      )}
      {notInBackup > 0 && listedCount > 0 && (
        <MissingFilesNote className="px-6 py-2 text-sm text-text-secondary border-b border-rule" line={moreOnlyInIcloud(notInBackup)} howTo={ICLOUD_PHOTOS_HOW_TO} one={notInBackup === 1} />
      )}
      {pickedPersons.length > 0 && (
        <div role="group" aria-label="People picked" className="px-6 py-2 border-b border-rule flex items-center gap-2 flex-wrap text-sm">
          <span className="text-text-secondary">{peopleShowing(pickedPersons.length, on.match)}</span>
          {pickedPersons.map(person => (
            <span key={person.id} className="inline-flex items-center gap-1.5 pl-1 pr-1 py-0.5 rounded-full bg-accent-wash">
              <FaceCircle data={faces[person.id]} size={20} />
              <span className="max-w-[160px] truncate">{personLabel(person)}</span>
              <button
                onClick={() => handlePeople(togglePerson(on.people, person.id))}
                aria-label={`Remove ${personLabel(person)}`}
                className="w-5 h-5 rounded-full flex items-center justify-center text-text-tertiary hover:bg-surface"
              >
                ×
              </button>
            </span>
          ))}
          {pickedPersons.length > 1 && (
            <span role="group" aria-label="Which photos" className="inline-flex rounded-full border border-rule overflow-hidden">
              {(['any', 'all'] as const).map(match => (
                <button
                  key={match}
                  onClick={() => showSelection({ ...on, match })}
                  aria-pressed={on.match === match}
                  className={`px-3 py-0.5 ${on.match === match ? 'bg-accent-wash font-medium' : 'hover:bg-surface'}`}
                >
                  {match === 'any' ? 'Any of them' : 'All together'}
                </button>
              ))}
            </span>
          )}
          <button onClick={() => handlePeople([])} className="ml-auto text-accent hover:underline">Clear</button>
        </div>
      )}

      <div className="flex-1 flex overflow-hidden">
        {/* Album sidebar */}
        {(hasSidebar(sidebar) || people.length > 0) && (
          <nav {...listKeys} aria-label="Albums" className="w-[240px] flex-shrink-0 border-r border-rule overflow-y-auto py-2 px-2">
            <SidebarButton
              title="All Photos"
              count={allPhotosCount || undefined}
              selected={showingAll}
              onClick={() => showSelection(ALL)}
            />
            {sidebar.smart.map(album => sidebarItem(album))}
            {sidebar.albums.length > 0 && <SidebarHeading>Albums</SidebarHeading>}
            {albumTree(sidebar.albums, 0)}
            {sidebar.shared.length > 0 && <SidebarHeading>Shared albums</SidebarHeading>}
            {sidebar.shared.map(album => sidebarItem(album))}
            {people.length > 0 && (
              <>
                {/* The groups the iPhone's Photos app made of the faces it found; most are never named. */}
                <SidebarHeading>People</SidebarHeading>
                {listedPeople.map(person => (
                  <PersonButton
                    key={person.id}
                    person={person}
                    face={faces[person.id]}
                    picked={on.people.includes(person.id)}
                    onClick={() => handlePeople(togglePerson(on.people, person.id))}
                  />
                ))}
                {morePeople > 0 && (
                  <button
                    data-list-row=""
                    onClick={() => setShowAllPeople(true)}
                    className="w-full py-2 px-3 rounded-lg text-left text-sm text-accent hover:bg-surface"
                  >
                    {showMorePeople(morePeople)}
                  </button>
                )}
              </>
            )}
          </nav>
        )}

        {/* Photo grid */}
        <div ref={gridRef} className={`flex-1 relative overflow-y-auto [overflow-anchor:none] p-4 ${selecting ? 'select-none' : ''}`} onScroll={handleScroll}>
          <PhotoGrid
            photos={filteredPhotos}
            // Screen readers can't count the photos that aren't drawn
            total={shownCount(shown)}
            udid={udid}
            picked={picked}
            selecting={selecting}
            onOpen={handleTileClick}
            onPick={togglePick}
          />
          {loading && (
            <div className="flex justify-center py-8 text-accent">
              <OrganicLoader size={56} />
            </div>
          )}
          {loadError && (
            <div className="text-center py-8 text-sm text-text-secondary">Couldn't load more photos: {loadError}</div>
          )}
          {!loadError && nothingShown && (
            <EmptyState
              icon={CameraIcon}
              title={kindFilter !== 'all' ? 'None of this type here' : dated ? 'Nothing from these dates' : showingAll ? 'No photos in this backup' : 'No photos here'}
              detail={listedCount !== 0 ? undefined
                : notInBackup > 0 ? <MissingFilesNote line={noPhotosHere(missingFromFolder, notInBackup) ?? ''} howTo={ICLOUD_PHOTOS_HOW_TO} one={notInBackup === 1} />
                : noPhotosHere(missingFromFolder, notInBackup)}
              action={dated ? <button onClick={() => handleRange(ANY_DATE)} className="hearth-ghost-btn">Any date</button> : undefined}
            />
          )}
        </div>
      </div>

      {viewing && (
        <TimelinePhotoLightbox
          fileHash={viewing.fileHash}
          udid={udid}
          filename={viewing.filename}
          onClose={() => setViewing(null)}
        />
      )}

      {choosing && (
        <SaveDialog
          title={choosing === 'all' ? saveAllLabel(sidebar) : saveWords(saves(pickedPhotos.length))}
          formats={[FORMATS.originals, FORMATS.jpeg]}
          onSave={format => save(choosing, format === 'jpeg' ? 'jpeg' : 'original')}
          onCancel={() => setChoosing(null)}
        >
          {/* With no Photos library there are no albums and no dates to go by */}
          {!undated && whatToSave(choosing).folder === undefined && (
            <PhotoFolders value={libraryFolders} onChange={setLibraryFolders} albums={hasAlbums(albums)} />
          )}
        </SaveDialog>
      )}

      {/* Video loading overlay: the video is copied out of the backup first, which takes a while for a long one */}
      {videoLoading && (
        <div className="fixed inset-0 bg-black/40 flex flex-col items-center justify-center gap-3 z-50 pointer-events-none">
          <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin" />
          <div className="text-white/90 text-sm">{VIDEO_GETTING_READY}</div>
        </div>
      )}
    </div>
  );
}

interface PersonButtonProps {
  person: PhotoPerson;
  face?: string;
  picked: boolean;
  onClick: () => void;
}

/** A row of the People list: the face, the name or "Unnamed person", and the photos in the backup. Picking toggles. */
function PersonButton({ person, face, picked, onClick }: PersonButtonProps) {
  return (
    <button
      data-list-row=""
      onClick={onClick}
      aria-pressed={picked}
      aria-label={personDescription(person)}
      title={personDescription(person)}
      className={`w-full py-1.5 pl-2 pr-3 rounded-lg text-left text-sm flex items-center gap-2 ${
        picked ? 'bg-accent-wash font-medium' : 'hover:bg-surface'
      }`}
    >
      <FaceCircle data={face} size={28} />
      <span className={`truncate flex-1 ${person.name ? '' : 'text-text-secondary'}`}>{personLabel(person)}</span>
      <span className="text-xs text-text-tertiary flex-shrink-0 ml-1">{person.in_backup.toLocaleString()}</span>
    </button>
  );
}

/** A face thumbnail in a circle, or an empty circle while it loads (or when there's no face to show). */
function FaceCircle({ data, size }: { data?: string; size: number }) {
  return data ? (
    <img src={`data:image/jpeg;base64,${data}`} alt="" className="rounded-full object-cover flex-shrink-0" style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden="true" className="rounded-full bg-surface border border-rule flex-shrink-0" style={{ width: size, height: size }} />
  );
}

function SidebarHeading({ children }: { children: string }) {
  return <h3 className="px-3 pt-4 pb-1 text-xs uppercase tracking-wide text-text-tertiary font-medium">{children}</h3>;
}

interface SidebarButtonProps {
  title: string;
  count?: number;
  depth?: number;
  selected: boolean;
  /** A click takes it off again, as for a person. */
  toggles?: boolean;
  onClick: () => void;
}

function SidebarButton({ title, count, depth = 0, selected, toggles, onClick }: SidebarButtonProps) {
  return (
    <button
      data-list-row=""
      onClick={onClick}
      aria-current={selected && !toggles ? 'true' : undefined}
      aria-pressed={toggles ? selected : undefined}
      className={`w-full py-2 pr-3 rounded-lg text-left text-sm flex justify-between ${
        selected ? 'bg-accent-wash font-medium' : 'hover:bg-surface'
      }`}
      // Inside a folder, one step in from the folder's name (which starts past its arrow, at 22).
      style={{ paddingLeft: depth > 0 ? 22 + depth * 12 : 12 }}
      title={title}
    >
      <span className="truncate">{title}</span>
      {count !== undefined && <span className="text-xs text-text-tertiary flex-shrink-0 ml-1">{count}</span>}
    </button>
  );
}
