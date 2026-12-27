import { useCallback, useEffect, useRef, useState } from 'react';
import { sidecarCall } from '../lib/ipc';
import {
  LOOK_EVERY_MS, LOOK_EVERY_WITHOUT_SERVICE_MS, markNotAnswering, noIphoneHelpAfter, pluggedIn, searchAgainAfter, searchFailedMessage,
  type Connected, type DeviceInfo, type LastSearch,
} from '../lib/deviceSearch';

// backup.pair_device: 'locked' also covers the iPhone asking for its passcode after Trust.
// 'not_answering' comes with a message: the iPhone stopped answering partway.
export type PairState = 'trusted' | 'waiting' | 'locked' | 'denied' | 'not_answering';

const NOTHING: Connected = { service: true, connected: [] };

/**
 * The iPhones plugged in, kept up to date by itself: there's no Refresh. Every second it looks at
 * what's on the cable (backup.connected_devices, which asks the iPhones nothing), and searches
 * (backup.list_devices) when that changes, or again after a while when the last search didn't
 * settle it (searchAgainAfter). An iPhone that doesn't trust this computer is asked to, until it
 * does. `paused` while a backup or an install has the engine, which does one thing at a time.
 */
export function useIphones(paused: boolean) {
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** The first search has come back, so "no iPhone" is known rather than not looked at yet. */
  const [looked, setLooked] = useState(false);

  const last = useRef<(LastSearch & { at: number }) | null>(null);
  const latestLook = useRef<Connected>(NOTHING);
  const searching = useRef(false);
  const searchOnceMore = useRef(false);

  // `quiet`: made by itself with nothing changed, so it's left out of the activity log (electron/main.ts).
  const search = useCallback(async (quiet = false) => {
    if (searching.current) {
      searchOnceMore.current = true;
      return;
    }
    searching.current = true;
    try {
      do {
        searchOnceMore.current = false;
        const connected = latestLook.current;
        let found: DeviceInfo[] = [];
        let failed: string | null = null;
        try {
          found = (await sidecarCall<{ devices: DeviceInfo[] }>('backup.list_devices', quiet ? { quiet: true } : {})).devices;
        } catch (err: any) {
          failed = searchFailedMessage(err.message || 'Failed to detect devices');
        }
        last.current = { devices: found, error: failed, connected, at: Date.now() };
        setDevices(found);
        setError(failed);
        setLooked(true);
      } while (searchOnceMore.current);
    } finally {
      searching.current = false;
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const look = async () => {
      let now: Connected;
      try {
        now = await sidecarCall<Connected>('backup.connected_devices', {});
      } catch {
        now = { service: false, connected: [] }; // the search says what's wrong
      }
      if (cancelled) return;
      latestLook.current = now;
      const before = last.current;
      if (!before || pluggedIn(now) !== pluggedIn(before.connected)) {
        await search();
      } else {
        const wait = searchAgainAfter(before);
        if (wait !== null && Date.now() - before.at >= wait) await search(true);
      }
      if (!cancelled) timer = setTimeout(look, now.service ? LOOK_EVERY_MS : LOOK_EVERY_WITHOUT_SERVICE_MS);
    };
    look();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paused, search]);

  // An iPhone that doesn't trust this computer yet: ask it, then check back every couple
  // of seconds. The engine resends the same request each time, so the iPhone asks once.
  const untrusted = devices.find((d) => d.trusted === false);
  const [pairState, setPairState] = useState<PairState>('waiting');
  useEffect(() => {
    if (!untrusted || paused) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setPairState('waiting');
    const ask = async () => {
      try {
        const { state, message } = await sidecarCall<{ state: PairState; message?: string }>(
          'backup.pair_device', { udid: untrusted.udid });
        if (cancelled) return;
        if (state === 'trusted') {
          search();
          return;
        }
        if (state === 'not_answering') {
          // Stop asking: each try would hold up the app for a few seconds. It's shown as not
          // answering, with what to do, and a search asks it again after a while.
          const marked = (current: DeviceInfo[]) => markNotAnswering(current, untrusted.udid, message);
          if (last.current) last.current = { ...last.current, devices: marked(last.current.devices), at: Date.now() };
          setDevices(marked);
          return;
        }
        setPairState(state);
        // Denied: the iPhone asks again once it's plugged back in, which the look above notices.
        if (state !== 'denied') timer = setTimeout(ask, 2000);
      } catch (err: any) {
        if (!cancelled) setError(err.message || "Couldn't ask your iPhone to trust this computer");
      }
    };
    ask();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [devices, search, paused]);

  // No iPhone for a while though the search works: time for steps to try. An iPhone, an error or a
  // backup starts the wait again.
  const helpAfter = noIphoneHelpAfter({ devices, error, looked });
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    setWaitedLong(false);
    if (helpAfter === null || paused) return;
    const timer = setTimeout(() => setWaitedLong(true), helpAfter);
    return () => clearTimeout(timer);
  }, [helpAfter, paused]);

  return { devices, error, looked, needsHelp: helpAfter !== null && waitedLong, search, untrusted, pairState };
}
