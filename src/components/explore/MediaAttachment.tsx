import {
  createContext, useContext, useEffect, useRef, useState,
  type ReactElement, type ReactNode, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, FileText, ImageOff, MessageSquare, Mic, Music, Paperclip, Play, X } from 'lucide-react';
import { clearWithBackup } from '../../lib/backupCaches';
import { sidecarCall } from '../../lib/ipc';
import { appleSoundKind, decodeAppleAudio, isAmrFile } from '../../lib/appleAudio';
import { localMediaUrl } from '../../lib/openFile';
import { soundName, type Sent } from '../../lib/soundName';
import {
  attachmentKind, documentName, durationText, fileTypeLabel, fitBox, formatBytes, handOver, kindLabel, missingLabel,
  missingText, nothingKnown, splitExtension, type AttachmentKind, type MediaSource,
} from '../../lib/whatsapp';
import { useInView } from '../../hooks/useNearScreen';
import { useOnTop } from '../shared/Dialog';
import { ExportIcon } from '../shared/Icons';
import { useSaveAction } from '../../hooks/useSaveAction';
import { isCovered } from '../../lib/focus';
import { saveChatMedia } from '../../lib/saveData';
import type { AttachmentResult } from '../../types/whatsapp';
import type { AttachmentProps, MapPreviewProps } from './ChatBubble';

/*
 * Photos, videos, voice messages, documents and stickers in a chat, from
 * Messages (sms.db, get_attachment) or WhatsApp (ChatStorage,
 * get_whatsapp_attachment). Each file is asked for from its own source only:
 * the two databases number their files separately, and the same id in the
 * other one is somebody else's file, so every cache below is keyed by source.
 *
 * The engine answers one call at a time, so a page of 200 messages mustn't ask
 * for 200 full-size photos at once: pictures load small (a thumbnail the
 * engine makes from the photo; for a WhatsApp video or map, WhatsApp's own
 * small stored one, which is too soft to stand for a photo), only while
 * they're on or near the screen and two at a time; full size only in the
 * viewer, sound only when Play is pressed, and a video's poster frame, when
 * there's no stored one, one at a time and only for smaller videos. Each
 * picture's space is set before it loads, so the chat doesn't move as they
 * arrive.
 *
 * Videos play in the app, from a copy the engine makes (as_file), through the
 * local-media:// protocol (electron/localMedia.ts); one that can't play here
 * (a codec this computer lacks) offers another app instead. Documents and the
 * sounds the app can't play open in the computer's own apps, but only the
 * kinds the engine says are safe to open: a program or script someone sent is
 * shown in its folder, never run. Files that aren't in the backup are never
 * asked for.
 *
 * size 'bubble' draws a file as a chat shows it; 'tile' as a small square for
 * the cards on the Timeline and People screens, where a click on the file
 * mustn't also open the card; 'grid' as a square filling its cell in a chat's
 * Media view (ChatMediaView), which opens photos and videos in its own viewer
 * (onOpen) so it can step through them.
 */

export type { MediaSource };
export type MediaSize = 'bubble' | 'tile' | 'grid';

const METHOD: Record<MediaSource, string> = { messages: 'get_attachment', whatsapp: 'get_whatsapp_attachment' };

type Loaded = { url: string } | { missing: true } | { tooLarge: true } | { noThumbnail: true } | { error: string };

// Pictures already read, so scrolling back or reopening a chat doesn't ask again.
// Thumbnails and posters are small; full-size photos are kept only a few at a time.
const thumbs = new Map<string, Loaded>();
const fulls = new Map<string, Loaded>();
const inFlight = new Map<string, Promise<Loaded>>();
// A photo's own shape, learnt from its thumbnail, so its box fits it the next time it's drawn
const shapes = new Map<string, { width: number; height: number }>();
// Poster frames made from a copy of the video (null: none could be made, don't try again)
const posters = new Map<string, string | null>();
clearWithBackup(() => [thumbs, fulls, inFlight, shapes, posters].forEach(kept => kept.clear()));
const THUMB_CACHE = 400;
const FULL_CACHE = 12;
const POSTER_CACHE = 200;

// A video is copied out of the backup to make its poster only when its size is known and at most
// this (a bigger copy takes too long and fills the temporary folder); others show a plain play tile
const POSTER_MAX_BYTES = 50 * 1024 * 1024;
const POSTER_PX = 480;
const TILE = 72;
const TILE_BOX = { width: TILE, height: TILE };
// A Media view tile fills its grid cell, square
const GRID_BOX = { width: '100%', aspectRatio: '1 / 1' } as const;
// A picture whose shape isn't known yet is drawn in a box this size, cropped to fit
const UNKNOWN_SHAPE = { width: 220, height: 220 };

function remember<V>(cache: Map<string, V>, max: number, key: string, value: V) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > max) cache.delete(cache.keys().next().value as string);
}

const fileKey = (source: MediaSource, udid: string, attachmentId: number) => `${source}:${udid}:${attachmentId}`;
const pictureKey = (source: MediaSource, udid: string, attachmentId: number, thumbnail: boolean) =>
  `${fileKey(source, udid, attachmentId)}:${thumbnail ? 'thumb' : 'full'}`;

function ask(source: MediaSource, udid: string, attachmentId: number,
  opts: { thumbnail?: boolean; as_file?: boolean; from_photo?: boolean } = {}) {
  return sidecarCall<AttachmentResult>(METHOD[source], { udid, attachment_id: attachmentId, ...opts });
}

function message(e: unknown): string {
  return String((e as Error)?.message ?? e);
}

function readResult(r: AttachmentResult | null | undefined): Loaded {
  if (!r) return { error: 'No answer from the engine' };
  if (r.empty_reason === 'not_in_backup') return { missing: true };
  if (r.error) return { error: r.error };
  if (r.too_large) return { tooLarge: true };
  if (r.no_thumbnail) return { noThumbnail: true };
  if (!r.data) return { error: "The file couldn't be read" };
  return { url: `data:${r.mime_type || 'application/octet-stream'};base64,${r.data}` };
}

/**
 * A picture as a data: URL, read once and kept. Errors aren't kept, so a later look tries again.
 * `fromPhoto`: a WhatsApp photo's thumbnail is made from the photo itself (sharp), not WhatsApp's
 * stored one (blurry at a chat's size); the engine falls back to the stored one when it must.
 */
