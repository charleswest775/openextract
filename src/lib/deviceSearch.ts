/**
 * The iPhone search on Back up my iPhone (backup.list_devices, python/device_backup.py) and
 * how its results read on screen (src/components/backup/BackupFlow.tsx).
 */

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
 * saying what to do, as if it hadn't answered the search. Refresh asks it again.
 */
export function markNotAnswering(devices: DeviceInfo[], udid: string, message?: string): DeviceInfo[] {
  return devices.map(d => d.udid === udid
    ? { ...d, trusted: null, encrypts_backups: null, answering: false, message: message || NOT_ANSWERING }
    : d);
}

// For a device that didn't answer but came without the engine's own words.
const NOT_ANSWERING =
  "Your iPhone is connected but isn't answering. Unplug it, unlock it, plug it back in, then click Refresh.";

/**
 * Shown when the app stopped waiting for the search (electron/main.ts's limit), so the engine
 * may still be stuck on it, and the app's other requests wait behind it: hence reopening.
 * Before the engine had limits of its own, one silent iPhone did this after 5 minutes (OE-37).
 */
export const SEARCH_TIMED_OUT =
  "OpenExtract couldn't finish looking for your iPhone because something it asked didn't answer. "
  + 'Unplug your iPhone, quit OpenExtract and open it again, then unlock the iPhone, plug it back in and click Refresh. '
  + "If it still can't find it, restart your iPhone and your computer.";

/** The words to show when the search itself failed, from the failed call's message. */
export function searchFailedMessage(error: string): string {
  if (/^Sidecar call timed out/i.test(error)) return SEARCH_TIMED_OUT;
  return error;
}

/**
 * What the empty device list says. The first time, just connect and unlock. From the second
 * empty search in a row, the computer itself isn't reporting the iPhone, so Refresh alone won't
 * help: the steps cover what usually stops it (autopilot item 79): a cable that only charges, a hub,
 * an unanswered Trust prompt, and the system's own device service (Apple Devices on Windows,
 * Finder on a Mac) not seeing it until a restart.
 */
export function noDevicesHelp(emptySearches: number, platform?: string): { hint: string; steps: string[] } {
  const hint = 'Connect your iPhone via USB and unlock it, then click Refresh.';
  if (emptySearches < 2) return { hint, steps: [] };
  const check = platform === 'darwin'
    ? 'Check that your iPhone shows in Finder, under Locations. If it doesn\'t show there either, restart your Mac and the iPhone.'
    : platform === 'win32'
      ? 'Open Apple Devices. If it doesn\'t show your iPhone either, restart the PC and the iPhone.'
      : 'If it still isn\'t found, restart your computer and the iPhone.';
  return {
    hint: 'Your computer still isn\'t reporting an iPhone. Try these, then click Refresh:',
    steps: [
      'Use a different cable if you have one: some cables only charge.',
      'Plug the iPhone straight into the computer, not through a hub, dock or keyboard.',
      'Unlock the iPhone. If it asks Trust This Computer?, tap Trust and enter your passcode.',
      check,
    ],
  };
}

/**
 * How many searches in a row found nothing, after one more search: `found` is how many devices
 * it listed, or null when the search itself failed (that has its own message).
 */
export function countEmptySearches(before: number, found: number | null): number {
  return found === 0 ? before + 1 : 0;
}
