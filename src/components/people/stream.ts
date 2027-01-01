import type { TimelineEntryType } from '../../types/timeline';
import { kindsIn, PERSON_WORDS, plural, whatsIn } from '../../lib/saveData';
import { matches } from '../../lib/search';
import type { Person } from './gather';

// One person's page on People: everything that passed between you, which the
// Timeline's person filter works out (useTimeline). These say how its chips
// read and what each one shows.

/** What can pass between you and someone, in the order the chips go. */
export type StreamKind = 'message' | 'whatsapp' | 'call' | 'voicemail' | 'photo' | 'note';
export const STREAM_KINDS: StreamKind[] = ['message', 'whatsapp', 'call', 'voicemail', 'photo', 'note'];

/** "114 messages", "1 shared note". */
export function countOf(kind: StreamKind, n: number): string {
  return plural(n, ...PERSON_WORDS[kind]);
}

/**
 * The kinds of event a chip shows. Photos are the ones sent in your chats, so
 * they come inside their messages: Everything doesn't list them separately, and
 * Photos shows the messages that carry one.
 */
export function streamTypes(kind: StreamKind | 'all'): Set<TimelineEntryType> {
  return new Set<TimelineEntryType>(kind === 'all' ? ['message', 'whatsapp', 'call', 'voicemail', 'note'] : [kind]);
}

export interface KindChip {
  kind: StreamKind | 'all';
  label: string;
}

/**
 * The chips over someone's stream: Everything, then each kind there's any of
 * after the dates and search, and the one picked even when there's none.
 */
export function kindChips(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all'): KindChip[] {
  const everything = counts.message + counts.whatsapp + counts.call + counts.voicemail + counts.note;
  return [
    { kind: 'all', label: `Everything · ${everything.toLocaleString()}` },
    ...STREAM_KINDS.filter(k => counts[k] > 0 || k === picked).map(k => ({ kind: k, label: countOf(k, counts[k]) })),
  ];
}

/**
 * The same choices in the Save window, or none when there's only one kind of thing with someone:
 * "Everything · 285" beside "285 messages" was the same save twice, and the title says it already.
 * Photos aren't a kind of their own here, as they come inside their messages; the chips over the
 * stream still show only those.
 */
export function saveChoices(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all'): KindChip[] {
  return kindsIn(inStream(counts)).length > 1 ? kindChips(counts, picked) : [];
}

// Everything doesn't count photos: they come inside their messages
const inStream = (counts: Record<TimelineEntryType, number>) => ({ ...counts, photo: 0, browser: 0 });

/** What's on someone's page with that chip picked: "12 messages", "3,876 messages, 14 calls and 1 shared note". */
export function whatsShown(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all'): string {
  return picked === 'all' ? whatsIn(inStream(counts), PERSON_WORDS) : countOf(picked, counts[picked]);
}

/**
 * The Save button on someone's page says what it saves: "Save 114 messages" whenever that's all
 * there is, picked or not. People looking for someone's texts didn't trust "Save everything" to be
 * that. A mix has no short name: everything, or `narrowed`, what the chips, dates and search leave.
 */
export function savePersonLabel(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all', narrowed: boolean): string {
  if (picked !== 'all' || kindsIn(inStream(counts)).length === 1) return `Save ${whatsShown(counts, picked)}`;
  return narrowed ? 'Save these' : 'Save everything';
}

/** The Save window's title for the same, with who it's with. */
export function savePersonTitle(name: string, counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all', narrowed: boolean): string {
  const label = savePersonLabel(counts, picked, narrowed);
  return `${label === 'Save these' ? `Save ${whatsShown(counts, picked)}` : label} with ${name}`;
}

const ONLY: Record<StreamKind, string> = {
  message: 'Only your messages, in one file. The photos, videos and other files sent in them are copied into a folder beside it.',
  whatsapp: 'Only your WhatsApp messages, in one file. The photos, videos and other files sent in them are copied into a folder beside it.',
  call: 'Only your calls, in one file: when each was, and how long.',
  voicemail: 'Only the voicemails, in one file. Their recordings are copied into a folder beside it.',
  photo: 'The messages these photos came in, in one file. The photos themselves are copied into a folder beside it.',
  note: 'Only the notes you share, in one file.',
};

/** What the save holds, said in the Save window: people asked whether calls, photos and notes were in it. */
export function savePersonHolds(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all'): string {
  if (picked !== 'all') return ONLY[picked];
  const kinds = kindsIn(inStream(counts));
  if (kinds.length === 1) return ONLY[kinds[0] as StreamKind];
  return `${whatsShown(counts, 'all')}, in one file. Photos, videos, voice messages, documents and voicemail recordings are copied into a folder beside it.`;
}

/** Whether a kind can have photos and videos in it: they're sent in messages, never with a call, a voicemail or a note. */
export function carriesPictures(kind: StreamKind | 'all'): boolean {
  return kind !== 'call' && kind !== 'voicemail' && kind !== 'note';
}

/** Which of someone's chats photos and videos only saves from: Messages and WhatsApp, or the one picked. */
export function picturesIn(counts: Record<TimelineEntryType, number>, picked: StreamKind | 'all'): string[] {
  return [
    ...(counts.message > 0 && picked !== 'whatsapp' ? ['Messages'] : []),
    ...(counts.whatsapp > 0 && picked !== 'message' ? ['WhatsApp'] : []),
  ];
}

/**
 * What photos and videos only saves, said in the Save window: `apps` from picturesIn, `narrowed`
 * by the dates or the search. A person's page has none of what was sent in a group, so it says where that is.
 */
export function picturesHold(apps: string[], { group, narrowed }: { group: boolean; narrowed: boolean }): string {
  const sent = `sent ${group ? 'in this group' : 'between you'}${apps.length > 0 ? ` in ${apps.join(' and ')}` : ''}`;
  const which = narrowed ? `Only the photos and videos ${sent} that fit the dates and search` : `Every photo and video ${sent}`;
  return `${which}, in one folder, without the messages. Each file is named by who it's with, the date and who sent it.`
    + (group ? '' : ' Photos sent in group chats are on each group\'s own page.');
}

/** What an empty stream says: "No calls with Karin in these dates match "tent"". */
export function nothingBetween(name: string, { kind, dates, within }: { kind: StreamKind | 'all'; dates: boolean; within: string }): string {
  const words = within.trim();
  const what = kind === 'all' ? 'Nothing' : `No ${PERSON_WORDS[kind][1]}`;
  return `${what} with ${name}${dates ? ' in these dates' : ''}${words ? ` ${kind === 'all' ? 'matches' : 'match'} “${words}”` : ''}`;
}

/**
 * The person a search names, for pointing from the Timeline to their page:
 * the one most in touch whose name it matches. Groups are left out, and a
 * single letter names no one.
 */
export function personNamed(people: Person[], query: string): Person | undefined {
  if (query.trim().length < 2) return undefined;
  return people.find(p => !p.isGroup && matches(query, p.name));
}
