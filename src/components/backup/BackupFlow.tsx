import { useEffect, useRef, useState } from 'react';
import { backupPlace, saveFolder, sidecarCall, syncedFolder } from '../../lib/ipc';
import { formatCopied, formatQuiet, quietFor } from '../../lib/backupProgress';
import { canBackUp, type DeviceInfo } from '../../lib/deviceSearch';
import { folderName, nextStep, roomWarning, type BackupPlace } from '../../lib/backupSetup';
import { ArrowLeftIcon, PhoneIcon, FolderIcon, LockIcon } from '../shared/Icons';
import { ReportProblemButton } from '../shared/Feedback';
import { useIphones } from '../../hooks/useIphones';
import { useNicknames } from '../../hooks/useNicknames';
import BackupStory from './BackupStory';
import GettingReady, { type SetupStep } from './GettingReady';
import { DEVICE_SERVICE_PREFIX, DeviceServiceCard, PasswordCard, PhoneCard, PlaceCard, StartBar } from './SetupCards';

interface BackupProgress {
  // 'preparing': the passcode prompt closed and the iPhone is getting ready, which can take 10 to
  // 30 seconds or more before the first file arrives (python/device_backup.py).
  // 'reusing': the new backup starts from the last one in the folder, so the iPhone sends only
  // what changed (python/backup_incremental.py); files_done / files_total count its files.
  phase: 'negotiating' | 'waiting' | 'reusing' | 'passcode' | 'preparing' | 'backing_up' | 'finalizing';
  percent: number;
  files_done: number;
  files_total: number;
  // Received from the iPhone so far; it moves whenever data does, even while percent waits.
  bytes_done?: number;
  // Before files copy: what the iPhone has asked the computer for so far, in order.
  steps?: SetupStep[];
}

type BackupStatus = 'idle' | 'running' | 'success' | 'error';

// Errors that are steps for the user, not bugs, so they get no "Report this problem"
// (python/device_backup.py). DEVICE_SERVICE_REQUIRED means usbmuxd can't be reached:
// on Windows, Apple Devices or iTunes isn't installed or isn't running.
// DEVICE_DISCONNECTED means the iPhone dropped off during the backup: unplugged, or
// the computer went to sleep (electron/main.ts says which when it knows).
const SETUP_PREFIX = /^(TRUST_REQUIRED|PASSCODE_REQUIRED|DEVICE_SERVICE_REQUIRED|DEVICE_DISCONNECTED): /;
const PHASE_LABELS: Record<BackupProgress['phase'], string> = {
  negotiating: 'Connecting to your iPhone...',
  waiting: 'Waiting for your iPhone...',
  reusing: 'Starting from your last backup...',
  passcode: 'Enter your passcode on your iPhone to start the backup',
  preparing: 'Your iPhone is getting ready...',
  backing_up: 'Backing up files...',
  finalizing: 'Finishing the backup...',
};

// Before any file arrives the bar can't move, so these say what's happening, with a clock.
const BEFORE_COPYING: BackupProgress['phase'][] = ['negotiating', 'waiting', 'reusing', 'passcode', 'preparing'];

function phaseHint(phase: BackupProgress['phase']): string {
  if (phase === 'waiting') return 'If your iPhone asks for its passcode, enter it there. The backup starts once you do.';
  if (phase === 'passcode') return 'The backup starts once you enter it. Your iPhone then takes a little while to get ready.';
  if (phase === 'reusing') return 'So your iPhone only has to send what changed since then. Your last backup stays as it is.';
  if (phase === 'preparing') return 'Your iPhone is getting ready to send its files. This often takes 10 to 30 seconds, sometimes longer. Keep it connected and unlocked.';
  return 'Keep your device connected and unlocked.';
}

function formatClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

interface Props {
  onBack: () => void;
  // existingPassword: the backup is encrypted with the password the iPhone already had.
  // password: the one typed here, so it isn't asked for again. It's only ever in memory.
  onBackupComplete?: (udid: string, backupPath: string, existingPassword: boolean, password?: string) => Promise<void> | void;
}

