/**
 * The iPhone search on Back up my iPhone (backup.list_devices, python/device_backup.py) and
 * how its results read on screen (src/components/backup/BackupFlow.tsx).
 */
import { partMissing } from './engineMissing';

/** One iPhone or iPad the search found. */
export interface DeviceInfo {
  udid: string;
  name: string;
  ios_version: string;
  // Always 'usb': the search lists iPhones plugged in with a cable, as backups don't go over
  // Wi-Fi (_on_wifi in python/device_backup.py).
  connection_type: 'usb';
  // false until the iPhone trusts this computer (backup.pair_device); null when unknown
  trusted?: boolean | null;
  // true when the iPhone already has a backup password (Encrypt local backup): every backup
  // is encrypted with it, and the app can't set a new one (OE-68). null when unknown.
  encrypts_backups?: boolean | null;
  // How much the iPhone holds, apps included, to say when the drive has less room; null when unknown.
  used_bytes?: number | null;
  // false when the iPhone is connected but didn't answer the search in time (OE-37, OE-8,
  // OE-31); `message` then says what to do. Its name and iOS version may be unknown.
  answering?: boolean;
  message?: string;
}

/** The line under a device's name: "iOS 18.1 · USB", and what it's waiting for, if anything. */
export function deviceDetail(device: DeviceInfo): string {
  const parts: string[] = [];
  if (device.ios_version) parts.push(`iOS ${device.ios_version}`);
  parts.push('USB');
  if (device.answering === false) parts.push('Not answering');
  else if (device.trusted === false) parts.push('Waiting for you to trust this computer');
  return parts.join(' · ');
}

/** Whether a device can be backed up now: it answered the search and trusts this computer. */
export function canBackUp(device: DeviceInfo | null | undefined): boolean {
  return !!device && device.answering !== false && device.trusted !== false;
}

/** What to do about the devices that didn't answer, each piece of advice once. */
export function notAnsweringMessages(devices: DeviceInfo[]): string[] {
  const messages = devices.filter(d => d.answering === false).map(d => d.message || NOT_ANSWERING);
  return [...new Set(messages)];
}

/**
 * The device list once an iPhone that was asked to trust this computer stopped answering
 * (backup.pair_device's "not_answering"): listed as not answering, with the engine's `message`
 * saying what to do, as if it hadn't answered the search. The next search asks it again.
 */
export function markNotAnswering(devices: DeviceInfo[], udid: string, message?: string): DeviceInfo[] {
  return devices.map(d => d.udid === udid
    ? { ...d, trusted: null, encrypts_backups: null, answering: false, message: message || NOT_ANSWERING }
    : d);
}

// For a device that didn't answer but came without the engine's own words.
const NOT_ANSWERING =
  "Your iPhone is connected but isn't answering. Unplug it, unlock it, then plug it back in.";

/**
 * Shown when the app stopped waiting for the search (electron/main.ts's limit), so the engine
 * may still be stuck on it, and the app's other requests wait behind it: hence reopening.
 * Before the engine had limits of its own, one silent iPhone did this after 5 minutes (OE-37).
 */
export const SEARCH_TIMED_OUT =
  "OpenExtract couldn't finish looking for your iPhone because something it asked didn't answer. "
  + 'Unplug your iPhone, quit OpenExtract and open it again, then unlock the iPhone and plug it back in. '
  + "If it still can't find it, restart your iPhone and your computer.";

/**
 * Shown when the engine has stopped, so nothing can look for iPhones until the app is reopened
 * (electron/sidecar.ts doesn't start it again by itself).
 */
export const SEARCH_STOPPED =
  "Something went wrong in OpenExtract, so it can't look for your iPhone any more. "
  + 'Quit OpenExtract and open it again, then plug your iPhone in.';

/** The words to show when the search itself failed, from the failed call's message. */
export function searchFailedMessage(error: string): string {
  if (/^Sidecar call timed out/i.test(error)) return SEARCH_TIMED_OUT;
  if (/sidecar is not running|sidecar exited/i.test(error)) return SEARCH_STOPPED;
  return error;
}