function loadPicture(source: MediaSource, udid: string, attachmentId: number, thumbnail: boolean,
  fromPhoto = false): Promise<Loaded> {
  const key = pictureKey(source, udid, attachmentId, thumbnail);
  const cache = thumbnail ? thumbs : fulls;
  const known = cache.get(key);
  if (known) return Promise.resolve(known);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const p = ask(source, udid, attachmentId, thumbnail ? { thumbnail: true, ...(fromPhoto ? { from_photo: true } : {}) } : {})
    .then(r => {
      if (r?.width && r?.height) remember(shapes, THUMB_CACHE, fileKey(source, udid, attachmentId), { width: r.width, height: r.height });
      return readResult(r);
    }, (e: unknown) => ({ error: message(e) }) as Loaded)
    .then(loaded => {
      if (!('error' in loaded)) remember(cache, thumbnail ? THUMB_CACHE : FULL_CACHE, key, loaded);
      return loaded;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/**
 * Whether a picture is first shown from a thumbnail: for a photo, one the engine
 * makes from it (WhatsApp's or Messages'); for a WhatsApp sticker, WhatsApp's
 * stored one when it has one. A Messages sticker is read as it is, so it keeps
 * its see-through background.
 */
function startsSmall(source: MediaSource, attachment: AttachmentProps['attachment'], kind: AttachmentKind): boolean {
  if (kind === 'image') return true;
  return source === 'whatsapp' && !!attachment.thumbnail_path;
}

/** A WhatsApp photo's thumbnail is made from the photo, not WhatsApp's small stored one (see loadPicture). */
function thumbnailFromPhoto(source: MediaSource, kind: AttachmentKind): boolean {
  return source === 'whatsapp' && kind === 'image';
}

/**
 * No thumbnail after all (WhatsApp's stored one is gone, or Messages couldn't
 * make one): the picture itself is tried instead, if it's small enough.
 */
function wantsWhole(source: MediaSource, l: Loaded): boolean {
  return 'noThumbnail' in l || 'error' in l || (source === 'whatsapp' && 'missing' in l);
}

/** The picture a tile shows, when it has already been read: shown at once, with no wait. */
function keptPicture(source: MediaSource, udid: string, attachmentId: number, small: boolean): Loaded | null {
  if (small) {
    const t = thumbs.get(pictureKey(source, udid, attachmentId, true));
    if (!t) return null;
    if (!wantsWhole(source, t)) return t;
  }
  return fulls.get(pictureKey(source, udid, attachmentId, false)) ?? null;
}

// ── Pictures, two at a time ──────────────────────────────────────────────────
// Making a thumbnail of an iPhone photo (HEIC) keeps the engine busy for up to a second
// or so, and it answers one call at a time. If every picture asked as soon as it came
// near the screen, a quick flick down a chat, or a few clicks from one person to the
// next, would line up minutes of thumbnails ahead of whatever is clicked next.
//
// So the pictures in chats and on cards wait their turn in a line here, and only two at
// a time are with the engine. A picture leaves the line as soon as no tile is waiting
// for it any more (its tile scrolled out of the look-ahead, or went away because another
// chat or person was opened), so the line only ever holds what's on or near the screen;
// a tile that comes back joins the end of the line again. Pictures already read show at
// once, without waiting, and a photo opened full size (someone clicked it) doesn't
// queue at all: it goes straight to the engine, behind only what's already with it.

const PICTURES_AT_ONCE = 2;

type PictureJob = {
  /** How many tiles are waiting for this picture (two tiles can show the same file). */
  waiting: number;
  load: () => Promise<Loaded>;
  /** Hands the tiles the picture, or undefined when it left the line unsent. */
  finish: (l: Loaded | undefined) => void;
  result: Promise<Loaded | undefined>;
};

// Pictures waiting their turn, oldest first, by the same keys as the caches
const pictureLine = new Map<string, PictureJob>();
let picturesSent = 0;

type Turn = {
  /** The picture, or undefined when it left the line before it was sent. */
  result: Promise<Loaded | undefined>;
  /** This tile isn't waiting any more (scrolled away, or gone). */
  withdraw: () => void;
};

/** A picture for a tile: from the caches straight away, or else in its turn. */
function pictureTurn(source: MediaSource, udid: string, attachmentId: number, thumbnail: boolean, fromPhoto = false): Turn {
  const key = pictureKey(source, udid, attachmentId, thumbnail);
  const known = (thumbnail ? thumbs : fulls).get(key);
  if (known) return { result: Promise.resolve(known), withdraw: () => {} };
  const sent = inFlight.get(key);
  if (sent) return { result: sent, withdraw: () => {} };
  let job = pictureLine.get(key);
  if (!job) {
    let finish: (l: Loaded | undefined) => void = () => {};
    const result = new Promise<Loaded | undefined>(resolve => { finish = resolve; });
    job = { waiting: 0, load: () => loadPicture(source, udid, attachmentId, thumbnail, fromPhoto), finish, result };
    pictureLine.set(key, job);
  }
  const mine = job;
  mine.waiting++;
  let withdrawn = false;
  sendPictures();
  return {
    result: mine.result,
    withdraw: () => {
      if (withdrawn) return;
      withdrawn = true;
      mine.waiting--;
      // Nobody waiting for it now: out of the line unsent (one already sent just finishes, and is kept)
      if (mine.waiting <= 0 && pictureLine.get(key) === mine) {
        pictureLine.delete(key);
        mine.finish(undefined);
      }
    },
  };
}

/** Sends the next pictures in the line while fewer than two are with the engine. */
function sendPictures() {
  while (picturesSent < PICTURES_AT_ONCE) {
    const next = pictureLine.entries().next();
    if (next.done) return;
    const [key, job] = next.value;
    pictureLine.delete(key);
    picturesSent++;
    job.load()
      .catch((e: unknown): Loaded => ({ error: message(e) }))
      .then(job.finish)
      .finally(() => {
        picturesSent--;
        sendPictures();
      });
  }
}

// ── Video posters, one copy at a time ────────────────────────────────────────
// Making a poster copies the video out of the backup first, which keeps the engine busy
// and fills the temporary folder. So it's only done for videos whose size is known and
// small enough (POSTER_MAX_BYTES), one after another, and only for tiles still on or near
// the screen when their turn comes: a tile scrolled past stops waiting for its poster, so
// scrolling down a stream of clips doesn't copy each one of them. A poster once made is
// kept, so scrolling back up doesn't copy the video again.

let posterLine: Promise<unknown> = Promise.resolve();
const posterPending = new Map<string, Promise<string | null | undefined>>();
// How many tiles on or near the screen are waiting for each poster right now
const posterWanted = new Map<string, number>();

/** Whether this computer can make a poster from a copy (macOS and Windows; not Linux). */
function canMakePosters(): boolean {
  const bridge = typeof window !== 'undefined' ? window.openextract : undefined;
  return !!bridge && typeof bridge.mediaThumbnail === 'function' && (bridge.platform === 'darwin' || bridge.platform === 'win32');
}

/** A poster for the video, made from a copy of it; undefined when nobody wanted it any more by its turn. */
function makePoster(source: MediaSource, udid: string, attachmentId: number): Promise<string | null | undefined> {
  const key = fileKey(source, udid, attachmentId);
  if (posters.has(key)) return Promise.resolve(posters.get(key));
  const pending = posterPending.get(key);
  if (pending) return pending;
  const p = posterLine.then(async () => {
    try {
      // Asked again right before copying: no tile on or near the screen wants it now, no copy
      if (!posterWanted.get(key)) return undefined;
      let url: string | null = null;
      try {
        const r = await ask(source, udid, attachmentId, { as_file: true });
        if (r?.path) url = (await window.openextract.mediaThumbnail(r.path, POSTER_PX)) || null;
      } catch {
        url = null; // no poster: the plain play tile
      }
      remember(posters, POSTER_CACHE, key, url);
      return url;
    } finally {
      // Out of the line the moment it's done, so a tile that comes back later asks afresh
      posterPending.delete(key);
    }
  });
  posterLine = p.catch(() => undefined);
  posterPending.set(key, p);
  return p;
}

/** A poster already made for this tile (or WhatsApp's stored thumbnail, already read): shown at once. */
function keptPoster(source: MediaSource, udid: string, attachmentId: number, stored: boolean): string | null {
  if (stored) {
    const t = thumbs.get(pictureKey(source, udid, attachmentId, true));
    return t && 'url' in t ? t.url : null;
  }
  return posters.get(fileKey(source, udid, attachmentId)) ?? null;
}

/** Copy the file out of the backup and hand it to the computer (another app, or its folder). */
async function openInApp(source: MediaSource, udid: string, attachmentId: number): Promise<string | null> {
  try {
    const r = await ask(source, udid, attachmentId, { as_file: true });
    return await handOver(r, window.openextract);
  } catch (e) {
    return message(e);
  }
}

function muted(onColour: boolean) {
  return onColour ? 'text-white/75' : 'text-text-tertiary';
}

/** "Opening…", or why it didn't open, under a file. */
function Status({ text, onColour, tile = false }: { text: string | null; onColour: boolean; tile?: boolean }) {
  if (!text) return null;
  return <div role="status" className={`text-xs mt-1 ${tile ? 'max-w-[12rem]' : ''} ${muted(onColour)}`}>{text}</div>;
}

/** Viewers sit over the whole window, whatever the list they were opened from is inside. */
function Overlay({ children }: { children: ReactElement }) {
  return typeof document === 'undefined' || !document.body ? children : createPortal(children, document.body);
}

/**
 * True while the component is on screen, for work that finishes after an
 * await. Set in the effect itself, not only at first render: in development
 * React mounts, unmounts and mounts again, and a flag only ever cleared would
 * stay false after that.
 */
export function useAlive(): RefObject<boolean> {
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return alive;
}

/**
 * Opening a file in another app: `open()` copies it out and hands it over;
 * `status` says "Opening…" and then what happened, or null when it opened.
 */
export function useOpener(udid: string, attachmentId: number, source: MediaSource = 'whatsapp') {
  const [status, setStatus] = useState<string | null>(null);
  const alive = useAlive();
  async function open() {
    setStatus('Opening…');
    const said = await openInApp(source, udid, attachmentId);
    if (alive.current) setStatus(said);
  }
  return { status, open };
}

/** The chat that the files drawn inside were sent in: an opened picture or video is saved from it. */
export const ChatOfFiles = createContext<{ chat_id: number; name: string } | null>(null);

/**
 * Saving the picture or video that's open, as the Media view's Save does. `status` says how it went, as the
 * notice is behind the viewer. No `save` where its chat isn't known.
 */
function useSaver(udid: string, attachmentId: number, source: MediaSource) {
  const chat = useContext(ChatOfFiles);
  const { busy, run } = useSaveAction(source);
  const [status, setStatus] = useState<string | null>(null);
  const save = chat ? () => run(async () => {
    setStatus(null);
    try {
      const saved = await saveChatMedia(udid, source, chat, { attachmentIds: [attachmentId] });
      setStatus(saved?.title ?? null);
      return saved;
    } catch (e) {
      setStatus(`Couldn't save it: ${message(e)}`);
      throw e;
    }
  }) : undefined;
  return { save, busy, status };
}

// ── Not in the backup ──────────────────────────────────────────────────────

function glyphFor(kind: AttachmentKind) {
  return kind === 'image' || kind === 'sticker' ? ImageOff : kind === 'voice' ? Mic : kind === 'audio' ? Music : kind === 'document' ? FileText : Play;
}

function Missing({ kind, attachment, onColour, tile = false, grid = false }: {
  kind: AttachmentKind; attachment: AttachmentProps['attachment']; onColour: boolean; tile?: boolean; grid?: boolean;
}) {
  const name = kind === 'document' ? documentName(attachment) : '';
  // Nothing known about it (a photo or file whose record iOS removed): a paperclip, not a document
  const Glyph = nothingKnown(attachment) ? Paperclip : glyphFor(kind);
  const text = missingLabel(attachment, kind);
  if (tile) {
    return (
      <span
        role="img"
        aria-label={name ? `${name}: ${text}` : text}
        title={name ? `${name}: ${text}` : text}
        className={`flex flex-col items-center justify-center gap-1 rounded-lg bg-black/5 text-text-tertiary leading-tight text-center px-1 ${grid ? 'text-xs' : 'text-[11px]'}`}
        style={grid ? GRID_BOX : TILE_BOX}
      >
        <Glyph size={grid ? 22 : 18} />
        Not in backup
      </span>
    );
  }
  return (
    <div className={`flex items-start gap-2 text-xs italic ${muted(onColour)}`}>
      <Glyph size={15} className="flex-shrink-0 mt-px" />
      <span className="min-w-0">
        {name && <span className="block not-italic font-medium truncate">{name}</span>}
        {text}
      </span>
    </div>
  );
}

// ── The viewer: a photo full size, or a video playing ──────────────────────

type Opener = ReturnType<typeof useOpener>;
type Saver = ReturnType<typeof useSaver>;

/**
 * Stepping through a chat's photos and videos in the viewer (the Media view):
 * Previous and Next (and the arrow keys), where it is ("3 of 120"), who sent
 * it and when, and a way to the message it came with.
 */
export interface ViewerSteps {
  position: string;
  caption?: string;
  onPrev?: () => void;
  onNext?: () => void;
  onShowInChat?: () => void;
}

// ── The window's own buttons, while a viewer is open ──
// On a Mac the window's close, minimise and zoom buttons sit inside the app's own title bar,
// so over the dark viewer they looked like its close button, in the corner where photo viewers
// put one: a click on the red one closed the window, and the backup with it. While a viewer is
// open they're hidden, and the viewer's Close sits where they were (onMac, viewerFrame). The
// Photos screen's and the Timeline's photo viewer (TimelinePhotoLightbox) does the same.

let viewersOpen = 0;
let buttonsHidden = false;
let showButtonsLater: ReturnType<typeof setTimeout> | null = null;

function windowButtons(visible: boolean) {
  if (buttonsHidden === !visible) return;
  buttonsHidden = !visible;
  window.openextract?.showWindowButtons?.(visible);
}

export function useWindowButtonsHidden() {
  useEffect(() => {
    if (showButtonsLater) clearTimeout(showButtonsLater);
    showButtonsLater = null;
    viewersOpen++;
    windowButtons(false);
    return () => {
      viewersOpen--;
      // Stepping from a photo to a video puts one viewer in place of another: no flash in between
      showButtonsLater = setTimeout(() => {
        showButtonsLater = null;
        if (viewersOpen === 0) windowButtons(true);
      }, 0);
    };
  }, []);
}

export const onMac = () => typeof window !== 'undefined' && window.openextract?.platform === 'darwin';

/**
 * Escape closes the viewer, and only the viewer: it's heard first (capture) and
 * goes no further, so a message view it was opened from stays open, as Back from
 * a photo does on a phone. Focus goes to Close while it's open and back afterwards.
 * Stepping through a chat's files, the left and right arrow keys go back and on. With
 * the payment step over it (Save), the keys are that one's.
 */
function useViewerKeys(onClose: () => void, dialogRef: RefObject<HTMLDivElement>, closeRef: RefObject<HTMLButtonElement>, steps?: ViewerSteps) {
  useOnTop(dialogRef, closeRef);
  useWindowButtonsHidden();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowLeft' ? steps?.onPrev : e.key === 'ArrowRight' ? steps?.onNext : undefined;
      if ((e.key !== 'Escape' && !step) || isCovered(dialogRef.current)) return;
      // Arrow keys belong to a playing video's own controls while they have focus
      if (step && (e.target as HTMLElement | null)?.tagName === 'VIDEO') return;
      e.preventDefault();
      e.stopPropagation();
      (step ?? onClose)();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, steps]);
}

const stepButton = 'w-11 h-11 rounded-full bg-white text-text-primary flex items-center justify-center disabled:opacity-40';

/**
 * The viewer's frame: Close in the top corner (the left on a Mac, where the
 * window's own buttons are, hidden while it's open; the right elsewhere), what's
 * shown, then Save, and "Open in another app" for what can't be shown here. A plain
 * function rather than a component, so the dialog is the viewer's own element.
 */
function viewerFrame({ dialogRef, closeRef, label, onClose, opener, saver, notShown, steps, children }: {
  dialogRef: RefObject<HTMLDivElement>;
  closeRef: RefObject<HTMLButtonElement>;
  label: string;
  onClose: () => void;
  opener: Opener;
  saver: Saver;
  /** It can't be shown here: another app may. */
  notShown: boolean;
  steps?: ViewerSteps;
  children: ReactNode;
}) {
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      // Above every other overlay (a message view it was opened from sits at 9999). no-drag: over
      // the Mac's title bar, a click is the viewer's (its Close is there), not a drag of the window.
      className="no-drag fixed inset-0 z-[10000] bg-black/80 flex flex-col items-center justify-center px-6 pb-6 pt-16 gap-3"
      onClick={onClose}
    >
      <button
        ref={closeRef}
        type="button"
        onClick={e => { e.stopPropagation(); onClose(); }}
        className={`${stepButton} absolute top-3 ${onMac() ? 'left-3' : 'right-3'}`}
        title="Close (Esc)"
        aria-label="Close"
      >
        <X size={22} />
      </button>
      <div className="flex-1 min-h-0 w-full flex items-center justify-center gap-4" onClick={e => e.stopPropagation()}>
        {steps && (
          <button type="button" onClick={steps.onPrev} disabled={!steps.onPrev} className={`${stepButton} flex-shrink-0`}
            title="Newer" aria-label="Newer">
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="flex-1 min-w-0 h-full flex items-center justify-center">{children}</div>
        {steps && (
          <button type="button" onClick={steps.onNext} disabled={!steps.onNext} className={`${stepButton} flex-shrink-0`}
            title="Older" aria-label="Older">
            <ChevronRight size={22} />
          </button>
        )}
      </div>
      {steps && (steps.position || steps.caption) && (
        <div className="text-white/85 text-sm text-center flex-shrink-0" onClick={e => e.stopPropagation()}>
          {[steps.caption, steps.position].filter(Boolean).join(' · ')}
        </div>
      )}
      <div className="flex items-center gap-3 flex-shrink-0" onClick={e => e.stopPropagation()}>
        {steps?.onShowInChat && (
          <button type="button" onClick={steps.onShowInChat} className="hearth-ghost-btn !bg-white !text-text-primary">
            <MessageSquare size={16} />
            Show in chat
          </button>
        )}
        {(notShown || !saver.save) && (
          <button type="button" onClick={opener.open} className="hearth-ghost-btn !bg-white !text-text-primary">
            <ExternalLink size={16} />
            Open in another app
          </button>
        )}
        {saver.save && (
          // Not disabled while it saves: it would lose the focus, and not have it back after the payment step
          <button type="button" onClick={() => { if (!saver.busy) saver.save!(); }} aria-disabled={saver.busy} className="hearth-ghost-btn !bg-white !text-text-primary aria-disabled:opacity-60">
            <ExportIcon size={16} />
            Save
          </button>
        )}
      </div>
      {(opener.status || saver.status) && (
        <div role="status" className="text-white/90 text-sm text-center" onClick={e => e.stopPropagation()}>{opener.status || saver.status}</div>
      )}
    </div>
  );
}

const viewerNote = (text: string) => <div className="text-white/90 text-sm text-center max-w-md">{text}</div>;

/** A photo full size, over the window. Too big to show here: it opens in another app. */
export function Viewer({ source = 'whatsapp', udid, attachment, label, onClose, steps }: {
  source?: MediaSource;
  udid: string;
  attachment: AttachmentProps['attachment'];
  label: string;
  onClose: () => void;
  steps?: ViewerSteps;
}) {
  // The thumbnail already on screen stands in while the full photo loads
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [placeholder] = useState(() => {
    const t = thumbs.get(pictureKey(source, udid, attachment.attachment_id, true));
    return t && 'url' in t ? t.url : null;
  });
  const opener = useOpener(udid, attachment.attachment_id, source);
  const saver = useSaver(udid, attachment.attachment_id, source);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useViewerKeys(onClose, dialogRef, closeRef, steps);

  useEffect(() => {
    let live = true;
    loadPicture(source, udid, attachment.attachment_id, false).then(l => {
      if (!live) return;
      setLoaded(l);
      // Too big to show here: hand it to the computer's photo viewer instead
      if ('tooLarge' in l) opener.open();
    });
    return () => { live = false; };
  }, [source, udid, attachment.attachment_id]);

  const shown = loaded && 'url' in loaded ? loaded.url : !loaded ? placeholder : null;
  return viewerFrame({
    dialogRef, closeRef, label, onClose, opener, saver, steps, notShown: !!loaded && !('url' in loaded),
    children: (
      <>
        {shown && <img src={shown} alt={label} className="max-w-full max-h-full object-contain rounded-lg" />}
        {!loaded && !shown && <div className="text-white/80 text-sm">Loading…</div>}
        {loaded && 'tooLarge' in loaded && viewerNote('This photo is too big to show here, so it opens in another app.')}
        {loaded && 'missing' in loaded && viewerNote(missingText('image'))}
        {loaded && 'noThumbnail' in loaded && viewerNote("This file can't be shown here. Open it in another app.")}
        {loaded && 'error' in loaded && viewerNote(`Couldn't show this photo: ${loaded.error}`)}
      </>
    ),
  });
}

type Playing = { src: string } | { missing: true } | { error: string } | { cantPlay: true };

/**
 * A video playing in the app, over the window, from a copy the engine makes.
 * When this computer can't play it (a kind of video it has no decoder for), it
 * says so and the video opens in another app from the button below.
 */
export function VideoViewer({ source = 'whatsapp', udid, attachment, label, loop = false, onClose, steps }: {
  source?: MediaSource;
  udid: string;
  attachment: AttachmentProps['attachment'];
  label: string;
  /** A GIF plays round and round. */
  loop?: boolean;
  onClose: () => void;
  steps?: ViewerSteps;
}) {
  const [playing, setPlaying] = useState<Playing | null>(null);
  const opener = useOpener(udid, attachment.attachment_id, source);
  const saver = useSaver(udid, attachment.attachment_id, source);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useViewerKeys(onClose, dialogRef, closeRef, steps);

  useEffect(() => {
    let live = true;
    ask(source, udid, attachment.attachment_id, { as_file: true }).then(r => {
      if (!live) return;
      if (r?.empty_reason === 'not_in_backup') setPlaying({ missing: true });
      else if (r?.error) setPlaying({ error: r.error });
      else if (!r?.path) setPlaying({ error: "Couldn't copy it out of the backup" });
      else setPlaying({ src: localMediaUrl(r.path) });
    }, (e: unknown) => { if (live) setPlaying({ error: message(e) }); });
    return () => { live = false; };
  }, [source, udid, attachment.attachment_id]);

  const what = label.toLowerCase();
  return viewerFrame({
    dialogRef, closeRef, label, onClose, opener, saver, steps, notShown: !!playing && !('src' in playing),
    children: (
      <>
        {!playing && <div className="text-white/80 text-sm">Getting the {what} ready…</div>}
        {playing && 'src' in playing && (
          <video
            src={playing.src}
            controls
            autoPlay
            playsInline
            loop={loop}
            aria-label={label}
            className="max-w-full max-h-full rounded-lg bg-black"
            onError={() => setPlaying({ cantPlay: true })}
          />
        )}
        {playing && 'cantPlay' in playing && viewerNote(`This ${what} can't play here. Open it in another app to watch it.`)}
        {playing && 'missing' in playing && viewerNote(missingText('video'))}
        {playing && 'error' in playing && viewerNote(`Couldn't play this ${what}: ${playing.error}`)}
      </>
    ),
  });
}

// ── Photos and stickers ────────────────────────────────────────────────────

function Picture({ source, udid, attachment, kind, onColour, tile, grid = false, name, onOpen }: {
  source: MediaSource; udid: string; attachment: AttachmentProps['attachment']; kind: 'image' | 'sticker'; onColour: boolean; tile: boolean;
  grid?: boolean;
  name?: string;
  /** Opens the photo in a viewer of the caller's own (the Media view's, which steps through them). */
  onOpen?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const inView = useInView(ref);
  const small = startsSmall(source, attachment, kind);
  const fromPhoto = thumbnailFromPhoto(source, kind);
  const [loaded, setLoaded] = useState<Loaded | null>(() => keptPicture(source, udid, attachment.attachment_id, small));
  const [viewing, setViewing] = useState(false);
  const opener = useOpener(udid, attachment.attachment_id, source);
  const sticker = kind === 'sticker';
  // The picture's space is set once, before it loads (its own shape when known, else a fixed
  // box it's cropped into), so the chat doesn't move as pictures arrive above what's on screen
  const [box] = useState<{ width: number | string; height?: number; aspectRatio?: string }>(() => grid ? GRID_BOX
    : tile ? TILE_BOX
    : sticker ? { width: 128, height: 128 }
    : fitBox(attachment.width, attachment.height, 240, 256)
      ?? fitShape(shapes.get(fileKey(source, udid, attachment.attachment_id)))
      ?? UNKNOWN_SHAPE);
  const label = documentName(attachment) || kindLabel(kind);
  const settled = loaded != null;

  // Asked for in its turn while the tile is on or near the screen; scrolled away (or gone)
  // before then, it leaves the line, and comes back into it if the tile does
  useEffect(() => {
    if (!inView || settled) return;
    let live = true;
    let turn = pictureTurn(source, udid, attachment.attachment_id, small, small && fromPhoto);
    (async () => {
      let l = await turn.result;
      // No thumbnail after all: the picture itself, in a turn of its own
      if (live && l && small && wantsWhole(source, l)) {
        turn = pictureTurn(source, udid, attachment.attachment_id, false);
        l = await turn.result;
      }
      if (live && l) setLoaded(l);
    })();
    return () => {
      live = false;
      turn.withdraw();
    };
  }, [inView, settled, source, udid, attachment.attachment_id, small, fromPhoto]);

  if (loaded && 'missing' in loaded) return <Missing kind={kind} attachment={attachment} onColour={onColour} tile={tile} grid={grid} />;

  const failed = !!loaded && !('url' in loaded);
  const tooLarge = !!loaded && 'tooLarge' in loaded;
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => (tooLarge ? opener.open() : onOpen ? onOpen() : setViewing(true))}
        title={name ?? (sticker ? label : `Show the ${label === 'Photo' ? 'photo' : label} full size`)}
        aria-label={name ?? (sticker ? label : `${label}, show full size`)}
        className={`block ${tile ? '' : 'mt-1'} rounded-lg overflow-hidden ${loaded && 'url' in loaded ? '' : onColour ? 'bg-white/15' : 'bg-black/5'}`}
        style={box}
      >
        {loaded && 'url' in loaded ? (
          <img
            src={loaded.url}
            alt={label}
            className={`w-full h-full ${sticker ? 'object-contain' : 'object-cover'}`}
            onError={() => setLoaded({ error: "The picture couldn't be shown" })}
          />
        ) : failed ? (
          <span className={`w-full h-full flex flex-col items-center justify-center gap-1 text-xs px-2 ${muted(onColour)}`}>
            <ImageOff size={tile ? 16 : 20} />
            {tile ? '' : tooLarge ? 'Too big to show here: open it' : "Couldn't show it"}
          </span>
        ) : null}
      </button>
      <Status text={opener.status} onColour={onColour} tile={tile} />
      {viewing && (
        <Overlay>
          <Viewer source={source} udid={udid} attachment={attachment} label={label} onClose={() => setViewing(false)} />
        </Overlay>
      )}
    </>
  );
}

function fitShape(shape: { width: number; height: number } | undefined) {
  return shape ? fitBox(shape.width, shape.height, 240, 256) : null;
}

// ── Videos and GIFs ────────────────────────────────────────────────────────

function VideoTile({ source, udid, attachment, kind, onColour, tile, grid = false, name, onOpen }: {
  source: MediaSource; udid: string; attachment: AttachmentProps['attachment']; kind: 'video' | 'gif'; onColour: boolean; tile: boolean;
  grid?: boolean;
  name?: string;
  /** Plays it in a viewer of the caller's own (the Media view's). */
  onOpen?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const inView = useInView(ref);
  const stored = source === 'whatsapp' && !!attachment.thumbnail_path;
  const [poster, setPoster] = useState<string | null>(() => keptPoster(source, udid, attachment.attachment_id, stored));
  const [viewing, setViewing] = useState(false);
  const label = kindLabel(kind);
  const length = attachment.duration ? durationText(attachment.duration) : '';
  const size = attachment.total_bytes;
  // Never for a video of unknown size: it could be any length, and the whole of it is copied
  const fromCopy = !stored && typeof size === 'number' && size > 0 && size <= POSTER_MAX_BYTES && canMakePosters();
  const hasPoster = poster != null;

  // WhatsApp's own stored thumbnail, in its turn with the other pictures
  useEffect(() => {
    if (!inView || !stored || hasPoster) return;
    let live = true;
    const turn = pictureTurn(source, udid, attachment.attachment_id, true);
    turn.result.then(l => { if (live && l && 'url' in l) setPoster(l.url); });
    return () => {
      live = false;
      turn.withdraw();
    };
  }, [inView, stored, hasPoster, source, udid, attachment.attachment_id]);

  // Otherwise a frame of the video itself, from a copy (macOS and Windows), wanted only while
  // the tile is on or near the screen: scrolled past before its turn, the video isn't copied
  useEffect(() => {
    if (!inView || !fromCopy || hasPoster) return;
    const key = fileKey(source, udid, attachment.attachment_id);
    posterWanted.set(key, (posterWanted.get(key) ?? 0) + 1);
    let live = true;
    makePoster(source, udid, attachment.attachment_id).then(url => { if (live && url) setPoster(url); });
    return () => {
      live = false;
      const left = (posterWanted.get(key) ?? 1) - 1;
      if (left > 0) posterWanted.set(key, left);
      else posterWanted.delete(key);
    };
  }, [inView, fromCopy, hasPoster, source, udid, attachment.attachment_id]);

  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => (onOpen ? onOpen() : setViewing(true))}
        title={name ?? `Play the ${label.toLowerCase()}`}
        aria-label={`${name ?? `Play ${label.toLowerCase()}`}${length ? `, ${length}` : ''}`}
        className={`relative block ${tile ? '' : 'mt-1'} rounded-lg overflow-hidden ${poster ? 'bg-black' : onColour ? 'bg-white/15' : 'bg-black/5'}`}
        style={grid ? GRID_BOX : tile ? TILE_BOX : { width: 200, height: 150 }}
      >
        {poster && <img src={poster} alt="" className="w-full h-full object-cover block" />}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className={`${tile && !grid ? 'w-8 h-8' : 'w-11 h-11'} rounded-full bg-black/55 flex items-center justify-center`}>
            <Play size={tile ? 14 : 20} className="text-white ml-0.5" />
          </span>
        </span>
        {(!tile || length) && (
          <span className={`absolute left-1.5 bottom-1 text-xs font-medium drop-shadow ${poster ? 'text-white' : tile ? 'text-text-secondary' : onColour ? 'text-white' : 'text-text-secondary'}`}>
            {tile ? length : <>{label}{length && ` · ${length}`}</>}
          </span>
        )}
      </button>
      {viewing && (
        <Overlay>
          <VideoViewer source={source} udid={udid} attachment={attachment} label={label} loop={kind === 'gif'} onClose={() => setViewing(false)} />
        </Overlay>
      )}
    </>
  );
}

