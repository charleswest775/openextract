import { useEffect, useState } from 'react';
import { NICKNAME_MAX, saveNickname } from '../../lib/nicknames';

interface Props {
  udid: string;
  /** The name the iPhone had when it was backed up. */
  ownName: string;
  nickname?: string;
  onClose: () => void;
}

/** Give an iPhone a nickname, change it, or empty it to go back to the iPhone's own name (OE-364). */
export default function NicknameDialog({ udid, ownName, nickname, onClose }: Props) {
  const [name, setName] = useState(nickname ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    setError(false);
    try {
      await saveNickname(udid, name);
      onClose();
    } catch (err) {
      console.error("Couldn't save the nickname:", err);
      setError(true);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="nickname-title"
        className="bg-base rounded-xl shadow-xl w-[400px] p-6"
      >
        <h2 id="nickname-title" className="text-sm font-medium text-text-primary mb-1">Nickname for this iPhone</h2>
        <p className="text-sm text-text-secondary mb-4 break-words">
          OpenExtract shows it instead of “{ownName}” for every backup of this iPhone. It's kept on
          this computer; the iPhone and its backups don't change.
        </p>
        <form onSubmit={e => { e.preventDefault(); if (!saving) void save(); }}>
          <input
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            maxLength={NICKNAME_MAX}
            placeholder={ownName}
            aria-label="Nickname"
            autoFocus
            className="w-full px-3 py-2.5 border border-border-strong rounded-lg text-sm bg-base text-text-primary focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:text-text-tertiary"
          />
          {nickname && (
            <p className="mt-2 text-xs text-text-tertiary">Leave it empty to use the iPhone's own name again.</p>
          )}
          {error && <p role="alert" className="mt-2 text-xs text-apple-error">The nickname couldn't be saved. Try again.</p>}
          <div className="flex gap-2 mt-4">
            <button type="button" onClick={onClose}
              className="flex-1 px-4 py-2.5 text-sm text-text-secondary bg-elevated rounded-lg hover:opacity-80 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={saving}
              className="flex-1 px-4 py-2.5 text-sm text-white bg-accent rounded-lg hover:bg-[var(--accent-hover)] transition-colors disabled:opacity-50">
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
