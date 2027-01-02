/** What the progress card says of a save under way (saving.ts). */
import { bundleProgress } from './bundle';
import { mediaSaveProgress } from './chatMedia';
import { chatSaveStatus, percentDone } from './exportProgress';
import type { FeedbackArea } from './feedback';
import { filesSaveProgress } from './files';
import { photoSaveFailures, photoSaveProgress } from './photoCounts';
import { isChats, stopAfterPart, type Save } from './saving';

/** "Saving 12 of 460 voicemails…", counting the one it's on. */
function counting(one: string, many: string) {
  return (done: number, total: number) =>
    `Saving ${Math.min(done + 1, total).toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? one : many}…`;
}

/** How each of the engine's counts reads. */
const COUNTED: Record<string, (done: number, total: number) => string> = {
  photos: photoSaveProgress,
  voicemail: counting('voicemail', 'voicemails'),
  voice_memos: counting('recording', 'recordings'),
  notes: counting('note', 'notes'),
  files: filesSaveProgress,
  chat_media: mediaSaveProgress,
  chat_pictures: photoSaveProgress,
  person: counting('message, call or file', 'messages, calls and files'),
  bundle: bundleProgress,
};

/** What a save says before, or without, any count: it's still reading the backup. */
const UNCOUNTED: Partial<Record<FeedbackArea, string>> = {
  messages: 'Saving messages…', whatsapp: 'Saving WhatsApp chats…', photos: 'Saving photos and videos…',
  contacts: 'Saving contacts…', calls: 'Saving calls…', notes: 'Saving notes…', voicemail: 'Saving voicemails…',
  podcasts: 'Saving podcasts…', voice_memos: 'Saving voice memos…', calendar: 'Saving the calendar…',
  files: 'Saving files…', browser_history: 'Saving web history…', record_recovery: 'Saving recovered messages…',
};

/** Of a PDF with a count, the count's share of the bar; the rest is making the PDF. */
const COUNT_SHARE = 0.8;

export interface SaveStatus {
  text: string;
  /** 0 to 100, or null when there's no telling how much is left. */
  percent: number | null;
  /** "3 couldn't be copied" */
  failures?: string;
  /** Save everything: "Saving everything: Photos and videos, 3 of 9", over what that part says. */
  heading?: string;
  /** What's waiting for it: "The backup you chose opens when this is done." */
  waiting?: string;
  /** Asks it to stop after this part; not there on the last one. */
  onStop?: () => void;
  stopping?: boolean;
}

/** `behind`: whether another save comes first (isBehind in saving.ts). */
export function saveStatus(save: Save, behind = false): SaveStatus {
  const status = behind ? { text: 'This save starts when the one before it is done…', percent: null } : statusOf(save);
  return save.waiting ? { ...status, waiting: save.waiting } : status;
}

function statusOf(save: Save): SaveStatus {
  if (save.part) {
    const { label, n, of, before, share, stopping } = save.part;
    const part = saveStatus(save.part.save);
    return {
      ...part,
      heading: `Saving everything: ${label}, ${n} of ${of}`,
      percent: Math.floor(100 * (before + share * (part.percent ?? 0) / 100)),
      onStop: n < of ? () => stopAfterPart(save.id) : undefined,
      stopping,
    };
  }
  if (save.printing) {
    const { file, files } = save.printing;
    return {
      text: files > 1 ? `Making PDF ${file.toLocaleString()} of ${files.toLocaleString()}…` : 'Making the PDF…',
      percent: save.counts ? Math.round(100 * (COUNT_SHARE + (1 - COUNT_SHARE) * (file - 1) / files)) : null,
    };
  }
  const chat = save.area === 'whatsapp' ? 'chat' : 'conversation';
  if (save.counts?.kind === 'chat_lookup') {
    // Which chats have photos and videos, before saving them: how many there'll be isn't known yet
    const { done, total } = save.counts;
    const which = total > 1 ? `${chat} ${Math.min(done + 1, total).toLocaleString()} of ${total.toLocaleString()}` : `the ${chat}`;
    return { text: `Looking for photos and videos in ${which}…`, percent: null };
  }
  if (save.counts) {
    const { kind, done, total, failed } = save.counts;
    return {
      text: COUNTED[kind](done, total),
      percent: Math.round(percentDone(save.counts) * (save.pdf ? COUNT_SHARE : 1)),
      failures: photoSaveFailures(failed) || undefined,
    };
  }
  const chats = isChats(save.area) ? chatSaveStatus(save.chats, chat) : null;
  return chats ?? { text: UNCOUNTED[save.area] ?? 'Saving…', percent: null };
}
