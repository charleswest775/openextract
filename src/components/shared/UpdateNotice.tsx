import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useUpdates, releaseNotesUrl } from '../../hooks/useUpdates';
import { DownloadIcon } from './Icons';
import NoticeCard from './NoticeCard';
import { onExport } from '../../lib/payItForward';
import { onUpdateQuestionWaits } from '../../lib/updateQuestion';

/**
 * Bottom-corner card for auto-updates:
 *  - when an update is available, downloading, or ready to install, on every screen
 *  - to ask whether OpenExtract may check for updates automatically, right after a save that
 *    worked (lib/updateQuestion.ts), until the user answers (Check automatically) or turns it on
 *    or off in Settings; "Not now" asks again after a save a week or more later
 * Background check failures (e.g. offline) stay quiet here; Settings shows them. `inBackup`: a
 * backup is open, so this isn't the first screen.
 */
export default function UpdateNotice({ inBackup }: { inBackup: boolean }) {
  const { state, reload, setAutoCheck, askLater, download, install } = useUpdates();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const prevState = useRef<string | undefined>(undefined);
  const [downloadFailed, setDownloadFailed] = useState<string | null>(null);
  // A save has just worked in this backup, and no other card has had its turn since
  const [turn, setTurn] = useState(false);

  useEffect(() => {
    if (!inBackup) return;
    const offSave = onExport(() => {
      setTurn(true);
      reload(); // the week after "Not now" can have ended since OpenExtract started
    });
    const offWaits = onUpdateQuestionWaits(() => setTurn(false));
    return () => { offSave(); offWaits(); setTurn(false); };
  }, [inBackup, reload]);

  const status = state?.status;
  useEffect(() => {
    if (status?.state === 'error' && (prevState.current === 'downloading' || prevState.current === 'downloaded')) {
      setDownloadFailed(status.error || 'The update failed.');
    } else if (status?.state !== 'error') {
      setDownloadFailed(null);
    }
    prevState.current = status?.state;
  }, [status]);

  if (!state || !state.supported || !status) return null;

  const openNotes = () => window.openextract.openExternal(releaseNotesUrl(state.releasesUrl, status.version));

  if (downloadFailed) {
    return (
      <Card title="Update didn't finish" onClose={() => setDownloadFailed(null)}>
        <p className="text-xs text-text-secondary leading-relaxed mb-3">{downloadFailed}</p>
        <div className="flex justify-end">
          <button className="hearth-ghost-btn" onClick={() => window.openextract.openExternal('https://www.openextract.app')}>
            Open openextract.app
          </button>
        </div>
      </Card>
    );
  }

  if (status.state === 'available' && status.version !== dismissedVersion) {
    return (
      <Card title={`OpenExtract ${status.version} is available`} onClose={() => setDismissedVersion(status.version ?? null)}>
        <p className="text-xs text-text-secondary leading-relaxed mb-3">
          You have {state.currentVersion}.{' '}
          <button className="text-accent hover:underline" onClick={openNotes}>What's new</button>
        </p>
        <div className="flex justify-end gap-2">
          <button className="hearth-ghost-btn" onClick={() => setDismissedVersion(status.version ?? null)}>Later</button>
          <button className="hearth-primary-btn" onClick={() => download()}>Update</button>
        </div>
      </Card>
    );
  }

  if (status.state === 'downloading') {
    const pct = status.percent ?? 0;
    return (
      <Card title={`Downloading OpenExtract ${status.version ?? ''}`}>
        <div className="h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden mb-1.5">
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
        </div>
        <div className="text-xs text-text-tertiary">{pct}%</div>
      </Card>
    );
  }

  if (status.state === 'downloaded' && status.version !== dismissedVersion) {
    return (
      <Card title={`OpenExtract ${status.version} is ready`} onClose={() => setDismissedVersion(status.version ?? null)}>
        <p className="text-xs text-text-secondary leading-relaxed mb-3">
          Restart to finish updating. If you keep working, it installs the next time you quit.
        </p>
        <div className="flex justify-end gap-2">
          <button className="hearth-ghost-btn" onClick={() => setDismissedVersion(status.version ?? null)}>Later</button>
          <button className="hearth-primary-btn" onClick={() => install()}>Restart now</button>
        </div>
      </Card>
    );
  }

  // "Not now" leaves the question unanswered and asks again in a week; only Settings saves a no.
  if (inBackup && turn && state.autoCheck === null && !state.askLater) {
    return (
      <div className="update-question">
        <Card title="Keep OpenExtract up to date?">
          <p className="text-xs text-text-secondary leading-relaxed mb-3">
            OpenExtract can check GitHub for new versions when it starts. It only asks what the latest
            version is. Your backups and data are never sent. You can change this in Settings.
          </p>
          <div className="flex justify-end gap-2">
            <button className="hearth-ghost-btn" onClick={() => askLater()}>
              Not now
            </button>
            <button className="hearth-primary-btn" onClick={() => setAutoCheck(true)}>
              Check automatically
            </button>
          </div>
        </Card>
      </div>
    );
  }

  return null;
}

function Card({ title, onClose, children }: { title: string; onClose?: () => void; children: ReactNode }) {
  return (
    <NoticeCard title={title} icon={<DownloadIcon size={16} />} onClose={onClose}>
      {children}
    </NoticeCard>
  );
}
