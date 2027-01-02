import type { ReactNode } from 'react';
import { HelpIcon, SettingsIcon } from '../shared/Icons';
import { AskIcon } from '../ask/AskIcons';
import PayItForwardButton from '../shared/PayItForwardButton';
import AskAiButton from '../ai/AskAiButton';

interface Props {
  left?: ReactNode;
  center?: ReactNode;
  /** Makes the logo a way home. */
  onLogo?: () => void;
  onHelp: () => void;
  onSettings: () => void;
  /** Opens or closes Ask (only in a build that has it). */
  onAsk?: () => void;
  askOpen?: boolean;
}

/** The top row inside a backup; on macOS it is also the window's title bar. */
export default function TitleBar({ left, center, onLogo, onHelp, onSettings, onAsk, askOpen = false }: Props) {
  const logo = (
    <>
      <span
        className="w-5 h-5 rounded-full flex-shrink-0"
        style={{ background: 'radial-gradient(circle at 35% 35%, var(--cream), var(--accent-soft) 80%)' }}
      />
      <span className="hidden md:inline font-serif text-[17px] font-medium tracking-tight text-text-primary">
        OpenExtract
      </span>
    </>
  );
  return (
    <div className="titlebar flex items-center gap-2.5 px-4 border-b border-rule bg-base">
      {onLogo ? (
        <button onClick={onLogo} title="Home" className="flex items-center gap-2.5 mr-2 rounded-full pr-2 hover:opacity-80">
          {logo}
        </button>
      ) : (
        <span className="flex items-center gap-2.5 mr-2">{logo}</span>
      )}
      {left}
      <div className="flex-1 min-w-0 flex justify-center">{center}</div>
      <PayItForwardButton />
      {onAsk && (
        <button
          onClick={onAsk}
          title={askOpen ? 'Close Ask' : 'Ask about this backup'}
          aria-label="Ask"
          aria-pressed={askOpen}
          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-full text-sm transition-colors ${askOpen
            ? 'bg-accent-wash text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-surface'}`}
        >
          <AskIcon size={20} />
          <span className="hidden lg:inline">Ask</span>
        </button>
      )}
      <AskAiButton />
      <button
        onClick={onHelp}
        title="Help and feedback"
        aria-label="Help"
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-full text-sm text-text-secondary hover:text-text-primary hover:bg-surface transition-colors"
      >
        <HelpIcon size={20} />
        <span className="hidden xl:inline">Help</span>
      </button>
      <button
        onClick={onSettings}
        title="Settings"
        aria-label="Settings"
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-full text-sm text-text-secondary hover:text-text-primary hover:bg-surface transition-colors"
      >
        <SettingsIcon size={20} />
        <span className="hidden xl:inline">Settings</span>
      </button>
    </div>
  );
}
