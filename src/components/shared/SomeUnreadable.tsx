import type { FeedbackArea } from '../../lib/feedback';
import { ReportProblemButton } from './Feedback';

/** Above a screen's list when only some of it could be read: the engine's words for that. Nothing when all of it could. */
export default function SomeUnreadable({ words, area }: { words?: string | null; area: FeedbackArea }) {
  if (!words) return null;
  return (
    <p role="alert" className="flex-shrink-0 px-6 py-2 border-b border-rule text-sm text-text-primary">
      {words} <ReportProblemButton error={words} area={area} />
    </p>
  );
}
