import type { BackupInfo } from '../../hooks/useBackup';
import { formatDate } from '../../lib/dates';
import { whenLine } from '../../lib/foundBackups';
import { useNicknames } from '../../hooks/useNicknames';
import { nameBesideNickname } from '../../lib/nicknames';
import { LockIcon } from './Icons';
import UnfinishedLabel from './UnfinishedLabel';

interface Props {
  folder: string;
  backups: BackupInfo[];
  onChoose: (backup: BackupInfo) => void;
  onCancel: () => void;
}

export default function BackupChooserDialog({ folder, backups, onChoose, onCancel }: Props) {
  const nickname = useNicknames();
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-chooser-title"
        className="bg-base rounded-xl shadow-xl w-[420px] max-h-[80vh] flex flex-col p-6"
      >
        <h2 id="backup-chooser-title" className="text-sm font-medium text-text-primary mb-1">Choose a backup</h2>
        <p className="text-xs text-text-tertiary mb-4 break-words">
          {backups.length} backups found in {folder}
        </p>

        <div className="flex-1 overflow-y-auto -mx-2">
          {backups.map((b) => (
            <button
              key={b.backup_dir}
              onClick={() => onChoose(b)}
              title={b.backup_dir}
              className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-elevated transition-colors flex items-center gap-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-text-primary truncate">{nickname(b.udid) ?? (b.device_name || b.udid)}</span>
                  {b.unfinished && <UnfinishedLabel />}
                </div>
                <div className="text-xs text-text-tertiary truncate">
                  {[nameBesideNickname(nickname(b.udid), b.device_name), b.product_version && `iOS ${b.product_version}`, b.unfinished ? whenLine(b, formatDate) : formatDate(b.last_backup)]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              {b.encrypted && <LockIcon className="text-text-tertiary flex-shrink-0" size={18} />}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="mt-4 px-4 py-2.5 text-sm text-text-secondary bg-elevated rounded-lg hover:opacity-80 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
