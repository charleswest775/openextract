import { formatDate, formatDateTime, formatDuration } from './dates';

/** What the Voicemail list needs of a voicemail to say when it's from (list_voicemails). */
export interface VoicemailWhen {
  date_received: string;
  duration: number;
  /** A recording with no entry in the iPhone's voicemail list; an older engine doesn't say. */
  recording_only?: boolean;
  /** For one without a date: the date of the recording's file in the backup, or "". */
  file_date?: string;
}

/**
 * The line under a voicemail's caller: when it came in and how long it is. A recording the
 * iPhone kept no details of says so, with its file's date called that and not the voicemail's
 * (OE-389): the two are often close, but a restored iPhone can have changed the file's.
 */
export function voicemailWhen(vm: VoicemailWhen): string {
  const length = formatDuration(vm.duration);
  if (vm.date_received) return `${formatDateTime(vm.date_received)} · ${length}`;
  if (!vm.recording_only) return length;
  const file = formatDate(vm.file_date);
  return `Date not known · ${length}${file ? ` · recording's file dated ${file}` : ''}`;
}

/** What Deleted says about the recordings with no caller or date, or undefined when there are none. */
export function recordingsOnlyNote(voicemails: VoicemailWhen[]): string | undefined {
  const count = voicemails.filter(vm => vm.recording_only && !vm.date_received).length;
  if (!count) return undefined;
  return count === 1
    ? '1 is only a recording: the iPhone no longer has who left it or when. Play it to find out who it\'s from.'
    : `${count.toLocaleString()} are only recordings: the iPhone no longer has who left them or when. Play one to find out who it's from.`;
}
