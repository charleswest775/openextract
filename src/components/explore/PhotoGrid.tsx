import { memo, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { CheckIcon, HeartIcon, PlayIcon } from '../shared/Icons';
import { pressable } from '../../lib/focus';
import { usePhotoWindow } from '../../hooks/usePhotoWindow';
import { isVideo } from '../../lib/photoSelection';
import { thumbnailFailed, thumbnailOf, thumbnailsVersion, wantThumbnails, watchThumbnails } from '../../lib/photoThumbs';

export interface PhotoAsset {
  uuid: string;
  filename: string;
  file_hash: string;
  kind: string;
  date_created: string | null;
  width: number;
  height: number;
  duration: number;
  favorite: boolean;
}

/** The keys held down with a click, or with Enter. */
type Held = Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>;

interface Props {
  /** Every photo to show, in order. Only the ones near the screen are drawn. */
  photos: PhotoAsset[];
  /** How many there are with those not listed yet, null when that isn't known. */
  total: number | null;
  udid: string;
  /** The file_hash of each photo picked to save. */
  picked: ReadonlySet<string>;
  selecting: boolean;
  onOpen: (photo: PhotoAsset, held: Held) => void;
  onPick: (photo: PhotoAsset, shift: boolean) => void;
}

/**
 * The Photos screen's grid of square pictures. Photos far from the screen aren't in the page, only
 * space as tall as their rows (usePhotoWindow), and only drawn ones have their pictures fetched
 * (photoThumbs.ts), so a library of 50,000 is no heavier than one of 500.
 *
 * Its parent is the element that scrolls, which needs `overflow-anchor: none` and to be `relative`.
 */
export default function PhotoGrid({ photos, total, udid, picked, selecting, onOpen, onPick }: Props) {
  const { gridRef, tallRef, drawn, keep, stop, onKeyDown } = usePhotoWindow(photos, near => wantThumbnails(udid, near.map(p => p.file_hash)), selecting, picked.size === 0);
  useSyncExternalStore(watchThumbnails, thumbnailsVersion, thumbnailsVersion);
  // Gone from the screen: no more pictures are needed
  useEffect(() => () => wantThumbnails(udid, []), [udid]);

  // The same two functions every time, so only the photos that change are drawn again
  const latest = useRef({ onOpen, onPick });
  latest.current = { onOpen, onPick };
  const open = useCallback((photo: PhotoAsset, held: Held) => latest.current.onOpen(photo, held), []);
  const pick = useCallback((photo: PhotoAsset, shift: boolean) => latest.current.onPick(photo, shift), []);

  return (
    <div
      ref={gridRef}
      role="list"
      className="grid gap-1"
      // lib/photoGrid.ts works out the same columns: change both
      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}
      onMouseDownCapture={e => keep(e.target)}
      onFocusCapture={e => keep(e.target)}
      onKeyDown={onKeyDown}
    >
      {drawn.runs.flatMap(run => [
        // Named for the photo after it: a block that kept its name would be moved, and the photos with it
        <Space key={`before ${photos[run.from].file_hash}`} height={run.before} />,
        ...photos.slice(run.from, run.to).map((photo, n) => (
          <PhotoTile
            key={photo.file_hash}
            photo={photo}
            place={run.from + n + 1}
            total={total}
            thumb={thumbnailOf(photo.file_hash)}
            failed={thumbnailFailed(photo.file_hash)}
            on={picked.has(photo.file_hash)}
            selecting={selecting}
            stop={run.from + n === stop}
            onOpen={open}
            onPick={pick}
          />
        )),
      ])}
      <Space key="after" height={drawn.after} />
      <div ref={tallRef} aria-hidden="true" className="absolute top-0 left-0 w-px" />
    </div>
  );
}

/** Stands for rows of photos that aren't drawn. */
function Space({ height }: { height: number }) {
  return height > 0 ? <div aria-hidden="true" data-space style={{ height, gridColumn: '1 / -1' }} /> : null;
}

