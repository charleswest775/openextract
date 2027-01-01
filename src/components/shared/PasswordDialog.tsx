import { useState } from 'react';
import { FORGOT_ALSO, FORGOT_LEAD, FORGOT_STEPS, PASSWORD_HINT } from '../../lib/backupPassword';
import Dialog from './Dialog';
import { LockIcon } from './Icons';
import OrganicLoader from './OrganicLoader';

interface Props {
  deviceName?: string;
  // Said instead of PASSWORD_HINT.
  hint?: string;
  error?: string | null;
  loading?: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
  /** Opens Back up my iPhone, from the help for a forgotten password. */
  onBackUp?: () => void;
}

export default function PasswordDialog({ deviceName, hint, error, loading, onSubmit, onCancel, onBackUp }: Props) {
  const [password, setPassword] = useState('');
  const [forgot, setForgot] = useState(false);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <Dialog aria-label="Backup password" className="bg-base rounded-xl shadow-xl w-[480px] max-h-full overflow-y-auto p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-elevated flex items-center justify-center">
            <LockIcon className="text-text-secondary" size={20} />
          </div>
          <div>
            <div className="text-sm font-medium text-text-primary">This backup needs its password</div>
            {deviceName && (
              <div className="text-xs text-text-tertiary">{deviceName}</div>
            )}
          </div>
        </div>

        {!forgot && (
          <p className="text-sm text-text-secondary mb-4">
            {hint ?? PASSWORD_HINT}
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (password.trim()) onSubmit(password);
          }}
        >
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Backup password"
            autoFocus
            className="w-full px-3 py-2.5 border border-border-strong rounded-lg text-sm bg-base text-text-primary focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:text-text-tertiary"
          />

          {error && (
            <div role="alert" className="mt-2 text-sm text-apple-error">{error}</div>
          )}

          <button
            type="button"
            onClick={() => setForgot(!forgot)}
            aria-expanded={forgot}
            className="mt-3 text-sm text-accent hover:underline"
          >
            Can't remember it?
          </button>
          {forgot && (
            <div data-forgot-password className="mt-2 rounded-lg bg-elevated p-3 text-sm text-text-secondary">
              <p className="font-medium text-text-primary">{FORGOT_LEAD}</p>
              <ol className="list-decimal pl-5 my-2 space-y-1.5">
                {FORGOT_STEPS.map(step => <li key={step}>{step}</li>)}
              </ol>
              <p>{FORGOT_ALSO}</p>
              {onBackUp && (
                <button type="button" onClick={onBackUp} className="hearth-ghost-btn mt-3">
                  Back up my iPhone
                </button>
              )}
            </div>
          )}

          <div className="flex gap-2 mt-4">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 px-4 py-2.5 text-sm text-text-secondary bg-elevated rounded-lg hover:opacity-80 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!password.trim() || loading}
              className="flex-1 px-4 py-2.5 text-sm text-white bg-accent rounded-lg hover:bg-[var(--accent-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <OrganicLoader size={20} color="#fff" />
                  <span>Unlocking…</span>
                </>
              ) : (
                'Unlock'
              )}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