// ── Voice messages and audio ───────────────────────────────────────────────

/** A .caf or .amr file by its first bytes, whatever its name says. */
function isCafOrAmr(b: Uint8Array): boolean {
  return isAmrFile(b) || (b.length >= 4 && b[0] === 0x63 && b[1] === 0x61 && b[2] === 0x66 && b[3] === 0x66); // "caff"
}

/** AMR-NB to samples at 8 kHz, with the decoder the Voicemail screen plays through. */
// Loaded only when an AMR sound plays: the library reaches for the window as it loads
async function decodeAmr(amrFile: Uint8Array): Promise<Float32Array> {
  const { default: BenzAMRRecorder } = await import('benz-amr-recorder');
  return new BenzAMRRecorder().decodeAMRAsync(amrFile);
}

export function Sound({ source = 'whatsapp', udid, attachment, kind, isMine, tile = false, sent }: {
  source?: MediaSource; udid: string; attachment: AttachmentProps['attachment']; kind: 'voice' | 'audio'; isMine: boolean; tile?: boolean; sent?: Sent;
}) {
  const [sound, setSound] = useState<{ src: string; type: string } | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'cant-play'>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const opener = useOpener(udid, attachment.attachment_id, source);
  const alive = useAlive();
  const onColour = isMine && !tile;
  const label = kind === 'voice' ? 'voice message' : 'audio';
  const length = attachment.duration ? durationText(attachment.duration) : '';

  // A blob URL holds the sound in memory until it's let go
  useEffect(() => () => { if (sound) URL.revokeObjectURL(sound.src); }, [sound]);

  const hold = (bytes: Uint8Array, type: string) => setSound({ src: URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type })), type });

  async function play() {
    setState('loading');
    setProblem(null);
    try {
      const r = await ask(source, udid, attachment.attachment_id);
      // Gone from the screen while it loaded (another chat picked): nothing would ever let a blob go
      if (!alive.current) return;
      const l = readResult(r);
      if ('tooLarge' in l) { setState('idle'); opener.open(); return; }
      if ('missing' in l) { setState('idle'); setProblem(missingText(kind)); return; }
      if ('error' in l || 'noThumbnail' in l) { setState('idle'); setProblem('error' in l ? l.error : "The file couldn't be read"); return; }
      const bin = atob(r.data!);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      // iMessage voice messages (.caf) and AMR files: Chromium plays neither, so
      // decode them here rather than hand them to another app (GarageBand, on a Mac)
      if (appleSoundKind({ ...attachment, mime_type: r.mime_type || attachment.mime_type }) || isCafOrAmr(bytes)) {
        let wav: Uint8Array;
        try {
          wav = await decodeAppleAudio(bytes, decodeAmr);
        } catch (e) {
          console.warn('Could not decode sound:', e);
          if (alive.current) setState('cant-play');
          return;
        }
        if (!alive.current) return;
        hold(wav, 'audio/wav');
      } else {
        hold(bytes, r.mime_type || 'audio/ogg');
      }
      setState('idle');
    } catch (e) {
      if (!alive.current) return;
      setState('idle');
      setProblem(message(e));
    }
  }

  if (sound && state !== 'cant-play') {
    return (
      <audio
        controls
        autoPlay
        src={sound.src}
        // The player's own Download calls the file this
        title={soundName(attachment, kind, sound.type, sent)}
        aria-label={kind === 'voice' ? 'Voice message' : 'Audio'}
        className={`${tile ? '' : 'mt-1'} w-64 max-w-full`}
        onError={() => setState('cant-play')}
      />
    );
  }

  const Glyph = kind === 'voice' ? Mic : Music;
  const words = state === 'loading' ? 'Loading…' : state === 'cant-play' ? `Open the ${label} in another app` : `Play ${label}`;
  const said = state === 'cant-play' ? "This kind of sound can't play here." : problem ?? opener.status;
  if (tile) {
    return (
      <>
        <button
          type="button"
          onClick={state === 'cant-play' ? opener.open : play}
          disabled={state === 'loading'}
          title={words}
          aria-label={`${words}${length ? `, ${length}` : ''}`}
          className="flex flex-col items-center justify-center gap-1 rounded-lg bg-accent-wash hover:brightness-95 text-accent text-[11px] leading-tight"
          style={{ width: TILE, height: TILE }}
        >
          {state === 'loading' ? <Glyph size={20} /> : <Play size={20} />}
          <span className="text-text-secondary">{state === 'loading' ? 'Loading…' : length || (kind === 'voice' ? 'Voice' : 'Audio')}</span>
        </button>
        <Status text={said} onColour={false} tile />
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={state === 'cant-play' ? opener.open : play}
        disabled={state === 'loading'}
        className={`mt-1 flex items-center gap-2 text-sm rounded-full pl-1.5 pr-3 py-1 ${onColour ? 'bg-white/20 hover:bg-white/25' : 'bg-black/5 hover:bg-black/10'}`}
      >
        <span className={`w-7 h-7 rounded-full flex items-center justify-center ${onColour ? 'bg-white/25' : 'bg-accent-wash'}`}>
          {state === 'loading' ? <Glyph size={14} /> : <Play size={14} className={onColour ? 'text-white' : 'text-accent'} />}
        </span>
        <span>
          {words}
          {length && state === 'idle' && <span className={muted(onColour)}> · {length}</span>}
        </span>
      </button>
      <Status text={said} onColour={onColour} />
    </>
  );
}

