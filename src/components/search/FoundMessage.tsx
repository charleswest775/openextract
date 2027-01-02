import { useMemo } from 'react';
import { attachmentSummary } from '../../lib/attachmentSummary';
import { formatDateTime, formatTime } from '../../lib/dates';
import { messagesAround } from '../../lib/messagesAround';
import { dayKey } from '../../lib/dayGroups';
import { isGroupNotice, messageSender, whatsAppSender, whatsAppText } from '../../lib/timelineExport';
import type { TimelineEntry } from '../../types/timeline';
import Highlight from '../shared/Highlight';
import { AttachmentTiles, FilesOfEntry } from '../timeline/TimelineEntryCard';

/** A message's words, or what it was. */
export function saidIn({ message: m, whatsapp: w }: TimelineEntry): string {
  return m ? m.text || attachmentSummary(m.attachments, m.messageType) || m.eventText || '' : w ? whatsAppText(w) : '';
}

/** Who said it; no one for something that happened to a group. */
function whoSaid({ message: m, whatsapp: w }: TimelineEntry): string | null {
  if (m ? isGroupNotice(m) : w?.messageType === 'system') return null;
  if ((m ?? w)!.isFromMe) return 'You';
  return (m ? messageSender(m) : whatsAppSender(w!)) ?? (m ?? w)!.conversationName;
}

/** A found message, between those said just before and after it. */
export default function FoundMessage({ found, entries, query, udid, onOpen }: {
  found: TimelineEntry;
  /** Every record read so far. */
  entries: TimelineEntry[];
  query: string;
  udid: string;
  /** Opens it in its chat. */
  onOpen: () => void;
}) {
  const { before, after } = useMemo(() => messagesAround(entries, found), [entries, found]);
  const day = dayKey(found.timestamp);
  const line = (e: TimelineEntry) => [whoSaid(e), dayKey(e.timestamp) === day ? formatTime(e.timestamp) : formatDateTime(e.timestamp)].filter(Boolean).join(' · ');
  const around = (e: TimelineEntry) => (
    <div key={e.id} className="px-5">
      <div className="text-xs text-text-tertiary">{line(e)}</div>
      <div className="text-sm text-text-secondary line-clamp-3 break-words">{saidIn(e)}</div>
    </div>
  );
  const files = (found.message ?? found.whatsapp)!.attachments ?? [];
  return (
    <div data-around className="flex flex-col gap-3">
      {before.map(around)}
      <div className="hearth-card px-5 py-4">
        <div className="text-xs text-text-tertiary">{line(found)}</div>
        <div className="text-[17px] leading-relaxed whitespace-pre-wrap break-words text-text-primary"><Highlight text={saidIn(found)} query={query} /></div>
        {files.length > 0 && (
          <FilesOfEntry entry={found}>
            <AttachmentTiles
              attachments={files}
              source={found.type === 'whatsapp' ? 'whatsapp' : 'messages'}
              udid={udid}
              isMine={(found.message ?? found.whatsapp)!.isFromMe}
              messageType={(found.message ?? found.whatsapp)!.messageType}
              sent={{ date: found.timestamp, is_from_me: (found.message ?? found.whatsapp)!.isFromMe, sender: whoSaid(found) ?? '' }}
              onMore={onOpen}
            />
          </FilesOfEntry>
        )}
      </div>
      {after.map(around)}
    </div>
  );
}
