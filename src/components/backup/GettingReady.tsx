import { useEffect, useState } from 'react';

/**
 * Shown in the backup's progress box while the iPhone gets ready, after the passcode and before
 * the first file. That can take 10 to 30 seconds, sometimes minutes on a full iPhone, and the
 * bar can't move, so this shows it's working:
 *
 * - a checklist of what the iPhone has asked the computer for so far ("steps" from the engine,
 *   python/device_backup.py _SETUP_STEPS), in the order a real iPhone asks: an earlier backup,
 *   then the quiet part, "gathering its files" (often 20 to 30 seconds), then the free space and
 *   the backup folder, which come together just before the first file. It ticks top to bottom,
 *   with the spinner on the first step not done yet
 * - a bar sliding across, not a percentage
 * - a line that changes every few seconds, each one true
 * - after a minute, a line saying a long wait is normal
 *
 * Wording rules: say only what's known. The iPhone doesn't report its progress here, so never
 * a percentage, a time left, or "almost done".
 */

export type SetupStep = 'last_backup' | 'free_space' | 'folder';

const CHECKLIST: { step: SetupStep; label: string }[] = [
  { step: 'last_backup', label: 'Checked for an earlier backup' },
  { step: 'free_space', label: 'Checked the free space on this computer' },
  { step: 'folder', label: 'Made the backup folder' },
];

/** Where the quiet "gathering its files" row goes: after the earlier backup, before the free space. */
const GATHERING_AFTER: SetupStep = 'last_backup';

const MESSAGES = [
  'Your iPhone is working out what to send.',
  'Nothing to do on the iPhone. Just keep it connected and unlocked.',
  'Fuller iPhones take longer to get ready.',
  'Copying starts on its own. The bar moves once it does.',
];

const MESSAGE_EVERY_MS = 6000;
const LONG_WAIT_MS = 60_000;

function Tick() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" className="flex-shrink-0 text-accent" aria-hidden>
      <circle cx="8" cy="8" r="8" fill="currentColor" />
      <path d="M4.5 8.2l2.2 2.2 4.8-4.8" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function NotYet() {
  return <span className="w-4 h-4 rounded-full border-2 border-gray-300 flex-shrink-0" aria-hidden />;
}

function Working() {
  return <span className="w-4 h-4 border-2 border-accent-line border-t-accent rounded-full animate-spin flex-shrink-0" aria-hidden />;
}

interface Props {
  /** The setup steps the iPhone has asked for so far. */
  steps: SetupStep[];
  /** The passcode was entered (phase "preparing"); false when the iPhone never asked for it. */
  passcodeEntered: boolean;
  /** How long it has been getting ready, in ms. */
  elapsed: number;
}

export default function GettingReady({ steps, passcodeEntered, elapsed }: Props) {
  const [message, setMessage] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMessage((m) => (m + 1) % MESSAGES.length), MESSAGE_EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  const done = new Set(steps);
  // The iPhone has gathered its files once it asks for anything after the earlier backup.
  const gathered = CHECKLIST.some(({ step }, i) => i > 0 && done.has(step));
  const rows: { key: string; label: string; done: boolean }[] = [];
  for (const { step, label } of CHECKLIST) {
    rows.push({ key: step, label, done: done.has(step) });
    if (step === GATHERING_AFTER) {
      rows.push({
        key: 'gathering',
        label: gathered ? 'Your iPhone gathered its files' : 'Your iPhone is gathering its files',
        done: gathered,
      });
    }
  }
  // Ticks go top to bottom: a step the iPhone skipped still counts as done once a later one is.
  const lastDone = rows.map((r) => r.done).lastIndexOf(true);
  rows.forEach((r, i) => { r.done = i <= lastDone; });
  const current = rows.findIndex((r) => !r.done);

  return (
    <div data-getting-ready>
      <ul className="space-y-1.5 mb-3 text-sm" aria-label="Getting ready">
        {passcodeEntered && (
          <li className="flex items-center gap-2.5 text-gray-900"><Tick />Passcode entered</li>
        )}
        {rows.map((r, i) => (
          <li
            key={r.key}
            className={`flex items-center gap-2.5 ${r.done ? 'text-gray-900' : i === current ? 'font-medium text-gray-900' : 'text-text-tertiary'}`}
            data-step={r.key}
            data-done={r.done || undefined}
            data-current={i === current || undefined}
          >
            {r.done ? <Tick /> : i === current ? <Working /> : <NotYet />}
            {r.label}
          </li>
        ))}
      </ul>

      {/* Working, but no way to tell how far along: a bar that slides across */}
      <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden" role="progressbar" aria-label="Getting ready" aria-valuetext="Working">
        <div className="h-full w-1/3 bg-accent rounded-full animate-slide-across motion-reduce:animate-pulse" />
      </div>

      <p className="text-xs text-text-tertiary mt-2 min-h-[18px]" aria-live="polite" data-getting-ready-message>
        {MESSAGES[message]}
      </p>
      {elapsed >= LONG_WAIT_MS && (
        <p className="text-xs text-gray-700 mt-1" data-long-wait>
          Still getting ready. On a full iPhone this can take a few minutes. It hasn't stopped.
        </p>
      )}
    </div>
  );
}
