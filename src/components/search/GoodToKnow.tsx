import type { GoTo, GoToBackup } from '../../lib/goTo';
import { missingItems } from '../../lib/missingData';
import { DATA_SECTIONS, NEVER_MISSING, type ExploreContext } from '../explore/sections';
import { ChevronRightIcon, HelpIcon } from '../shared/Icons';

/** What the search box's Go to and its answers need to know of the open backup. */
export function goToBackup({ data, overview, notInBackup }: Pick<ExploreContext, 'data' | 'overview' | 'notInBackup'>): GoToBackup {
  return {
    has: data.map(s => s.id),
    lacks: overview ? DATA_SECTIONS.filter(s => !NEVER_MISSING.includes(s.id) && !data.includes(s)).map(s => s.id) : [],
    encrypted: overview?.encrypted,
    hiddenPhotos: overview?.hidden_photos_in_backup,
    leftOut: missingItems(notInBackup).length > 0,
    photosInICloud: notInBackup?.photos?.missing,
  };
}

/** Something OpenExtract can't do, in answer to a search that asks for it: to read, with a link when a screen helps. */
export default function GoodToKnow({ answer, onOpen }: { answer: GoTo; onOpen: (place: GoTo) => void }) {
  return (
    <div className="flex gap-3">
      <span className="w-9 h-9 rounded-[10px] bg-accent-wash flex items-center justify-center flex-shrink-0">
        <HelpIcon size={18} className="text-accent" />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary">{answer.label}</p>
        <p className="text-sm text-text-secondary">{answer.line}</p>
        {answer.tab && (
          <button onClick={() => onOpen(answer)} className="mt-1 inline-flex items-center gap-1 text-sm text-accent font-medium hover:underline">
            {answer.link}
            <ChevronRightIcon size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