const PhotoTile = memo(function PhotoTile({ photo, place, total, thumb, failed, on, selecting, stop, onOpen, onPick }: {
  photo: PhotoAsset;
  place: number;
  total: number | null;
  thumb: string | undefined;
  failed: boolean;
  on: boolean;
  selecting: boolean;
  /** The one photo Tab stops at, and then at its tick. */
  stop: boolean;
  onOpen: (photo: PhotoAsset, held: Held) => void;
  onPick: (photo: PhotoAsset, shift: boolean) => void;
}) {
  const video = isVideo(photo);
  return (
    <div
      role="listitem"
      // Where it is in the whole list, for screen readers, which can't count the ones that aren't drawn
      aria-posinset={place}
      aria-setsize={total ?? -1}
      data-photo={photo.file_hash}
      // Scrolled to, it stands as far from the pane's edge as the first and the last do
      className="aspect-square min-w-0 min-h-0 relative group cursor-pointer scroll-m-4"
      onClick={(e) => onOpen(photo, e)}
    >
      {/* The photo itself is the button that shows it large, or picks it while picking */}
      <div
        {...pressable(e => onOpen(photo, e))}
        tabIndex={stop ? 0 : -1}
        aria-label={photo.filename}
        aria-pressed={selecting ? on : undefined}
        className="h-full bg-gray-100 rounded overflow-hidden"
      >
      {thumb ? (
        <img
          src={`data:image/jpeg;base64,${thumb}`}
          alt={photo.filename}
          className="w-full h-full object-cover"
          loading="lazy"
        />
      ) : video && failed ? (
        // The backup has no picture of it: when it was taken tells it from the others
        <div className="w-full h-full flex flex-col items-center justify-center bg-gray-800 text-white/80">
          <svg className="w-10 h-10 mb-1 text-white/60 group-hover:text-white transition-colors" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
          {photo.date_created && <span className="text-xs">{takenOn(photo.date_created)}</span>}
          <span className="text-xs text-white/60">{photo.filename.length > 16 ? photo.filename.slice(0, 14) + '...' : photo.filename}</span>
        </div>
      ) : failed ? (
        <div className="w-full h-full flex flex-col items-center justify-center text-text-tertiary">
          <svg className="w-8 h-8 mb-1" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.41a2.25 2.25 0 013.182 0l2.909 2.91m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
          </svg>
          <span className="text-xs">{photo.filename.length > 16 ? photo.filename.slice(0, 14) + '...' : photo.filename}</span>
        </div>
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          <div className="w-5 h-5 border-2 border-gray-300 border-t-gray-500 rounded-full animate-spin" />
        </div>
      )}
      </div>
      {photo.duration > 0 && (
        <div className="absolute bottom-1 right-1 bg-black/60 text-white text-xs px-1 rounded flex items-center gap-1">
          {thumb && <PlayIcon size={10} className="fill-current" />}
          {Math.floor(photo.duration / 60)}:{String(Math.floor(photo.duration % 60)).padStart(2, '0')}
        </div>
      )}
      {photo.favorite && (
        // A white heart at the bottom left, where the iPhone's Photos app has it
        <div
          role="img"
          aria-label="Favorite"
          title="Favorite"
          className="absolute bottom-1.5 left-1.5 text-white drop-shadow-[0_0_2px_rgba(0,0,0,0.7)]"
        >
          <HeartIcon size={16} className="fill-current" />
        </div>
      )}
      {on && <div className="absolute inset-0 rounded ring-4 ring-inset ring-accent bg-black/10 pointer-events-none" />}
      {/* Picks it to save; shown on hover, and on every photo while picking */}
      <button
        type="button"
        aria-label={`Select ${photo.filename}`}
        aria-pressed={on}
        // While picking, the photo does the same: one stop with Tab, not two
        tabIndex={selecting || !stop ? -1 : undefined}
        onClick={(e) => { e.stopPropagation(); onPick(photo, e.shiftKey); }}
        className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-full border-2 border-white shadow flex items-center justify-center transition-opacity focus-visible:opacity-100 ${
          on ? 'bg-accent text-white opacity-100'
            : `bg-black/30 text-transparent hover:text-white/80 ${selecting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`
        }`}
      >
        <CheckIcon size={14} />
      </button>
    </div>
  );
});

/** "Aug 14, 2025", in this computer's time zone. */
function takenOn(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
