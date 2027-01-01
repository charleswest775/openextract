import { useEffect, useState } from 'react';
import { askApi } from '../../lib/ask';
import { LockIcon } from './Icons';

/** On the first screens and at the end of Settings. In a build with Ask, a question and what's read for it do leave. */
export default function PrivacyFooter() {
  // null until the app has said whether this build has Ask: the line keeps its room, and never says what isn't so
  const [ask, setAsk] = useState<boolean | null>(null);
  useEffect(() => {
    Promise.resolve(askApi()?.available()).then(ok => setAsk(!!ok), () => setAsk(false));
  }, []);
  return (
    <div className={`flex items-center gap-1.5 mt-4 ${ask === null ? 'invisible' : ''}`}>
      <LockIcon className="text-apple-success flex-shrink-0" size={16} />
      <span className="text-xs text-text-tertiary">
        OpenExtract only reads your backup, and nothing in it leaves this computer{ask ? ' unless you ask a question' : ''}.
      </span>
    </div>
  );
}
