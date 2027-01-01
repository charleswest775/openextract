import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { sidecarCall } from '../lib/ipc';
import type { BackupDays } from '../lib/pickDay';

const Days = createContext<BackupDays | null>(null);

/**
 * The years the open backup has anything from, read once for every screen's dates. Asked as soon as the main page has its
 * numbers (`ready`): it takes half a second on a phone of ten years, and until it's known the calendar offers every year
 * since the first iPhone, and began at a year with nothing in it.
 */
export function BackupDaysProvider({ udid, ready, children }: { udid: string; ready: boolean; children: ReactNode }) {
  const [days, setDays] = useState<BackupDays | null>(null);
  useEffect(() => { setDays(null); }, [udid]);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    sidecarCall<BackupDays>('get_backup_days', { udid }).then(d => { if (live) setDays(d); }).catch(() => {});
    return () => { live = false; };
  }, [udid, ready]);
  return <Days.Provider value={days}>{children}</Days.Provider>;
}

export const useBackupDays = (): BackupDays | null => useContext(Days);
