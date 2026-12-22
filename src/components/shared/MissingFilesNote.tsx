import { useState } from 'react';

/**
 * A line saying some files aren't in this backup, then "How to get them", which opens the
 * steps under it: Photos for the ones only in iCloud, and a chat's Media view. Most people
 * who see those counts don't know the files can be brought into a backup, and wrote in to ask.
 */
export default function MissingFilesNote({ line, steps, one = false, className = '', openClassName = '' }: {
  line: string;
  steps: string;
  /** The line is about a single file: "How to get it". */
  one?: boolean;
  className?: string;
  /** Added once open: "basis-full" gives it a row of its own where it sits among buttons. */
  openClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={open ? `${className} ${openClassName}` : className}>
      {line}{' '}
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open} className="text-accent hover:underline whitespace-nowrap">
        {open ? 'Hide how' : one ? 'How to get it' : 'How to get them'}
      </button>
      {open && <p className="mt-1 max-w-prose">{steps}</p>}
    </div>
  );
}
