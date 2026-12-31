export type AppState = 'first_visit' | 'returned_no_data' | 'has_data';

/** A backup the app remembers. Several can be of one iPhone, each in a folder of its own (electron/recentBackups.ts). */
export interface RecentSession {
  /** The iPhone's ID, not the backup's: see sessionKey in foundBackups.ts. */
  id: string;
  type: 'device' | 'case';
  name: string;
  subtitle: string;
  exportCount: number;
  lastOpened: string;
  sizeGB?: number;
  iosVersion?: string;
  caseLabel?: string;
  backupCount?: number;
  backupDir?: string;
  /** The backup stopped partway, as of the last time it was opened. */
  unfinished?: boolean;
}

export interface AppStateData {
  state: AppState;
  totalDevices: number;
  totalSizeGB: number;
  totalMessages: number;
  totalExports: number;
  sessions: RecentSession[];
  stats: { totalExports: number };
}
