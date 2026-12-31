import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { ReportProblemButton } from './Feedback';
import type { FeedbackArea } from '../../lib/feedback';
import { currentSaves, watchSaves } from '../../lib/saving';
import { saveStatus } from '../../lib/savingWords';
import SaveProgress from './SaveProgress';

export interface Notice {
  kind: 'success' | 'error';
  title: string;
  detail?: string;
  /** A saved file or folder; adds "Show in folder". */
  path?: string;
  /** Something to read, such as why a save became several files. The notice then stays until dismissed. */
  note?: string;
  /** For errors: which part of the app, for "Report this problem". */
  area?: FeedbackArea;
}

type Shown = Notice & { id: number };

const NoticeContext = createContext<(notice: Notice) => void>(() => {});

/** The save's notice while a card shows it, and how a card says it's on screen (it returns the way to say it's gone). */
const SavedContext = createContext<{ saved: Shown | null; host: () => () => void }>({ saved: null, host: () => () => {} });

/** Show the result of an action (a save, usually) as an in-app notice. */
export function useNotice() {
  return useContext(NoticeContext);
}

/** The save's notice, when it's being shown inside the card that follows the save (NoticeCard's `afterSave`). */
export function useSavedNotice() {
  return useContext(SavedContext).saved;
}

/** While the calling card is on screen, a save's notice shows inside it instead of on its own. */
export function useHostSavedNotice(on: boolean) {
  const { host } = useContext(SavedContext);
  useEffect(() => (on ? host() : undefined), [on, host]);
}

const SUCCESS_MS = 8000;

/** What a notice says: the icon, the words and "Show in folder". Drawn on its own or at the top of a card. */
export function NoticeBody({ notice: n, onClose }: { notice: Notice; onClose?: () => void }) {
  return (
    <>
      <span
        className="flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-white text-sm mt-0.5"
        style={{ background: n.kind === 'error' ? 'var(--error)' : 'var(--success)' }}
      >
        {n.kind === 'error' ? '!' : <Check size={14} />}
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-text-primary">{n.title}</div>
        {n.detail && <div className="text-xs text-text-secondary break-words mt-0.5">{n.detail}</div>}
        {n.note && <p className="text-xs text-text-secondary mt-1.5">{n.note}</p>}
        {n.path && (
          <button
            onClick={() => window.openextract.showSaved(n.path!)}
            className="text-xs text-accent hover:underline mt-1"
          >
            Show in folder
          </button>
        )}
        {n.kind === 'error' && (
          <ReportProblemButton error={n.detail ?? n.title} area={n.area ?? 'export'} className="mt-1" />
        )}
      </div>
      {onClose && (
        <button
          onClick={onClose}
          className="text-text-tertiary hover:text-text-primary text-lg leading-none flex-shrink-0"
          aria-label="Dismiss"
        >×</button>
      )}
    </>
  );
}

/** The saves that have taken more than a moment, each with its bar, where "Saved" then comes up. */
export function SavingCards({ saves }: { saves: ReturnType<typeof currentSaves> }) {
  return saves.map(save => (
    <div
      key={save.id}
      data-saving
      // Not read out at every step; the bar says where it is when asked
      aria-live="off"
      className="w-full px-4 py-3 rounded-xl bg-surface border border-border-strong"
      style={{ boxShadow: '0 10px 28px rgba(30,26,22,0.18)' }}
    >
      <SaveProgress {...saveStatus(save)} />
    </div>
  ));
}

/**
 * In-app notices, bottom center. Successes fade on their own, unless they carry a note; errors
 * stay until dismissed.
 *
 * Only one thing shows after a save. When a card follows it (sharing, "Did that come out right?",
 * the ask), the save's notice moves into the card and goes when the card does; and the corner
 * cards wait while a notice is up on its own (.save-notices in index.css).
 */
export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Shown[]>([]);
  const [hosts, setHosts] = useState(0);
  const hostsNow = useRef(0);

  const dismiss = useCallback((id: number) => {
    setNotices(list => list.filter(n => n.id !== id));
  }, []);

  const notify = useCallback((notice: Notice) => {
    const id = Date.now() + Math.random();
    // The newest save takes the place of the one before it. Errors stay until they're dismissed.
    setNotices(list => [...list.filter(n => n.kind === 'error' || notice.kind === 'error').slice(-2), { ...notice, id }]);
    if (notice.kind === 'success' && !notice.note) {
      setTimeout(() => { if (!hostsNow.current) dismiss(id); }, SUCCESS_MS);
    }
  }, [dismiss]);

  const host = useCallback(() => {
    setHosts(hostsNow.current += 1);
    return () => {
      setHosts(hostsNow.current -= 1);
      // The save's notice goes with the card. Checked a moment later, still before anything is
      // drawn: in development, React takes each new card away and puts it straight back.
      queueMicrotask(() => {
        if (!hostsNow.current) setNotices(list => list.filter(n => n.kind === 'error'));
      });
    };
  }, []);

  const saving = useSyncExternalStore(watchSaves, currentSaves, currentSaves).filter(s => s.due);
  // While a save runs, the last one's "Saved" makes way for it
  const showing = saving.length ? notices.filter(n => n.kind === 'error') : notices;

  // An error is never hidden behind a card, so with one up everything shows here and the card waits.
  const saved = hosts > 0 && !notices.some(n => n.kind === 'error') ? notices[notices.length - 1] ?? null : null;
  const hosting = useMemo(() => ({ saved, host }), [saved, host]);

  return (
    <NoticeContext.Provider value={notify}>
      <SavedContext.Provider value={hosting}>
        {children}
      </SavedContext.Provider>
      <div className="save-notices fixed left-1/2 -translate-x-1/2 bottom-6 z-50 flex flex-col items-center gap-2 w-[min(480px,90vw)]" aria-live="polite">
        <SavingCards saves={saving} />
        {!saved && showing.map(n => (
          <div
            key={n.id}
            data-save-notice
            role={n.kind === 'error' ? 'alert' : 'status'}
            className="w-full px-4 py-3 rounded-xl flex items-start gap-3 bg-surface border border-border-strong"
            style={{ boxShadow: '0 10px 28px rgba(30,26,22,0.18)' }}
          >
            <NoticeBody notice={n} onClose={() => dismiss(n.id)} />
          </div>
        ))}
      </div>
    </NoticeContext.Provider>
  );
}