export default function BackupFlow({ onBack, onBackupComplete }: Props) {
  const nickname = useNicknames();
  const [selectedDevice, setSelectedDevice] = useState<DeviceInfo | null>(null);
  // Filled in to start with (electron/backupPlace.ts), so there's a folder without choosing one.
  const [place, setPlace] = useState<BackupPlace | null>(null);
  // "OneDrive" etc. when the folder is synced to one, which the backup doesn't suit (OE-212).
  const [synced, setSynced] = useState<string | null>(null);
  const [useEncryption, setUseEncryption] = useState(false);
  const [password, setPassword] = useState('');
  const [installing, setInstalling] = useState(false);

  const [status, setStatus] = useState<BackupStatus>('idle');
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupPath, setBackupPath] = useState<string | null>(null);
  // Set when the folder already held a backup, which is always kept (python/backup_beside.py).
  const [earlierBackup, setEarlierBackup] = useState<string | null>(null);
  // The new backup started from that one, so the iPhone only sent what changed.
  const [incremental, setIncremental] = useState(false);

  const [existingPasswordUsed, setExistingPasswordUsed] = useState(false);
  // The iPhone that was backed up. It can be unplugged, so no longer selected, before Open is clicked.
  const [backedUpUdid, setBackedUpUdid] = useState('');
  const [opening, setOpening] = useState(false);

  const unsubscribeRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { unsubscribeRef.current?.(); }, []);

  // The engine does one thing at a time, so nothing else is asked of it meanwhile.
  const { devices, error: deviceError, looked, needsHelp, search, untrusted, pairState } = useIphones(status === 'running' || installing);

  // How long the backup has been in its current step before files copy, so a wait never looks frozen.
  const phase = progress?.phase;
  const waitingStep = status === 'running' && !!phase && BEFORE_COPYING.includes(phase);
  // The iPhone is getting ready: the passcode was entered, or it never asked and has started
  // asking the computer for what it needs. The checklist card replaces the still bar.
  const gettingReady = status === 'running' && (phase === 'preparing' || (phase === 'waiting' && !!progress?.steps?.length));
  const [stepStart, setStepStart] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setStepStart(Date.now());
    setNow(Date.now());
  }, [phase]);
  useEffect(() => {
    if (!waitingStep) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingStep]);

  // When the engine last said anything. It says nothing when nothing arrives, so a backup that has
  // gone quiet while copying is noticed by this screen's own clock.
  const [lastHeard, setLastHeard] = useState(() => Date.now());
  const copying = status === 'running' && phase === 'backing_up';
  useEffect(() => {
    if (!copying) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [copying]);
  const quiet = copying ? quietFor({ phase, bytesDone: progress?.bytes_done, lastHeard, now }) : null;

  // Only one device, as on anyone's first backup: select it, so there's nothing to pick.
  // A device that has gone from the list (unplugged) is no longer selected.
  // One still there is replaced by its new entry, which may now trust this computer or
  // have a backup password.
  useEffect(() => {
    setSelectedDevice((current) => {
      if (devices.length === 1) return devices[0];
      return devices.find((d) => d.udid === current?.udid) ?? null;
    });
  }, [devices]);

  // The iPhone already has a backup password, so the backup uses it, asked to encrypt or not.
  const existingPassword = selectedDevice?.encrypts_backups === true;

  // Shows a folder and the room there; without one, the folder to start on.
  const latestFolder = useRef<string | undefined>(undefined);
  const showPlace = async (folder?: string) => {
    latestFolder.current = folder;
    const next = await backupPlace(folder);
    if (!next || latestFolder.current !== folder) return; // not one chosen before the latest
    setPlace(next);
    setSynced(null);
    const service = await syncedFolder(next.folder);
    if (latestFolder.current === folder) setSynced(service);
  };
  useEffect(() => { showPlace(); }, []);

  const handleChooseDir = async () => {
    const folder = await saveFolder({ title: 'Choose where to save the backup', startIn: place?.folder });
    if (folder) await showPlace(folder);
  };

  const handleStartBackup = async () => {
    if (!selectedDevice || !place) return;
    const outputDir = place.folder;
    setStatus('running');
    setProgress({ phase: 'negotiating', percent: 0, files_done: 0, files_total: 0 });
    setBackupError(null);
    setBackupPath(null);
    setEarlierBackup(null);
    setIncremental(false);

    if (window.openextract?.onNotification) {
      const cleanup = window.openextract.onNotification((notification: any) => {
        if (notification.method === 'backup.progress') {
          setProgress(notification.params as BackupProgress);
          setLastHeard(Date.now());
        }
      });
      unsubscribeRef.current = cleanup;
    }

    try {
      const result = await sidecarCall<{
        success: boolean; backup_path: string; existing_password?: boolean; earlier_backup?: string;
        incremental_from?: string; shares_files?: boolean;
      }>(
        'backup.start',
        {
          udid: selectedDevice.udid,
          output_dir: outputDir,
          encrypted: useEncryption || existingPassword,
          ...(useEncryption && !existingPassword && password ? { password } : {}),
        },
      );
      setBackupPath(result.backup_path);
      setEarlierBackup(result.earlier_backup ?? null);
      setIncremental(!!result.incremental_from);
      setStatus('success');

      // Add session
      window.openextract.addSession({
        id: selectedDevice.udid,
        type: 'device',
        name: selectedDevice.name,
        subtitle: `iOS ${selectedDevice.ios_version}`,
        exportCount: 0,
        lastOpened: new Date().toISOString(),
        iosVersion: selectedDevice.ios_version,
        backupDir: result.backup_path,
        // This backup just finished; clear a "Didn't finish" left from an earlier try.
        unfinished: false,
      });

      setExistingPasswordUsed(!!result.existing_password);
      setBackedUpUdid(selectedDevice.udid);
      // Opening leaves this screen, or asks for a password on top of it. With two backups there
      // now, or a password that wasn't set here, the user needs to read that it's done first, and
      // opens it with the button.
      if (!result.earlier_backup && !result.existing_password) {
        await openBackup(selectedDevice.udid, result.backup_path, false);
      }
    } catch (err: any) {
      setBackupError(err.message || 'Backup failed');
      setStatus('error');
      // The device list then shows the iPhone as untrusted (and asks it to trust us), as
      // gone until it's plugged back in, or with the backup password a failed try set, so
      // a retry doesn't offer to set another (OE-68).
      search();
    } finally {
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
    }
  };

  const openBackup = async (udid: string, path: string, existing: boolean) => {
    setOpening(true);
    try {
      await onBackupComplete?.(udid, path, existing, (useEncryption && password) || undefined);
    } finally {
      setOpening(false);
    }
  };

  // An iPhone that doesn't trust this computer yet, or didn't answer the search, can't be backed up.
  const next = nextStep({
    phoneReady: canBackUp(devices.find((d) => d.udid === selectedDevice?.udid)),
    choosePhone: !selectedDevice && devices.some(canBackUp),
    waitingForTrust: !!untrusted,
    folder: place?.folder ?? '',
    needsPassword: useEncryption && !existingPassword && password === '',
  });

  return (
    <div className="h-screen flex flex-col bg-base">
      {/* Top row; on macOS also the window's title bar */}
      <div className="titlebar px-5 border-b border-rule flex items-center gap-3">
        <button onClick={onBack} className="hearth-ghost-btn !px-3 !py-1.5">
          <ArrowLeftIcon size={18} />
          Back
        </button>
        <h1 className="text-xl text-text-primary">Back up my iPhone</h1>
        <span className="text-sm text-text-tertiary">Make a new backup of a connected iPhone or iPad</span>
      </div>

      <div className="flex-1 overflow-y-auto px-7 py-6">
        <div className={status === 'running' ? 'max-w-[980px]' : 'max-w-[880px] mx-auto'}>
          {/* A backup that failed: why, above the cards, so what it asks for can be done and tried again */}
          {status === 'error' && (
            <div className="mb-4 p-5 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3">
              <svg className="text-red-500 flex-shrink-0 mt-0.5" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
              <div>
                <p className="text-[16px] font-semibold text-gray-900">
                  {backupError?.startsWith('TRUST_REQUIRED:') ? 'Trust required' :
                   backupError?.startsWith('PASSCODE_REQUIRED:') ? 'Passcode required' :
                   backupError?.startsWith('DEVICE_DISCONNECTED:') ? 'iPhone disconnected' :
                   backupError?.startsWith(DEVICE_SERVICE_PREFIX) ? "Can't reach your iPhone" : 'Backup failed'}
                </p>
                <p className="text-sm text-gray-700 mt-0.5">
                  {backupError?.replace(SETUP_PREFIX, '')}
                </p>
                {!backupError?.match(SETUP_PREFIX) && (
                  <ReportProblemButton error={backupError} area="create_backup" className="mt-1.5" />
                )}
              </div>
            </div>
          )}

          {(status === 'idle' || status === 'error') && (
            <div className="grid gap-4">
              {deviceError?.startsWith(DEVICE_SERVICE_PREFIX) || installing ? (
                <DeviceServiceCard message={deviceError ?? ''} installing={installing} onInstalling={setInstalling} onInstalled={search} />
              ) : (
                <PhoneCard
                  devices={devices} selected={selectedDevice} onSelect={setSelectedDevice} looked={looked}
                  needsHelp={needsHelp} error={deviceError} untrusted={untrusted} pairState={pairState} nickname={nickname}
                />
              )}
              <PlaceCard place={place} synced={synced} usedBytes={selectedDevice?.used_bytes} onChange={handleChooseDir} />
              <PasswordCard
                existing={existingPassword} encrypt={useEncryption} onEncrypt={setUseEncryption}
                password={password} onPassword={setPassword}
              />
            </div>
          )}

          {/* While it runs, the three steps fold into one line */}
          {status === 'running' && selectedDevice && (
            <div className="mb-3 flex items-center gap-x-5 gap-y-1 flex-wrap text-sm text-text-secondary" data-backup-summary>
              <span className="flex items-center gap-1.5">
                <PhoneIcon size={16} className="text-accent" />
                <span className="text-text-primary">{nickname(selectedDevice.udid) ?? selectedDevice.name}</span>
              </span>
              <span className="flex items-center gap-1.5 min-w-0">
                <FolderIcon size={16} className="text-text-tertiary" />
                <span className="truncate" data-backup-dest>{place?.folder}</span>
              </span>
              {(useEncryption || existingPassword) && (
                <span className="flex items-center gap-1.5">
                  <LockIcon size={16} className="text-text-tertiary" />
                  Encrypted
                </span>
              )}
            </div>
          )}

          {/* Progress */}
          {status === 'running' && progress && (
            <div className="mb-6 p-4 rounded-lg bg-accent-wash/50 border border-accent-line">
              <div className="flex items-center gap-3 mb-2">
                {/* The getting ready checklist has its own spinner, on the step in progress */}
                {!gettingReady && <div className="w-4 h-4 border-2 border-accent-line border-t-accent rounded-full animate-spin flex-shrink-0" />}
                <div className="flex-1">
                  <p className="text-sm font-medium text-gray-900">{gettingReady ? PHASE_LABELS.preparing : PHASE_LABELS[progress.phase]}</p>
                  {!!progress.bytes_done && (
                    <p className="text-xs text-gray-500">{formatCopied(progress.bytes_done)}</p>
                  )}
                  {progress.files_total > 0 && (
                    <p className="text-xs text-gray-500">{progress.files_done.toLocaleString()} / {progress.files_total.toLocaleString()} files</p>
                  )}
                </div>
                {waitingStep
                  ? <span className="text-sm tabular-nums text-text-tertiary" data-step-clock>{formatClock(now - stepStart)}</span>
                  : <span className="text-sm font-medium text-accent">{progress.percent}%</span>}
              </div>
              {gettingReady ? (
                <div className="mt-3">
                  <GettingReady
                    steps={progress.steps ?? []}
                    passcodeEntered={progress.phase === 'preparing'}
                    elapsed={now - stepStart}
                  />
                </div>
              ) : (
                <>
                  <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full bg-accent rounded-full transition-all duration-500 ${waitingStep ? 'animate-pulse' : ''}`}
                      style={{ width: `${Math.max(2, progress.percent)}%` }}
                    />
                  </div>
                  {/* Nothing has arrived for a while: takes the hint's place. It can't tell why, so it doesn't say it failed. */}
                  {quiet !== null ? (
                    <p className="text-sm text-gray-700 mt-2" role="status" data-backup-quiet>
                      Nothing new has arrived from your iPhone for {formatQuiet(quiet)}. The backup may still carry on by itself.
                      Check that your iPhone is on, unlocked and still plugged in. Unplugging it ends this try, and you'd have to start the backup again.
                    </p>
                  ) : (
                    <p className="text-xs text-text-tertiary mt-2">{phaseHint(progress.phase)}</p>
                  )}
                </>
              )}
            </div>
          )}

          {/* Charles's story while the backup copies (not while the iPhone waits for its passcode) */}
          {status === 'running' && (progress?.phase === 'backing_up' || progress?.phase === 'finalizing') && (
            <BackupStory />
          )}

          {/* Success */}
          {status === 'success' && (
            <div className="mb-6">
              <div className="p-4 rounded-lg bg-green-50 border border-green-200 flex items-start gap-3">
                <svg className="text-green-500 flex-shrink-0 mt-0.5" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                <div>
                  <p className="text-sm font-medium text-gray-900" title={backupPath ?? undefined}>Backup saved in {folderName(place?.folder ?? '')}</p>
                  {/* Kept short: the paths are in the title tooltips. */}
                  {earlierBackup && (
                    <p className="text-xs text-gray-500 mt-0.5" title={earlierBackup} data-earlier-backup>
                      {incremental ? 'Only what changed was copied. ' : ''}Your last backup is still there too.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex gap-3">
            {status === 'success' && backupPath && (
              <button
                onClick={() => openBackup(backedUpUdid, backupPath, existingPasswordUsed)}
                disabled={opening}
                className="px-5 py-2.5 bg-accent text-white rounded-lg text-sm font-medium hover:bg-accent-hover transition-colors disabled:opacity-50"
              >
                {opening ? 'Opening…' : 'Open the new backup'}
              </button>
            )}
          </div>
        </div>
      </div>
      {(status === 'idle' || status === 'error') && (
        <StartBar
          next={next} mayNotFit={!!roomWarning(place?.freeBytes, selectedDevice?.used_bytes)}
          retry={status === 'error'} onStart={handleStartBackup}
        />
      )}
    </div>
  );
}
