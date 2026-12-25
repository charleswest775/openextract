import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { missingItems, type MissingData, type MissingKind } from '../../lib/missingData';
import HowToSteps from '../shared/HowToSteps';
import MissedVoicemails from '../shared/MissedVoicemails';
import { CameraIcon, LinesIcon, VoicemailIcon, WhatsAppIcon } from '../shared/Icons';
import type { Icon } from './sections';

const ICONS: Record<MissingKind, Icon> = {
  voicemail: VoicemailIcon, messages: LinesIcon, whatsapp: WhatsAppIcon, photos: CameraIcon,
};

/**
 * On the backup's home page: what the backup knows of but doesn't have, a row for each kind, which
 * opens the steps to get it into the next one. Someone who has just made a first backup lands here,
 * and otherwise only finds out when a voicemail they wanted isn't there.
 */
export default function MissingDataCard({ data, onNewBackup }: { data: MissingData | null; onNewBackup?: () => void }) {
  const items = missingItems(data);
  const [open, setOpen] = useState<MissingKind | null>(null);
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" data-missing-data>
      <div>
        <h2 className="text-base font-semibold text-text-primary">Not in this backup yet</h2>
        <p className="text-sm text-text-secondary">The iPhone knows of these, but they didn&apos;t come with the backup. You can usually bring them in.</p>
      </div>
      <div className="hearth-card divide-y divide-rule">
        {items.map(item => {
          const I = ICONS[item.kind];
          const on = open === item.kind;
          return (
            <div key={item.kind} data-missing={item.kind}>
              <button
                type="button"
                aria-expanded={on}
                onClick={() => setOpen(on ? null : item.kind)}
                className="w-full px-5 py-4 flex items-center gap-4 text-left hover:bg-[var(--bg-elevated)] transition-colors"
              >
                <I size={26} className="text-accent flex-shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-[16px] font-semibold text-text-primary">{item.title}</span>
                  <span className="block text-sm text-text-secondary">{item.line}</span>
                </span>
                <span className="text-sm font-medium text-accent whitespace-nowrap">{on ? 'Hide' : item.count === 1 ? 'How to get it' : 'How to get them'}</span>
                <ChevronDown size={20} className={`text-text-tertiary flex-shrink-0 transition-transform ${on ? 'rotate-180' : ''}`} />
              </button>
              {on && (
                <div className="pl-[62px] pr-5 pb-5 text-[15px] text-text-secondary">
                  <HowToSteps howTo={item.howTo} />
                  {item.kind === 'voicemail' && <MissedVoicemails calls={data?.voicemail?.calls ?? []} />}
                  {onNewBackup && (
                    <button type="button" onClick={onNewBackup} className="hearth-ghost-btn mt-4">Back up the iPhone again</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
