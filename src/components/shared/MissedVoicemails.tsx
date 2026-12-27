import { formatDateTime } from '../../lib/dates';
import { displayName } from '../../lib/people';
import type { MissedVoicemail } from '../../lib/missingData';

/** Who left the voicemails the backup hasn't got, and when, to find them on the iPhone. */
export default function MissedVoicemails({ calls }: { calls: MissedVoicemail[] }) {
  if (calls.length === 0) return null;
  return (
    <div className="mt-3 max-w-prose">
      <p className="font-medium text-text-primary">{calls.length === 1 ? 'The call that left it:' : 'The calls that left them, newest first:'}</p>
      <ul className="mt-1.5 max-h-56 overflow-y-auto rounded-lg border border-rule bg-surface divide-y divide-rule" data-missed-voicemails>
        {calls.map((c, i) => (
          <li key={`${c.date}-${i}`} className="px-3 py-1.5 flex justify-between gap-4">
            <span className="text-text-primary truncate">{displayName(c.contact_name, c.phone_number)}</span>
            <span className="text-text-tertiary whitespace-nowrap">{formatDateTime(c.date)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