// ── Documents ──────────────────────────────────────────────────────────────

/**
 * A document: its name (without the invisible characters that can make
 * "Invoice.exe" read as a PDF) with its extension always in view, what kind of
 * file that extension says it is, and its size. Clicking opens it in another
 * app, or shows it in its folder when it's a kind of file that would run.
 */
export function Document({ source = 'whatsapp', udid, attachment, isMine, tile = false }: {
  source?: MediaSource; udid: string; attachment: AttachmentProps['attachment']; isMine: boolean; tile?: boolean;
}) {
  const opener = useOpener(udid, attachment.attachment_id, source);
  const onColour = isMine && !tile;
  const name = documentName(attachment);
  const { stem, ext } = splitExtension(name || 'Document');
  const details = [name ? fileTypeLabel(name) : '', formatBytes(attachment.total_bytes)].filter(Boolean).join(' · ');
  const aria = `${name || 'Document'}${details ? `, ${details}` : ''}`;
  if (tile) {
    return (
      <>
        <button
          type="button"
          onClick={opener.open}
          title={aria}
          aria-label={aria}
          className="flex flex-col items-center justify-center gap-1 rounded-lg bg-black/5 hover:bg-black/10 px-1"
          style={{ width: TILE, height: TILE }}
        >
          <FileText size={22} className="text-accent flex-shrink-0" />
          <span className="text-[11px] leading-tight font-medium text-text-secondary max-w-full truncate">
            {ext ? ext.slice(1).toUpperCase() : 'File'}
          </span>
        </button>
        <Status text={opener.status} onColour={false} tile />
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={opener.open}
        title={name || 'Document'}
        aria-label={aria}
        className={`mt-1 w-full max-w-xs flex items-center gap-2.5 text-left rounded-xl px-2.5 py-2 ${onColour ? 'bg-white/20 hover:bg-white/25' : 'bg-black/5 hover:bg-black/10'}`}
      >
        <FileText size={22} className={`flex-shrink-0 ${onColour ? 'text-white' : 'text-accent'}`} />
        <span className="min-w-0 flex-1">
          {/* A long name is cut short before its extension, so the extension stays in view */}
          <span className="flex min-w-0 text-sm font-medium">
            <span className="truncate">{stem}</span>
            {ext && <span className="flex-shrink-0">{ext}</span>}
          </span>
          {details && <span className={`block text-xs ${muted(onColour)}`}>{details}</span>}
        </span>
      </button>
      <Status text={opener.status} onColour={onColour} />
    </>
  );
}

// ── One attachment ─────────────────────────────────────────────────────────

/**
 * One attachment, from Messages or WhatsApp, as a chat bubble shows it
 * ('bubble') or as a small square on a Timeline or People card ('tile').
 */
export default function MediaAttachment({ udid, attachment, isMine, messageType, sent, source, size = 'bubble', name, onOpen }: AttachmentProps & {
  source: MediaSource;
  size?: MediaSize;
  /** What a photo's or video's button is called, in place of its file's name and what it does (the Media view's: who sent it, and when). */
  name?: string;
  /** A photo or video opens in the caller's viewer instead of its own (the Media view's, which steps). */
  onOpen?: () => void;
}) {
  const kind = attachmentKind(attachment, messageType, source);
  const grid = size === 'grid';
  const tile = size !== 'bubble';
  const onColour = isMine && !tile;
  let body: ReactElement;
  // Not in the backup (never downloaded, or left out): say so, and don't ask the engine for it
  if (attachment.available === false) body = <Missing kind={kind} attachment={attachment} onColour={onColour} tile={tile} grid={grid} />;
  else {
    switch (kind) {
      case 'image':
      case 'sticker':
        body = <Picture source={source} udid={udid} attachment={attachment} kind={kind} onColour={onColour} tile={tile} grid={grid} name={name} onOpen={onOpen} />;
        break;
      case 'video':
      case 'gif':
        body = <VideoTile source={source} udid={udid} attachment={attachment} kind={kind} onColour={onColour} tile={tile} grid={grid} name={name} onOpen={onOpen} />;
        break;
      case 'voice':
      case 'audio':
        body = <Sound source={source} udid={udid} attachment={attachment} kind={kind} isMine={isMine} tile={tile} sent={sent} />;
        break;
      default:
        body = <Document source={source} udid={udid} attachment={attachment} isMine={isMine} tile={tile} />;
    }
  }
  if (!tile) return body;
  // On a card: the file's own clicks (and Enter or Space on it) are its own, not the card's.
  // Other keys go on, so Escape still reaches an open viewer.
  return (
    <span
      className={grid ? 'flex flex-col w-full' : 'inline-flex flex-col align-top'}
      onClick={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
    >
      {body}
    </span>
  );
}

/** A Messages (sms.db) attachment in a chat bubble. */
export function MessagesAttachment(props: AttachmentProps) {
  return <MediaAttachment {...props} source="messages" />;
}

/** A WhatsApp attachment in a chat bubble. */
export function WhatsAppAttachment(props: AttachmentProps) {
  return <MediaAttachment {...props} source="whatsapp" />;
}

/** The small map WhatsApp saved with a shared location. Nothing is fetched from the internet. */
export function WhatsAppMapPreview({ udid, location }: MapPreviewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const [url, setUrl] = useState<string | null>(() => {
    const kept = location.attachment_id == null ? undefined : thumbs.get(pictureKey('whatsapp', udid, location.attachment_id, true));
    return kept && 'url' in kept ? kept.url : null;
  });
  const [gone, setGone] = useState(false);
  const settled = url != null || gone;

  // In its turn with the other pictures, while it's on or near the screen
  useEffect(() => {
    if (!inView || settled || location.attachment_id == null) return;
    let live = true;
    const turn = pictureTurn('whatsapp', udid, location.attachment_id, true);
    turn.result.then(l => {
      if (!live || !l) return;
      if ('url' in l) setUrl(l.url);
      else setGone(true);
    });
    return () => {
      live = false;
      turn.withdraw();
    };
  }, [inView, settled, udid, location.attachment_id]);

  if (gone) return null;
  return (
    <div ref={ref} className="rounded-lg overflow-hidden bg-black/5" style={{ width: 240, height: 140 }}>
      {url && <img src={url} alt="Map of the shared location" className="block w-full h-full object-cover" />}
    </div>
  );
}
