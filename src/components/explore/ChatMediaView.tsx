import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clearWithBackup } from '../../lib/backupCaches';
import { sidecarCall } from '../../lib/ipc';
import type { ChatDates } from '../../lib/chatDates';
import { formatDate, formatDateTime } from '../../lib/dates';
import {
  groupByMonth, inBackup, itemKind, MEDIA_KINDS, mediaKindName, notInBackupHowTo, notInBackupLine, picturesShown, positionText, sortByKind,
  steppable,
  type ChatMediaItem, type ChatMediaResult, type MediaKind,
} from '../../lib/chatMedia';
import { documentName, kindLabel, type MediaSource } from '../../lib/whatsapp';
import { useItemKeys } from '../../hooks/useItemKeys';
import { useNearScreen } from '../../hooks/useNearScreen';
import { clickPicks, type usePicks } from '../../hooks/usePicks';
import EmptyState from '../shared/EmptyState';
import MissingFilesNote from '../shared/MissingFilesNote';
import PickCircle from '../shared/PickCircle';
import { ReportProblemButton } from '../shared/Feedback';
import MediaAttachment, { VideoViewer, Viewer } from './MediaAttachment';
import type { BubbleAttachment } from './ChatBubble';
import type { Icon } from './sections';

/*
 * A chat's Media view: every photo, video, document and voice message sent in
 * one Messages conversation or WhatsApp chat, one kind at a time, by month,
 * newest first (src/lib/chatMedia.ts). Photos and videos are a grid of tiles
 * that load as they come near the screen; clicking one opens the viewer, which
 * steps through the rest and goes to the message it came with. Documents and
 * voice messages are lists, opened or played in place. The circle on each file
 * picks it, and Save then saves those alone.
 *
 * The files come from the engine's list_chat_media (one call per chat, not the
 * shared index, which stops short in very big backups), and the screen's date
 * filter applies to them as it does to the messages.
 */

interface MediaState {
  key: string;
  items: ChatMediaItem[];
  error: string | null;
  /** The engine's calm reason for none (not_in_backup), or why it can't read them (unsupported_format). */
  note: string | null;
}

// The last few chats' lists, so going back to one (or between Messages and Media) is instant
const lists = new Map<string, MediaState>();
clearWithBackup(() => lists.clear());
const LISTS_KEPT = 12;
const NONE: ChatMediaItem[] = [];

/** The files sent in a chat (in the dates shown), once `enabled`. */
export function useChatMedia(udid: string, source: MediaSource, chatId: number | null, dates: ChatDates, enabled: boolean) {
  const key = `${source}:${udid}:${chatId}:${dates.key}`;
  const [state, setState] = useState<MediaState | null>(() => lists.get(key) ?? null);

  useEffect(() => {
    if (!enabled || chatId == null) return;
    const kept = lists.get(key);
    if (kept) {
      setState(kept);
      return;
    }
    let live = true;
    sidecarCall<ChatMediaResult>('list_chat_media', {
      udid, source, chat_id: chatId, ...dates.filter,
    }).then(r => {
      const read: MediaState = {
        key,
        items: Array.isArray(r?.items) ? r.items : [],
        error: r?.error && !r.empty_reason ? r.error : null,
        note: r?.empty_reason === 'unsupported_format' ? r.error ?? null : null,
      };
      if (!read.error) {
        lists.set(key, read);
        while (lists.size > LISTS_KEPT) lists.delete(lists.keys().next().value as string);
      }
      if (live) setState(read);
    }, (e: unknown) => {
      if (live) setState({ key, items: [], error: String((e as Error)?.message ?? e), note: null });
    });
    return () => { live = false; };
  }, [key, enabled]);

  const current = state?.key === key ? state : null;
  return {
    loading: enabled && chatId != null && !current,
    items: current?.items ?? NONE,
    error: current?.error ?? null,
    note: current?.note ?? null,
  };
}

// Tiles drawn at first, and how many more each time the end of the grid comes near
const STEP = 240;

