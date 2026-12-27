import { useEffect, useRef, useState, type ReactNode } from 'react';
import { sidecarCall } from '../../lib/ipc';
import { deviceDetail, canBackUp, noIphoneSteps, notAnsweringMessages, type DeviceInfo } from '../../lib/deviceSearch';
import { awayNote, folderName, gigabytes, roomWarning, type BackupPlace } from '../../lib/backupSetup';
import { nameBesideNickname } from '../../lib/nicknames';
import type { PairState } from '../../hooks/useIphones';
import { CheckIcon, FolderIcon, LockIcon, PhoneIcon } from '../shared/Icons';
import { ReportProblemButton } from '../shared/Feedback';

/**
 * Back up my iPhone before it starts: one large card each for the iPhone, where the backup goes
 * and encryption, on one screen. The iPhone shows up by itself, the folder is filled in and
 * encryption is off, so for most people the only thing to do is press Start Backup.
 */

// How the engine's error starts when usbmuxd can't be reached (python/device_backup.py). On
// Windows that means Apple Devices isn't installed.
export const DEVICE_SERVICE_PREFIX = 'DEVICE_SERVICE_REQUIRED: ';
const APPLE_DEVICES_STORE_URL = 'ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K';
const SLOW_INSTALL_MS = 60_000;

const BIG_BUTTON = 'hearth-primary-btn !text-base !px-6 !py-3 !text-white';
const BIG_GHOST_BUTTON = 'hearth-ghost-btn !text-[16px] !px-5 !py-2.5';

export function Spinner({ size = 18 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-block border-2 border-accent-line border-t-accent rounded-full animate-spin flex-shrink-0"
      style={{ width: size, height: size }}
    />
  );
}

/** One of the three: a large icon, which gets a tick once there's nothing left to do on it. */
function SetupCard({ icon: Icon, title, done, name, children, action }: {
  icon: typeof PhoneIcon; title: ReactNode; done: boolean; name: string; children?: ReactNode; action?: ReactNode;
}) {
  return (
    <section className="hearth-card p-6 flex items-start gap-5" data-setup={name} data-done={done || undefined}>
      <span className="relative w-16 h-16 rounded-2xl bg-accent-wash flex items-center justify-center flex-shrink-0">
        <Icon size={34} className="text-accent" />
        {done && (
          <span className="absolute -right-1.5 -bottom-1.5 w-7 h-7 rounded-full bg-accent text-white flex items-center justify-center border-2 border-surface" aria-label="Ready">
            <CheckIcon size={16} />
          </span>
        )}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <h2 className="text-[21px] leading-7 font-semibold text-text-primary min-w-0 break-words">{title}</h2>
          {action}
        </div>
        {children}
      </div>
    </section>
  );
}

const Line = ({ children }: { children: ReactNode }) => <p className="text-[16px] leading-6 text-text-secondary mt-1 max-w-prose">{children}</p>;

/** Shown while there's something to wait for, so the card never looks finished or stuck. */
function Waiting({ children }: { children: ReactNode }) {
  return <p className="mt-3 flex items-center gap-2.5 text-[16px] text-text-primary" role="status"><Spinner />{children}</p>;
}

/**
 * Instead of an iPhone when the system can't talk to one yet. On Windows that means Apple Devices
 * isn't installed, and the engine can install it (backup.install_device_support), which tries
 * several times before it says it couldn't. The Microsoft Store's page is the other way, and
 * either way the screen carries on by itself once it's there.
 */
