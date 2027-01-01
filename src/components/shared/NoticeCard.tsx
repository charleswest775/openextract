import type { ReactNode } from 'react';
import { NoticeBody, useHostSavedNotice, useSavedNotice } from './Notices';

/**
 * Small card for the bottom-right notice stack (updates, the "Pay it forward"
 * ask). App.tsx positions the stack; this only draws the card. `highlight`
 * gives it an accent edge and one soft glow as it appears (none under
 * reduced motion; see .notice-highlight in index.css). `afterSave`: the card can
 * follow a save, so that save's notice shows at the top of it, not beside it. Such a card
 * `asks` something of the person, unless it says not, so the question about updates isn't
 * asked after the same save (lib/updateQuestion.ts).
 */
export default function NoticeCard({ title, icon, onClose, highlight = false, afterSave = false, asks = afterSave, children }: {
  title: string;
  icon: ReactNode;
  onClose?: () => void;
  highlight?: boolean;
  afterSave?: boolean;
  asks?: boolean;
  children: ReactNode;
}) {
  useHostSavedNotice(afterSave, asks);
  const notice = useSavedNotice();
  const saved = afterSave ? notice : null;
  return (
    <div
      role="status"
      className={`w-[340px] px-4 py-3.5 rounded-xl ${highlight ? 'notice-highlight' : ''}`}
      style={{
        background: 'var(--bg-surface)',
        border: `1px solid ${highlight ? 'var(--accent-line)' : 'var(--border-strong)'}`,
        boxShadow: '0 10px 28px rgba(30,26,22,0.18)',
      }}
    >
      {saved && (
        <div key={saved.id} data-save-notice className="flex items-start gap-2.5 pb-3 mb-3 border-b border-border-default">
          <NoticeBody notice={saved} onClose={onClose} />
        </div>
      )}
      <div className="flex items-start gap-2.5 mb-1.5">
        <span className="text-accent flex-shrink-0 mt-0.5 flex">{icon}</span>
        <div className="flex-1 text-sm font-medium text-text-primary">{title}</div>
        {onClose && !saved && (
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary flex-shrink-0" aria-label="Dismiss">×</button>
        )}
      </div>
      <div className="pl-[26px]">{children}</div>
    </div>
  );
}