/** Asks for more once it comes near the screen; drawn again (a new key) for each step. */
function MoreWhenNear({ onNear }: { onNear: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearScreen(ref, 600);
  useEffect(() => { if (near) onNear(); }, [near]);
  return <div ref={ref} className="h-px" />;
}

// A Messages file whose record iOS removed has no id: those are told apart by their place
function itemKey(item: ChatMediaItem, at: number): string {
  return `${item.message_id}:${item.attachment.attachment_id ?? `#${at}`}`;
}

function who(item: ChatMediaItem): string {
  return item.is_from_me ? 'You' : item.sender || 'Unknown';
}

/** What a file is picked by: its attachment's id. */
export const mediaPickId = (item: ChatMediaItem) => String(item.attachment.attachment_id);

export default function ChatMediaView({ udid, source, icon, chatName, isGroup, datesLabel, media, kind, onKind, picks, onShowInChat }: {
  udid: string;
  source: MediaSource;
  icon: Icon;
  chatName: string;
  isGroup: boolean;
  /** "from Jan 1, 2026 to Mar 31, 2026" while the date filter is set, else "". */
  datesLabel: string;
  media: ReturnType<typeof useChatMedia>;
  kind: MediaKind;
  onKind: (kind: MediaKind) => void;
  /** The files picked to save; null while whole chats are being picked. */
  picks: ReturnType<typeof usePicks> | null;
  onShowInChat: (messageId: number) => void;
}) {
  const byKind = useMemo(() => sortByKind(media.items, source), [media.items, source]);
  const shown = byKind[kind];
  const pictures = picturesShown(byKind.photos, source);
  const [limit, setLimit] = useState(STEP);
  // The photo or video open in the viewer, as its place among the ones it steps through
  const [open, setOpen] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Another chat, kind or date: from the top again
  useEffect(() => {
    setLimit(STEP);
    setOpen(null);
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [media.items, kind]);

  const steps = useMemo(() => steppable(byKind.photos, source), [byKind, source]);
  const groups = useMemo(() => groupByMonth(shown.slice(0, limit)), [shown, limit]);
  const missingLine = notInBackupLine(shown);
  const keys = useItemKeys(scrollRef, kind === 'photos');

  // The same functions every time, so only the files that change are drawn again
  const openTile = (item: ChatMediaItem) => {
    const at = steps.findIndex(s => s.message_id === item.message_id && s.attachment.attachment_id === item.attachment.attachment_id);
    if (at >= 0) setOpen(at);
  };
  const latest = useRef({ openTile, onShowInChat });
  latest.current = { openTile, onShowInChat };
  const openOne = useCallback((item: ChatMediaItem) => latest.current.openTile(item), []);
  const showInChat = useCallback((item: ChatMediaItem) => latest.current.onShowInChat(item.message_id), []);

  if (media.loading) {
    return <div className="flex-1 flex items-center justify-center text-sm text-text-secondary" role="status">Finding the files in this chat…</div>;
  }
  if (media.error) {
    return (
      <EmptyState
        icon={icon}
        title="Couldn't list this chat's files"
        detail={<>{media.error}<div><ReportProblemButton error={media.error} area={source} className="mt-2" /></div></>}
      />
    );
  }
  if (media.items.length === 0 || MEDIA_KINDS.every(k => byKind[k].length === 0)) {
    return (
      <EmptyState
        icon={icon}
        title={datesLabel ? `No photos, videos or files ${datesLabel}` : 'No photos, videos or files in this chat'}
        detail={media.note ?? undefined}
      />
    );
  }

  const viewing = open != null ? steps[open] : null;
  const stepsFor = (at: number) => ({
    position: positionText(at, steps.length),
    caption: [isGroup || steps[at].is_from_me ? who(steps[at]) : '', formatDateTime(steps[at].date)].filter(Boolean).join(' · '),
    onPrev: at > 0 ? () => setOpen(at - 1) : undefined,
    onNext: at < steps.length - 1 ? () => setOpen(at + 1) : undefined,
    onShowInChat: () => {
      setOpen(null);
      onShowInChat(steps[at].message_id);
    },
  });

  const Item = kind === 'photos' ? Tile : Line;
  const items = (group: { items: ChatMediaItem[] }) => group.items.map((item, i) => (
    <Item
      key={itemKey(item, i)}
      item={item}
      udid={udid}
      source={source}
      picked={!!picks?.picked.has(mediaPickId(item))}
      selecting={!!picks?.selecting}
      onPick={inBackup(item) ? picks?.pick : undefined}
      onOpen={openOne}
      onShowInChat={showInChat}
    />
  ));

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-5 py-2.5 border-b border-rule flex flex-wrap items-center gap-2">
        <div role="group" aria-label={`What to show from ${chatName}`} className="flex flex-wrap items-center gap-2">
          {MEDIA_KINDS.map(k => (
            <button
              key={k}
              type="button"
              onClick={() => onKind(k)}
              aria-pressed={k === kind}
              className={`px-3 py-1.5 rounded-full text-sm border ${
                k === kind ? 'bg-accent-wash border-accent text-accent font-medium' : 'border-rule text-text-secondary hover:bg-surface'
              }`}
            >
              {mediaKindName(k, pictures)}
              <span className="ml-1.5 tabular-nums opacity-80">{byKind[k].length.toLocaleString()}</span>
            </button>
          ))}
        </div>
        {missingLine && <MissingFilesNote className="text-xs text-text-tertiary ml-1" openClassName="basis-full" line={missingLine} howTo={notInBackupHowTo(source)} one={shown.filter(i => !inBackup(i)).length === 1} />}
      </div>

      <div ref={scrollRef} {...keys} data-scroll-root="" className="flex-1 overflow-y-auto px-5 py-3">
        {shown.length === 0 ? (
          <div className="py-10 text-center text-sm text-text-secondary">
            No {mediaKindName(kind, pictures).toLowerCase()} in this chat{datesLabel ? ` ${datesLabel}` : ''}
          </div>
        ) : groups.map(group => (
          <section key={group.key} aria-label={group.label} className="mb-5">
            <h3 className="text-sm font-semibold text-text-primary mb-2">{group.label}</h3>
            {kind === 'photos' ? (
              <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(116px, 1fr))' }}>{items(group)}</div>
            ) : (
              <ul className="flex flex-col divide-y divide-rule">{items(group)}</ul>
            )}
          </section>
        ))}
        {shown.length > limit && <MoreWhenNear key={limit} onNear={() => setLimit(l => l + STEP)} />}
      </div>

      {viewing && open != null && createPortal(
        itemKind(viewing, source) === 'image' ? (
          <Viewer
            key={`${viewing.message_id}:${viewing.attachment.attachment_id}`}
            source={source}
            udid={udid}
            attachment={viewing.attachment as BubbleAttachment}
            label={kindLabel('image')}
            onClose={() => setOpen(null)}
            steps={stepsFor(open)}
          />
        ) : (
          <VideoViewer
            key={`${viewing.message_id}:${viewing.attachment.attachment_id}`}
            source={source}
            udid={udid}
            attachment={viewing.attachment as BubbleAttachment}
            label={kindLabel(itemKind(viewing, source))}
            loop={itemKind(viewing, source) === 'gif'}
            onClose={() => setOpen(null)}
            steps={stepsFor(open)}
          />
        ),
        document.body,
      )}
    </div>
  );
}