export function DeviceServiceCard({ message, installing, onInstalling, onInstalled }: {
  message: string; installing: boolean; onInstalling: (on: boolean) => void; onInstalled: () => void;
}) {
  const windows = window.openextract?.platform === 'win32';
  const [installError, setInstallError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!installing) return;
    const timer = setTimeout(() => setSlow(true), SLOW_INSTALL_MS);
    return () => clearTimeout(timer);
  }, [installing]);
  const openStore = () => window.openextract.openExternal(APPLE_DEVICES_STORE_URL);

  const install = async () => {
    onInstalling(true);
    setInstallError(null);
    try {
      await sidecarCall('backup.install_device_support', {});
      onInstalled();
    } catch (err: any) {
      setInstallError(err.message || "Apple Devices couldn't be installed");
    } finally {
      onInstalling(false);
    }
  };

  if (!windows) {
    return (
      <SetupCard name="phone" icon={PhoneIcon} title="Can't reach your iPhone" done={false}>
        <Line>{message.slice(DEVICE_SERVICE_PREFIX.length)}</Line>
      </SetupCard>
    );
  }
  return (
    <SetupCard name="phone" icon={PhoneIcon} title="Install Apple Devices first" done={false}>
      <Line>
        Windows needs Apple Devices, Apple&apos;s free app, to talk to an iPhone. OpenExtract can install it for you
        from the Microsoft Store.
      </Line>
      {installing ? (
        <Waiting>
          {slow ? 'Still installing. This can take a few minutes.' : 'Installing Apple Devices… This usually takes about a minute.'}
        </Waiting>
      ) : (
        <button onClick={install} className={`${BIG_BUTTON} mt-4`}>{installError ? 'Try again' : 'Install Apple Devices'}</button>
      )}
      {installError && !installing && (
        <div className="mt-3 text-sm text-red-600" role="alert">
          {installError}
          <div className="flex gap-4 mt-1.5">
            <button onClick={openStore} className="text-accent hover:underline">Open the Microsoft Store</button>
            <ReportProblemButton error={installError} area="create_backup" />
          </div>
        </div>
      )}
      {!installError && !installing && (
        <p className="text-xs text-text-tertiary mt-3">
          Installing it means you accept the Microsoft Store and Apple terms. Rather do it yourself?{' '}
          <button onClick={openStore} className="text-accent hover:underline">Open it in the Microsoft Store</button>.
        </p>
      )}
    </SetupCard>
  );
}

export function PhoneCard({ devices, selected, onSelect, looked, needsHelp, error, untrusted, pairState, nickname }: {
  devices: DeviceInfo[]; selected: DeviceInfo | null; onSelect: (device: DeviceInfo) => void;
  looked: boolean;
  /** No iPhone has shown up for a while, so say what to try (useIphones). */
  needsHelp: boolean;
  error: string | null; untrusted: DeviceInfo | undefined; pairState: PairState;
  nickname: (udid: string) => string | undefined;
}) {
  if (error) {
    return (
      <SetupCard name="phone" icon={PhoneIcon} title="Couldn't look for your iPhone" done={false}>
        <p className="mt-1 text-[16px] leading-6 text-red-600" role="alert">{error}</p>
        <ReportProblemButton error={error} area="create_backup" className="mt-2" />
      </SetupCard>
    );
  }
  if (devices.length === 0) {
    return (
      <SetupCard name="phone" icon={PhoneIcon} title="Connect your iPhone" done={false}>
        <Line>Plug it into this computer with its cable, then unlock it.</Line>
        <Waiting>{looked ? 'Waiting for your iPhone. It shows up here by itself.' : 'Looking for your iPhone…'}</Waiting>
        {needsHelp && (
          <div className="mt-4 text-[16px] leading-6 text-text-secondary max-w-prose" role="status" data-no-iphone-help>
            <p className="font-semibold text-text-primary">Not showing up? Try these in order:</p>
            <ol className="mt-1.5 list-decimal pl-6 grid gap-1.5">
              {noIphoneSteps(window.openextract?.platform).map(step => <li key={step}>{step}</li>)}
            </ol>
          </div>
        )}
      </SetupCard>
    );
  }

  const name = (d: DeviceInfo) => nickname(d.udid) ?? d.name;
  const detail = (d: DeviceInfo) => [
    nameBesideNickname(nickname(d.udid), d.name), deviceDetail(d), d.used_bytes ? `${gigabytes(d.used_bytes)} used` : '',
  ].filter(Boolean).join(' · ');
  const [only] = devices;
  const one = devices.length === 1;
  return (
    <SetupCard
      name="phone"
      icon={PhoneIcon}
      title={one ? name(only) : 'Which iPhone?'}
      done={!!selected && canBackUp(selected)}
    >
      {one ? <Line>{detail(only)}</Line> : (
        <div role="radiogroup" aria-label="Which iPhone" className="mt-3 grid gap-2.5">
          {devices.map(d => (
            <Choice key={d.udid} picked={selected?.udid === d.udid} disabled={!canBackUp(d)} onPick={() => onSelect(d)} title={name(d)}>
              {detail(d)}
            </Choice>
          ))}
        </div>
      )}
      {notAnsweringMessages(devices).map(message => (
        <p key={message} className="mt-3 text-[16px] leading-6 text-text-primary" role="status">{message}</p>
      ))}
      {untrusted && (pairState === 'denied' ? (
        <p className="mt-3 text-[16px] leading-6 text-text-primary" role="status">
          Your iPhone didn&apos;t trust this computer. Unplug it, plug it back in, and tap <strong>Trust</strong> when it asks.
        </p>
      ) : (
        <Waiting>
          <span>
            {pairState === 'locked'
              ? <>Unlock your iPhone. When it asks <strong>Trust This Computer?</strong>, tap Trust and enter your passcode.</>
              : <>On your iPhone, tap <strong>Trust</strong>, then enter your passcode.</>}
          </span>
        </Waiting>
      ))}
    </SetupCard>
  );
}

