import { useState, type ReactNode } from 'react';
import type { HowTo } from '../../lib/missingData';
import HowToSteps from './HowToSteps';

/**
 * A line saying some files aren't in this backup, then "How to get them", which opens the
 * steps under it: Photos for the ones only in iCloud, a chat's Media view, and Voicemail. Most people
 * who see those counts don't know the files can be brought into a backup, and wrote in to ask.
 */
export default function MissingFilesNote({ line, howTo, one = false, className = '', openClassName = '', children }: {
  line: string;
  howTo: HowTo;
  /** The line is about a single file: "How to get it". */
  one?: boolean;
  className?: string;
  /** Added once open: "basis-full" gives it a row of its own where it sits among buttons. */
  openClassName?: string;
  /** Shown under the steps once open. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={open ? `${className} ${openClassName}` : className}>
      {line}{' '}
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open} className="text-accent hover:underline whitespace-nowrap">
        {open ? 'Hide how' : one ? 'How to get it' : 'How to get them'}
      </button>
      {open && <><HowToSteps howTo={howTo} className="mt-2" />{children}</>}
    </div>
  );
}