interface ItemProps {
  item: ChatMediaItem;
  udid: string;
  source: MediaSource;
  picked: boolean;
  selecting: boolean;
  /** Missing for a file that isn't in the backup: there's nothing to save. */
  onPick: ((id: string, shift: boolean) => void) | undefined;
  onOpen: (item: ChatMediaItem) => void;
  onShowInChat: (item: ChatMediaItem) => void;
}

/** A photo or video. Once one is picked, or with Shift, Cmd or Ctrl, a click on it picks it instead of showing it large. */
const Tile = memo(function Tile({ item, udid, source, picked, selecting, onPick, onOpen }: ItemProps) {
  const name = [kindLabel(itemKind(item, source)), who(item), formatDate(item.date)].filter(Boolean).join(' · ');
  const pick = (shift: boolean) => onPick?.(mediaPickId(item), shift);
  return (
    <div
      data-list-item=""
      className="relative scroll-m-2"
      onClickCapture={e => {
        if (!onPick || !clickPicks(selecting, e) || (e.target as Element).closest('[data-pick]')) return;
        e.stopPropagation();
        pick(e.shiftKey);
      }}
    >
      <MediaAttachment
        udid={udid}
        source={source}
        attachment={item.attachment as BubbleAttachment}
        isMine={item.is_from_me}
        messageType={item.message_type}
        size="grid"
        name={name}
        onOpen={() => onOpen(item)}
      />
      {picked && <div className="absolute inset-0 rounded-lg ring-4 ring-inset ring-accent bg-black/10 pointer-events-none" />}
      {onPick && <PickCircle name={name} on={picked} onPick={pick} picture className="absolute top-0 left-0" />}
    </div>
  );
});

/** A document or a voice message, with who sent it and when. */
const Line = memo(function Line({ item, udid, source, picked, onPick, onShowInChat }: ItemProps) {
  const from = `${who(item)} · ${formatDateTime(item.date)}`;
  return (
    <li data-list-item="" className="py-1.5 flex items-center gap-4">
      {onPick
        ? <PickCircle name={`${documentName(item.attachment) || kindLabel(itemKind(item, source))} · ${from}`} on={picked} onPick={shift => onPick(mediaPickId(item), shift)} className="-mx-2" />
        : <span className="w-10 -mx-2 flex-shrink-0" />}
      <div className="w-80 max-w-[60%] flex-shrink-0">
        <MediaAttachment
          udid={udid}
          source={source}
          attachment={item.attachment as BubbleAttachment}
          isMine={false}
          messageType={item.message_type}
          sent={item}
        />
      </div>
      <div className="flex-1 min-w-0 text-xs text-text-secondary">
        <div className="truncate">{from}</div>
        <button type="button" onClick={() => onShowInChat(item)} className="text-accent hover:underline mt-0.5">
          Show in chat
        </button>
      </div>
    </li>
  );
});