/** backup.connected_devices: what's on the cable now, without asking the iPhones anything. */
export interface Connected {
  /** false when the part of the system that talks to iPhones can't be reached. */
  service: boolean;
  /** `attach` is new each time an iPhone is plugged in. */
  connected: { udid: string; attach: number }[];
}

/** How often the screen looks at what's plugged in, and how often while nothing can be reached. */
export const LOOK_EVERY_MS = 1000;
export const LOOK_EVERY_WITHOUT_SERVICE_MS = 3000;

/** One look as text, to tell when something was plugged in, unlocked or unplugged since. */
export function pluggedIn(now: Connected): string {
  if (!now.service) return 'no service';
  return now.connected.map(c => `${c.udid}#${c.attach}`).sort().join(',');
}

/** What the last search (backup.list_devices) came back with. */
export interface LastSearch {
  devices: DeviceInfo[];
  error: string | null;
  /** The look it was made after. */
  connected: Connected;
}

/**
 * How long after a search to make another by itself though nothing was plugged in or out, or null
 * for never. A search asks each iPhone, and one that doesn't answer holds it up for 10 seconds, so
 * the searches that may wait on one are further apart.
 */
export function searchAgainAfter({ devices, error, connected }: LastSearch): number | null {
  // The engine may still be stuck on the last one, or has stopped: only reopening the app helps, as
  // the message says.
  if (error === SEARCH_TIMED_OUT || error === SEARCH_STOPPED || (error && partMissing(error))) return null;
  // Apple Devices not installed yet, or its service not answering: carry on once that changes.
  if (error) return 10_000;
  if (devices.some(d => d.answering === false)) return 15_000;
  // Just plugged in: listed as connected a moment before it answers.
  if (devices.length < new Set(connected.connected.map(c => c.udid)).size) return 2000;
  // Trusted, but it didn't say whether it has a backup password, as while it's still starting up.
  if (devices.some(d => d.trusted && d.encrypts_backups == null)) return 5000;
  // Nor how much it holds, as when it was just plugged back in: the room warning needs that. One that
  // never says costs a couple of seconds each time, so not often.
  if (devices.some(d => d.trusted && d.used_bytes == null)) return 15_000;
  return null;
}

/**
 * How long Back up my iPhone waits, once it has looked and found no iPhone, before it gives steps to
 * try. One that works shows up within a second or two of being plugged in and unlocked, so this is
 * the time to find a cable, plug in and unlock. Much sooner and the steps would show to people who are
 * still doing that; much later and those with a cable that only charges would have given up (OE-360).
 */
export const NO_IPHONE_HELP_AFTER_MS = 25_000;

/**
 * How long until the steps show, or null when they'd be wrong: an iPhone is there (even one that
 * isn't answering or trusted, which has its own words), the search failed (so does that), or the
 * first search isn't back yet.
 */
export function noIphoneHelpAfter({ devices, error, looked }: {
  devices: DeviceInfo[]; error: string | null; looked: boolean;
}): number | null {
  return looked && !error && devices.length === 0 ? NO_IPHONE_HELP_AFTER_MS : null;
}

/**
 * What to try when the computer itself doesn't see the iPhone, the likeliest and easiest first.
 * `platform` is Node's: on Linux there's no app of Apple's to check in.
 */
export function noIphoneSteps(platform?: string): string[] {
  const check = platform === 'win32' ? ['Open the Apple Devices app and see if your iPhone shows there.']
    : platform === 'darwin' ? ['Open Finder and see if your iPhone shows in the sidebar, under Locations.']
    : [];
  return [
    'Unlock your iPhone. If it asks about this computer, tap Trust and enter your passcode.',
    'Try another cable. Some cables only charge.',
    'Plug it straight into the computer, not into a hub, dock or keyboard.',
    ...check,
    `${check.length ? 'Not there either?' : 'Still nothing?'} Restart your iPhone and this computer, then plug it in again.`,
  ];
}
