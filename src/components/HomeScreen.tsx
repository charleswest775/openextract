import { useState, useEffect } from 'react';
import type { AppStateData, RecentSession } from '../lib/appState';
import type { BackupInfo } from '../hooks/useBackup';
import { sidecarCall } from '../lib/ipc';
import { lookFailedMessage, notYetOpened, type FoundBackups } from '../lib/foundBackups';
import FirstVisitView from './home/FirstVisitView';
import ReturnedView from './home/ReturnedView';
import WorkspaceView from './home/WorkspaceView';
import FoundBackupList from './home/FoundBackupList';
import FullDiskAccessDialog from './shared/FullDiskAccessDialog';
import LoadingScreen from './shared/LoadingScreen';

interface Props {
  /** Changes when the list should be read again without the loading screen (a backup was removed from it). */
  reload?: number;
  onOpenBackup: (session: RecentSession) => void;
  onOpenFoundBackup: (backup: BackupInfo) => void;
  onCreateBackup: () => void;
  onBrowseForBackup: () => void;
}

export default function HomeScreen({ reload = 0, onOpenBackup, onOpenFoundBackup, onCreateBackup, onBrowseForBackup }: Props) {
  const [appState, setAppState] = useState<AppStateData | null>(null);
  const [loading, setLoading] = useState(true);
  const [found, setFound] = useState<FoundBackups | null>(null);
  // Why looking for backups failed (null when it didn't), and whether it's looking again.
  const [lookFailed, setLookFailed] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [askingAccess, setAskingAccess] = useState(false);

  useEffect(() => {
    findBackups();
  }, []);

  // The loading screen shows only until the first answer.
  useEffect(() => {
    loadState();
  }, [reload]);

  async function loadState() {
    try {
      const state = await window.openextract.getAppState();
      setAppState(state);
    } catch (err) {
      console.error('Failed to load app state:', err);
      // Default to first visit on error
      setAppState({
        state: 'first_visit',
        totalDevices: 0,
        totalSizeGB: 0,
        totalMessages: 0,
        totalExports: 0,
        sessions: [],
        stats: { totalExports: 0 },
      });
    } finally {
      setLoading(false);
    }
  }

  // Look in the folders Finder, iTunes and Apple Devices save backups to.
  // The welcome page waits for the answer (below). If it fails, say so and offer to look
  // again, rather than leaving out the list without a word (OE-27).
  async function findBackups() {
    setLooking(true);
    try {
      setFound(await sidecarCall<FoundBackups>('list_backups', {}));
      setLookFailed(null);
    } catch (err) {
      console.error('Failed to look for backups:', err);
      setLookFailed(lookFailedMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setLooking(false);
    }
  }

  // To someone who hasn't opened a backup, the page says by its list whether this computer has one, so it
  // waits until that's known: the answer takes as long as the engine does to start, and a backup that came
  // in later pushed the buttons down from under the pointer. They need the engine as well.
  const firstLook = appState?.state !== 'has_data' && !found && !lookFailed;
  if (loading || !appState || firstLook) {
    return <LoadingScreen />;
  }

  const firstVisit = appState.state === 'first_visit';
  const blockedFolder = window.openextract.platform === 'darwin' ? found?.permission_denied?.[0] : undefined;
  const foundList = (
    <FoundBackupList
      title={appState.state === 'has_data' ? 'Also on this computer' : 'Found on this computer'}
      backups={notYetOpened(found?.backups ?? [], appState.sessions)}
      onOpen={(b) => {
        if (firstVisit) window.openextract.setFirstLaunchCompleted();
        onOpenFoundBackup(b);
      }}
      // Someone who already has backups open is past needing the nudge.
      blockedFolder={appState.state === 'has_data' ? undefined : blockedFolder}
      onAllowAccess={() => setAskingAccess(true)}
      lookFailed={lookFailed ?? undefined}
      onLookAgain={findBackups}
      looking={looking}
    />
  );

  let view;
  switch (appState.state) {
    case 'first_visit':
      view = (
        <FirstVisitView
          found={foundList}
          onGetMyData={onCreateBackup}
          onBrowseForBackup={onBrowseForBackup}
          onFirstAction={() => window.openextract.setFirstLaunchCompleted()}
        />
      );
      break;
    case 'returned_no_data':
      view = (
        <ReturnedView
          found={foundList}
          onGetMyData={onCreateBackup}
          onBrowseForBackup={onBrowseForBackup}
        />
      );
      break;
    case 'has_data':
      view = (
        <WorkspaceView
          data={appState}
          found={foundList}
          onOpenSession={onOpenBackup}
          onSessionsChanged={loadState}
          onGetMoreData={onCreateBackup}
          onBrowseForBackup={onBrowseForBackup}
        />
      );
      break;
  }

  return (
    <>
      {view}
      {askingAccess && (
        <FullDiskAccessDialog blockedFolder={blockedFolder} onClose={() => setAskingAccess(false)} />
      )}
    </>
  );
}
