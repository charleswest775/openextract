import { useAskAi } from '../../hooks/useAskAi';
import { askAiShown, openAskAi } from '../../lib/askAi';
import { AskAiIcon } from '../shared/Icons';

/**
 * Ask AI beside Help and Settings: in the home screen's header, and (`compact`, the label only
 * on wide windows, like Help's) in an open backup's title bar. Only in builds that have Ask AI,
 * with an AI app found on this computer, and until "Don't show this again".
 */
export default function AskAiButton({ compact = false }: { compact?: boolean }) {
  const state = useAskAi();
  if (!askAiShown(state)) return null;
  return (
    <button
      onClick={openAskAi}
      title={compact ? 'Ask AI about your backups' : undefined}
      aria-label={compact ? 'Ask AI' : undefined}
      className={`flex items-center gap-2 ${compact ? 'px-2.5' : 'px-3'} py-1.5 rounded-full text-sm text-text-secondary hover:text-text-primary hover:bg-surface transition-colors`}
    >
      <AskAiIcon size={20} />
      {compact ? <span className="hidden lg:inline">Ask AI</span> : 'Ask AI'}
    </button>
  );
}
