/**
 * What a backup knows of but doesn't have (the engine's check_missing, python/missing_data.py), and
 * how to get each kind into one. Said on the backup's home page, where people land after a backup,
 * and beside the thing itself: Voicemail, Photos, and a chat's Media view.
 */
import { ICLOUD_PHOTOS_HOW_TO } from './photoCounts';
import { notInBackupHowTo } from './chatMedia';

/** How something gets into a backup: why it isn't there, what to do in order, and anything else to know. */
export interface HowTo {
  why: string;
  steps: string[];
  also?: string;
}

/** A call that left a voicemail there's no trace of in the backup. */
export interface MissedVoicemail {
  contact_name: string;
  phone_number: string;
  date: string;
}

export interface MissingData {
  voicemail?: { no_recording: number; calls: MissedVoicemail[] };
  messages?: { missing: number; total: number };
  whatsapp?: { missing: number; total: number };
  photos?: { missing: number };
}

export type MissingKind = keyof MissingData;

export interface MissingItem {
  kind: MissingKind;
  count: number;
  /** "12 voicemails", what the row is about. */
  title: string;
  /** Where they are, as far as the backup can tell. */
  line: string;
  howTo: HowTo;
}

// The iPhone's own Share button saves one voicemail at a time. On My iPhone, because files in iCloud
// Drive aren't kept in a backup; the Files section then shows them (python/files_app.py).
export const VOICEMAIL_HOW_TO: HowTo = {
  why: "An iPhone keeps some voicemails apart from what it puts in a backup, so they can play in the Phone app and still not be here. You can bring them in as files:",
  steps: [
    'On the iPhone, open the Phone app and find the voicemail.',
    'Tap Share, then Save to Files. Choose On My iPhone, not iCloud Drive, and tap Save. Do this for each one you want to keep.',
    "Back up the iPhone again, then open the new backup. They're in its Files section.",
  ],
  also: 'You can also send one to yourself from Share, by email or message.',
};

const n = (count: number) => count.toLocaleString();

/** How many voicemails: the ones listed without a recording, and the calls that left one there's no trace of. */
export function missingVoicemails(v: MissingData['voicemail']): number {
  return (v?.no_recording ?? 0) + (v?.calls?.length ?? 0);
}

/** On the Voicemail screen: which of the two it is, as one is in the list there and the other isn't. */
export function voicemailLine(v: MissingData['voicemail']): string | null {
  const calls = v?.calls?.length ?? 0;
  const silent = v?.no_recording ?? 0;
  const parts: string[] = [];
  if (calls > 0) parts.push(calls === 1 ? "1 call left a voicemail that isn't in this backup." : `${n(calls)} calls left voicemails that aren't in this backup.`);
  if (silent > 0) parts.push(silent === 1 ? '1 voicemail here has no recording in this backup.' : `${n(silent)} voicemails here have no recording in this backup.`);
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The home page's rows, for the kinds something is missing of. */
export function missingItems(data: MissingData | null | undefined): MissingItem[] {
  const voicemails = missingVoicemails(data?.voicemail);
  const messages = data?.messages?.missing ?? 0;
  const whatsapp = data?.whatsapp?.missing ?? 0;
  const photos = data?.photos?.missing ?? 0;
  const items: MissingItem[] = [
    {
      kind: 'voicemail', count: voicemails, howTo: VOICEMAIL_HOW_TO,
      title: voicemails === 1 ? '1 voicemail' : `${n(voicemails)} voicemails`,
      line: 'They may still play on the iPhone, but their recordings didn\'t come with the backup.',
    },
    {
      kind: 'messages', count: messages, howTo: notInBackupHowTo('messages'),
      title: messages === 1 ? '1 photo or file in Messages' : `${n(messages)} photos and files in Messages`,
      line: 'Most likely only in iCloud when the backup was made.',
    },
    {
      kind: 'whatsapp', count: whatsapp, howTo: notInBackupHowTo('whatsapp'),
      title: whatsapp === 1 ? '1 photo or file in WhatsApp' : `${n(whatsapp)} photos and files in WhatsApp`,
      line: "Most likely never downloaded to the iPhone.",
    },
    {
      kind: 'photos', count: photos, howTo: ICLOUD_PHOTOS_HOW_TO,
      title: photos === 1 ? '1 photo or video in Photos' : `${n(photos)} photos and videos in Photos`,
      line: 'Only in iCloud when the backup was made.',
    },
  ];
  return items.filter(i => i.count > 0).map(i => (
    i.kind === 'voicemail' && i.count === 1 ? { ...i, line: "It may still play on the iPhone, but its recording didn't come with the backup." } : i
  ));
}
