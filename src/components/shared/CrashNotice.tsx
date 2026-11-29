import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import NoticeCard from './NoticeCard';
import { useFeedback } from './Feedback';

const WHAT_STOPPED: Record<'app' | 'window' | 'engine', string> = {
  app: 'OpenExtract ran into a problem and had to stop.',
  window: "OpenExtract's window stopped working.",
  engine: 'The part of OpenExtract that reads your backup stopped without warning.',
};

/**
 * "OpenExtract closed unexpectedly last time", once, at the start after a crash of this
 * version (electron/feedback.ts crashIn). Report it opens the usual form, whose details
 * already hold the errors from the time before. Nothing is sent unless the person sends it.
 */
export default function CrashNotice() {
  const [what, setWhat] = useState<'app' | 'window' | 'engine' | null>(null);
  const { openFeedback } = useFeedback();

  useEffect(() => {
    window.openextract?.feedback?.lastTimeCrashed?.().then(setWhat).catch(() => {});
  }, []);

  if (!what) return null;
  const dismiss = () => setWhat(null);

  return (
    <NoticeCard title="Sorry about last time" icon={<AlertTriangle size={16} />} onClose={dismiss}>
      <p className="text-xs text-text-secondary leading-relaxed mb-3">
        {WHAT_STOPPED[what]} Your backup is fine. A quick note about what you were doing helps get it
        fixed. You'll see everything before it's sent.
      </p>
      <div className="flex justify-end gap-2">
        <button className="hearth-ghost-btn" onClick={dismiss}>Not now</button>
        <button
          className="hearth-primary-btn"
          onClick={() => { dismiss(); openFeedback({ kind: 'broken', area: 'general' }); }}
        >
          Tell Charles
        </button>
      </div>
    </NoticeCard>
  );
}

/** Errors in the window that nothing caught, noted for a later report (nothing is sent). */
export function noteWindowErrors(): void {
  const note = (message: string) => window.openextract?.feedback?.windowError?.(message);
  window.addEventListener('error', e => {
    note(e.error?.stack || `${e.message} (${e.filename}:${e.lineno})`);
  });
  window.addEventListener('unhandledrejection', e => {
    const r: any = e.reason;
    note(r?.stack || String(r));
  });
}

/**
 * Catches a screen that crashes, so the window shows what happened and a way on, not a
 * blank page. The error goes to the report's details (and the log), not anywhere else.
 */
export function CrashCatcher({ children }: { children: ReactNode }) {
  const { openFeedback } = useFeedback();
  return <ScreenCrashCatcher onReport={() => openFeedback({ kind: 'broken', area: 'general' })}>{children}</ScreenCrashCatcher>;
}

class ScreenCrashCatcher extends Component<{ onReport: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    window.openextract?.feedback?.windowError?.(`${error?.stack || error}\n${info.componentStack ?? ''}`);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="h-screen flex items-center justify-center bg-base p-6">
        <div role="alert" className="max-w-md text-center">
          <h1 className="text-2xl text-text-primary mb-3">Sorry, something went wrong here</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            This screen hit a problem OpenExtract didn't expect. Your backup is fine: OpenExtract only
            ever reads it. A quick note about what you were doing helps get it fixed. You'll see
            everything before it's sent.
          </p>
          <div className="flex justify-center gap-2">
            <button className="hearth-ghost-btn" onClick={() => window.location.reload()}>Start over</button>
            <button className="hearth-primary-btn" onClick={this.props.onReport}>Tell Charles</button>
          </div>
        </div>
      </div>
    );
  }
}