export function PlaceCard({ place, synced, usedBytes, onChange }: {
  place: BackupPlace | null;
  /** "OneDrive" etc. when the folder is synced to one, which a backup doesn't suit (OE-212). */
  synced: string | null;
  usedBytes: number | null | undefined;
  onChange: () => void;
}) {
  const warning = roomWarning(place?.freeBytes, usedBytes);
  const away = awayNote(place?.away);
  return (
    <SetupCard
      name="place"
      icon={FolderIcon}
      title={place ? <>Save it in {folderName(place.folder)}</> : 'Where to save it'}
      done={!!place && !synced && !warning}
      action={<button onClick={onChange} className={BIG_GHOST_BUTTON}>{place ? 'Change…' : 'Choose…'}</button>}
    >
      {place && (
        <Line>
          <span className="break-all" data-backup-folder>{place.folder}</span>
          {place.freeBytes != null && <span className="whitespace-nowrap"> · {gigabytes(place.freeBytes)} free</span>}
        </Line>
      )}
      {away && <p className="mt-2 text-sm text-text-secondary max-w-prose" data-away>{away}</p>}
      {warning && <Warning>{warning}</Warning>}
      {synced && (
        // A warning, not a block: a synced folder on a big enough drive can work, and the
        // folder name alone can be wrong. The space error says it again (electron/main.ts).
        <Warning title={`This folder is in ${synced}`}>
          A backup here still takes up space on this computer&apos;s own drive: the space in your {synced} account
          doesn&apos;t count. {synced} also uploads each file while the backup is being saved, which can make the
          backup fail. Choose a folder that isn&apos;t in {synced}, such as one on an external drive.
        </Warning>
      )}
    </SetupCard>
  );
}

function Warning({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div role="status" className="mt-3 px-4 py-3 rounded-lg border border-amber-200 bg-amber-50 text-sm text-amber-800 max-w-prose">
      {title && <p className="font-medium text-amber-900 mb-0.5">{title}</p>}
      <p>{children}</p>
    </div>
  );
}

