import { useEffect, useState } from 'react';
import { useUpdates, releaseNotesUrl } from '../../hooks/useUpdates';
import Dialog from './Dialog';
import PrivacyFooter from './PrivacyFooter';
import { SettingsIcon } from './Icons';
import { useFeedback } from './Feedback';
import { showAsk } from '../../lib/payItForward';
import { ActivityList } from './ReportPreview';
import type { ActivityState, TextSize, UpdateStatus } from '../../types';
import AskAiSetting from '../ai/AskAiSetting';

const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' },
  { id: 'larger', label: 'Larger' },
];

interface Props {
  onClose: () => void;
}

const WEBSITE_URL = 'https://www.openextract.app';

export default function SettingsDialog({ onClose }: Props) {
  const { state, setAutoCheck, check, download, install } = useUpdates();
  const { openFeedback } = useFeedback();
  const [textSize, setTextSize] = useState<TextSize | null>(null);

  useEffect(() => {
    window.openextract.textSize?.get().then(setTextSize).catch(() => setTextSize('default'));
  }, []);

  function pickTextSize(size: TextSize) {
    setTextSize(size);
    window.openextract.textSize?.set(size);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const open = (url: string) => window.openextract.openExternal(url);
  const status = state?.status;
  const busy = status?.state === 'checking' || status?.state === 'downloading';

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <Dialog aria-label="Settings" className="bg-base rounded-xl shadow-xl w-[480px] max-w-[94vw] max-h-[92vh] overflow-y-auto p-6" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-full bg-elevated flex items-center justify-center">
            <SettingsIcon className="text-text-secondary" size={20} />
          </div>
          <div className="flex-1 text-lg font-medium text-text-primary">Settings</div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary text-2xl leading-none" aria-label="Close">×</button>
        </div>

        <div className="hearth-eyebrow mb-2">Text size</div>
        <div role="radiogroup" aria-label="Text size" className="flex gap-2 mb-1">
          {TEXT_SIZES.map(({ id, label }) => (
            <button
              key={id}
              role="radio"
              aria-checked={textSize === id}
              onClick={() => pickTextSize(id)}
              className={`hearth-ghost-btn ${textSize === id ? '!border-accent !bg-accent-wash text-accent' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-text-tertiary mb-6">Makes everything in the window bigger, including icons.</p>

        <AskAiSetting />

        <div className="hearth-eyebrow mb-2">Updates</div>
        {!state ? (
          <p className="text-sm text-text-secondary mb-5">Loading…</p>
        ) : (
          <div className="mb-6">
            <p className="text-sm text-text-primary mb-3">You're using OpenExtract {state.currentVersion}.</p>

            {state.supported ? (
              <>
                <label className="flex items-start gap-2.5 mb-1 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[var(--accent)]"
                    checked={state.autoCheck === true}
                    onChange={e => setAutoCheck(e.target.checked)}
                  />
                  <span className="text-sm text-text-primary">Check for updates automatically when OpenExtract starts</span>
                </label>
                <p className="text-xs text-text-tertiary mb-3 pl-[26px]">
                  Only asks GitHub which version is the latest. Your backups and data are never sent.
                </p>

                <div className="flex items-center gap-3 min-h-[30px]">
                  <button className="hearth-ghost-btn" disabled={busy} onClick={() => check()}>Check now</button>
                  <StatusLine
                    status={status}
                    onUpdate={() => download()}
                    onRestart={() => install()}
                    onNotes={() => open(releaseNotesUrl(state.releasesUrl, status?.version))}
                    onWebsite={() => open(WEBSITE_URL)}
                  />
                </div>
              </>
            ) : state.flatpak ? (
              <p className="text-sm text-text-secondary">
                This copy of OpenExtract was installed from Flathub, which keeps it up to date.
                Updates show up in your software center.
              </p>
            ) : (
              <p className="text-sm text-text-secondary">
                This copy of OpenExtract can't update itself. Get new versions from{' '}
                <button className="text-accent hover:underline" onClick={() => open(WEBSITE_URL)}>openextract.app</button>.
              </p>
            )}
          </div>
        )}

        <ActivitySettings />

        <div className="hearth-eyebrow mb-2">About</div>
        <div className="flex flex-wrap gap-2">
          <button className="hearth-ghost-btn" onClick={() => open(WEBSITE_URL)}>Website</button>
          <button className="hearth-ghost-btn" onClick={() => open(state?.releasesUrl ?? WEBSITE_URL)}>Release notes</button>
          <button className="hearth-ghost-btn" onClick={() => { onClose(); openFeedback({ kind: 'thanks' }); }}>Say thanks</button>
          <button className="hearth-ghost-btn" onClick={() => { onClose(); showAsk({ mode: 'header' }); }}>Pay it forward</button>
          <button className="hearth-ghost-btn" onClick={() => { onClose(); openFeedback(); }}>Report a problem or send feedback</button>
        </div>
        <PrivacyFooter />
      </Dialog>
    </div>
  );
}

function StatusLine({ status, onUpdate, onRestart, onNotes, onWebsite }: {
  status?: UpdateStatus;
  onUpdate: () => void;
  onRestart: () => void;
  onNotes: () => void;
  onWebsite: () => void;
}) {
  const time = status?.checkedAt
    ? new Date(status.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : null;

  switch (status?.state) {
    case 'checking':
      return <span className="text-xs text-text-tertiary">Checking…</span>;
    case 'not-available':
      return <span className="text-xs text-text-secondary">You're up to date{time ? ` (checked ${time})` : ''}.</span>;
    case 'available':
      return (
        <span className="text-xs text-text-secondary flex items-center gap-2">
          {status.version} is available.
          <button className="text-accent hover:underline" onClick={onNotes}>What's new</button>
          <button className="hearth-primary-btn" onClick={onUpdate}>Update</button>
        </span>
      );
    case 'downloading':
      return <span className="text-xs text-text-secondary">Downloading {status.version}… {status.percent ?? 0}%</span>;
    case 'downloaded':
      return (
        <span className="text-xs text-text-secondary flex items-center gap-2">
          {status.version} is ready.
          <button className="hearth-primary-btn" onClick={onRestart}>Restart now</button>
        </span>
      );
    case 'error':
      return (
        <span className="text-xs text-apple-error">
          {status.error}{' '}
          <button className="text-accent hover:underline" onClick={onWebsite}>openextract.app</button>
        </span>
      );
    default:
      return null;
  }
}

/**
 * Settings > Activity on this computer: the activity log (electron/activityLog.ts), in full,
 * with Clear and an off switch. It only goes to Charles inside a report or a thank-you, when
 * the person includes it there.
 */
function ActivitySettings() {
  const [log, setLog] = useState<ActivityState | null>(null);
  const [shown, setShown] = useState(false);
  const api = window.openextract.activity;
  const reload = () => api?.get().then(setLog).catch(() => {});

  useEffect(() => { reload(); }, []);

  if (!api || !log) return null;
  return (
    <div className="mb-6">
      <div className="hearth-eyebrow mb-2">What you've done in OpenExtract</div>
      <label className="flex items-start gap-2.5 mb-1 cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--accent)]"
          checked={log.enabled}
          onChange={async e => { await api.setEnabled(e.target.checked); reload(); }}
        />
        <span className="text-sm text-text-primary">Keep a short diary of what I do in OpenExtract</span>
      </label>
      <p className="text-xs text-text-tertiary leading-relaxed mb-3 pl-[26px]">
        Just what you did and how many, like "Saved 3 conversations as a PDF". Never names, messages or what
        you searched for. If something goes wrong, it shows exactly what happened, which makes it much easier
        to fix. It stays on this computer for {log.keepDays} days, and it only goes to Charles if you
        choose to include it when you write. Turning this off deletes it.
      </p>
      {log.enabled && (
        <div className="pl-[26px]">
          <div className="flex items-center gap-2 mb-2">
            <button className="hearth-ghost-btn" onClick={() => { setShown(v => !v); reload(); }} aria-expanded={shown}>
              {shown ? 'Hide it' : log.entries ? 'Show it' : 'Show it (nothing yet)'}
            </button>
            <button className="hearth-ghost-btn" disabled={!log.entries} onClick={async () => { await api.clear(); reload(); }}>
              Clear it
            </button>
          </div>
          {shown && (
            <div className="rounded-xl border border-border-default bg-surface px-4 py-3" aria-label="What you've done in OpenExtract">
              <ActivityList items={log.all} maxHeight="max-h-64" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
