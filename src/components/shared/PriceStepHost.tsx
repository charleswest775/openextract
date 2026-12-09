import { useEffect, useState } from 'react';
import PriceStep from './PriceStep';
import { FEEDBACK_AREAS, type FeedbackArea } from '../../lib/feedback';
import { readSupportStatus } from '../../lib/payItForward';

interface Request { area: FeedbackArea; thanksSent: boolean }

/**
 * The price step ("Did it get you what you came for?") in a window of its own, after a save:
 * the main process sends it after the first save of each run (electron/main.ts,
 * increment-export-count), never after "I've paid", not in a run where the pay bar's Say thanks
 * or "tell me why" was used, and not while the payment page is open (until the bar's "Not yet").
 * The save is already done, so every answer, Escape and a click outside just close it. Mounted
 * once, in App.
 */
export default function PriceStepHost() {
  const [request, setRequest] = useState<Request | null>(null);

  useEffect(() => window.openextract?.onPriceStep?.(a => {
    const area = FEEDBACK_AREAS.some(x => x.id === a) ? (a as FeedbackArea) : 'export';
    // Status first, so the step opens with its final links: once a thank-you went out from
    // this computer, "Can't pay? Say thanks" isn't offered again.
    readSupportStatus().then(s => setRequest({ area, thanksSent: s?.thanksSent === true }));
  }), []);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setRequest(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  if (!request) return null;
  const close = () => setRequest(null);

  // Above the "Saved…" notice (z-50), which comes at the same moment and would cover its links.
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-6" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="price-step-title"
        className="w-full max-w-md rounded-2xl bg-surface border border-rule p-6 flex flex-col gap-4"
        style={{ boxShadow: '0 24px 48px rgba(30,26,22,0.22)' }}
        onClick={e => e.stopPropagation()}
      >
        <PriceStep onClose={close} thanksSent={request.thanksSent} area={request.area} />
      </div>
    </div>
  );
}