function Choice({ picked, disabled, onPick, title, children }: {
  picked: boolean; disabled?: boolean; onPick: () => void; title: string; children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      disabled={disabled}
      onClick={onPick}
      className={`w-full text-left px-4 py-3.5 rounded-xl border-2 flex items-start gap-3 transition-colors disabled:opacity-60 ${
        picked ? 'border-accent bg-accent-wash/50' : 'border-rule hover:border-border-strong'
      }`}
    >
      <span className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${picked ? 'border-accent' : 'border-border-strong'}`} aria-hidden>
        {picked && <span className="w-2.5 h-2.5 rounded-full bg-accent" />}
      </span>
      <span className="min-w-0">
        <span className="block text-[16px] font-semibold text-text-primary break-words">{title}</span>
        <span className="block text-sm text-text-secondary">{children}</span>
      </span>
    </button>
  );
}

// When the iPhone already has a backup password (OE-68).
const EXISTING_PASSWORD_NOTE =
  "It was set earlier in Finder, iTunes or OpenExtract. Your iPhone encrypts every backup with it, so this backup uses it too, and you'll need it to open the backup.";
const FORGOT_PASSWORD_NOTE =
  "Can't remember it? On the iPhone, Settings > General > Transfer or Reset iPhone > Reset > Reset All Settings removes it. That keeps your data but resets settings such as Wi-Fi passwords and wallpaper.";

export function PasswordCard({ existing, encrypt, onEncrypt, password, onPassword }: {
  /** The iPhone already has a backup password, so the backup uses it, asked to encrypt or not. */
  existing: boolean;
  encrypt: boolean;
  onEncrypt: (on: boolean) => void;
  password: string;
  onPassword: (password: string) => void;
}) {
  const [show, setShow] = useState(false);
  // The password box opens at the bottom of the screen, often under the bar with Start Backup.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (encrypt) box.current?.scrollIntoView({ block: 'end' }); }, [encrypt]);
  if (existing) {
    return (
      <SetupCard name="password" icon={LockIcon} title="This iPhone already has a backup password" done>
        <div data-existing-password>
          <Line>{EXISTING_PASSWORD_NOTE}</Line>
          <p className="text-sm text-text-tertiary mt-2 max-w-prose">{FORGOT_PASSWORD_NOTE}</p>
        </div>
      </SetupCard>
    );
  }
  return (
    <SetupCard name="password" icon={LockIcon} title="Protect it with a password?" done={!encrypt || password !== ''}>
      <div role="radiogroup" aria-label="Encryption" className="mt-3 grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))' }}>
        <Choice picked={!encrypt} onPick={() => onEncrypt(false)} title="No password">
          Messages, photos, contacts, notes, voicemail, WhatsApp and more.
        </Choice>
        <Choice picked={encrypt} onPick={() => onEncrypt(true)} title="Encrypt backup">
          All of that, plus call history, web history, Health and saved passwords.
        </Choice>
      </div>
      {encrypt && (
        <div ref={box} className="mt-4 max-w-md scroll-mb-12">
          <div className="relative">
            <input
              type={show ? 'text' : 'password'}
              value={password}
              onChange={e => onPassword(e.target.value)}
              placeholder="Set a backup password"
              aria-label="Backup password"
              autoFocus
              className="w-full pl-4 pr-16 py-3 bg-white text-[16px] rounded-xl border-2 border-rule focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => setShow(!show)}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-sm text-accent hover:underline"
            >
              {show ? 'Hide' : 'Show'}
            </button>
          </div>
          <p className="text-sm text-text-secondary mt-2">
            Write it down: without it nobody can open the backup, and it can&apos;t be looked up. Your iPhone keeps it
            and uses it for every backup from now on.
          </p>
        </div>
      )}
    </SetupCard>
  );
}

/** Along the bottom, always in view: the one button, and what's still to do before it works. */
export function StartBar({ next, mayNotFit, retry, onStart }: {
  next: string | null;
  /** The drive has less room than the iPhone holds: it can start, but isn't "all set". */
  mayNotFit: boolean;
  /** The last try failed. */
  retry: boolean;
  onStart: () => void;
}) {
  return (
    // data-start-bar: corner notices wait while this is on screen (.notice-stack in index.css).
    <div data-start-bar className="flex-shrink-0 border-t border-rule bg-surface px-8 py-4">
      <div className="max-w-[880px] mx-auto flex items-center justify-end gap-5 flex-wrap">
        <p className="text-[16px] text-text-secondary" role="status" data-next-step>{next ?? (mayNotFit ? 'The backup may not fit.' : retry ? '' : "You're all set.")}</p>
        <button onClick={onStart} disabled={next !== null} className="hearth-primary-btn !text-lg !px-9 !py-3.5 !font-semibold">
          {retry ? 'Retry' : 'Start Backup'}
        </button>
      </div>
    </div>
  );
}
