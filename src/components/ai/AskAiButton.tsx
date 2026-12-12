import { useAskAi } from '../../hooks/useAskAi';
import { askAiShown, openAskAi } from '../../lib/askAi';
import { AskAiIcon } from '../shared/Icons';

/**
 * Ask AI in an open backup's title bar, beside Help and Settings, its label on wide windows
 * like Help's. Not on the list of backups: you ask about a backup once it's open. Only in
 * builds that have Ask AI, with an AI app found on this computer, and until "Don't show this
 * again".
 */
export default function AskAiButton({onGuide}:{onGuide?:()=>void} = {}) {
  const state = useAskAi();
  if(onGuide && state?.enabled && state.available && !state.hidden) return (
    <button onClick={onGuide} title="Ask about this backup" aria-label="Ask about this backup" className="flex items-center gap-2 px-2.5 py-1.5 rounded-full text-sm text-text-secondary hover:bg-surface">
      <AskAiIcon size={20} /><span className="hidden lg:inline">Ask</span>
    </button>
  );
  if (!askAiShown(state)) return null;
  return (
    <button
      onClick={openAskAi}
      title="Ask AI about this backup"
      aria-label="Ask AI"
      className="flex items-center gap-2 px-2.5 py-1.5 rounded-full text-sm text-text-secondary hover:text-text-primary hover:bg-surface transition-colors"
    >
      <AskAiIcon size={20} />
      <span className="hidden lg:inline">Ask AI</span>
    </button>
  );
}
