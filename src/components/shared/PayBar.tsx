import { useEffect, useRef, useState } from 'react';
import { Heart } from 'lucide-react';
import { useFeedback } from './Feedback';
import { markPaid, onExport, onPaid, onPayOpened, openPayment, readSupportStatus } from '../../lib/payItForward';

type Stage = 'ask' | 'opened' | 'paid' | 'hidden';

/**
 * "Pay what it's worth": a quiet bar along the bottom of the window, on every screen except
 * the backup flow (its story says the same thing). It replaced the card that popped up after
 * saves, and the button in the title bar (Charles, 2026-12-09: three notices at once after a
 * save was too much, and paying should be on the screen all the time, not a popup).
 *
 * It states the open value exchange in one line: OpenExtract is free; if it gives you value,
 * pay what it's worth to you; if it doesn't, tell me why. It never says "no strings" or "only
 * if you can": "free" means free to decide, not that nothing is expected.
 *
 * Nothing here talks to the network. "Pay what it's worth" opens the site's amounts in the
 * browser, and then the bar asks to hear back once they've paid. "I've paid" and "Already
 * paid?" (in the price step too) are taken on trust (the app can't see payments): the bar thanks
 * them and goes away for the rest of this run. The next time OpenExtract is opened it's back,
 * since there's no "don't show this again": someone who keeps getting value is reminded that
 * it's a value exchange (Charles, 2026-12-09). Say thanks and
 * "tell me why" count as the run's ask, so the price step doesn't come after a save in this run.
 * Opening the payment page holds it only until "Not yet": opening the page isn't paying
 * (Charles, 2026-12-09). After each save its button glows once (.pay-glow in index.css), and not
 * at all under reduced motion.
 *
 * App.tsx lays it out under the screen. Its height is kept in --pay-bar-h, so the notices and
 * toasts that sit at the bottom of the window stay above it.
 */
export default function PayBar() {
  // null until the main process says whether they've paid, so a paid user never sees it flash.
  const [stage, setStage] = useState<Stage | null>(null);
  const [thanksSent, setThanksSent] = useState(false);
  const [glowing, setGlowing] = useState(false);
  const bar = useRef<HTMLDivElement | null>(null);
  const { openFeedback } = useFeedback();

  useEffect(() => {
    let live = true;
    readSupportStatus().then(s => {
      if (!live) return;
      setThanksSent(s?.thanksSent === true);
      setStage(s?.paid ? 'hidden' : 'ask');
    });
    // The payment page was opened somewhere else (Settings, the thank-you note, the price step).
    const offOpened = onPayOpened(() => setStage(s => (s === 'hidden' || s === 'paid' ? s : 'opened')));
    // "Already paid?" in the price step: thank them here.
    const offPaid = onPaid(() => setStage(s => (s === 'hidden' ? s : 'paid')));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offExport = onExport(() => {
      setGlowing(false);
      // Restart the animation on the next frame, so back-to-back saves each glow.
      const start = () => setGlowing(true);
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(start); else start();
      clearTimeout(timer);
      timer = setTimeout(() => setGlowing(false), 2600);
    });
    return () => {
      live = false;
      offOpened();
      offPaid();
      offExport();
      clearTimeout(timer);
    };
  }, []);

  const shown = stage !== null && stage !== 'hidden';
  useEffect(() => {
    const el = bar.current;
    const rootStyle = typeof document === 'undefined' ? null : document.documentElement.style;
    if (!rootStyle) return;
    if (!shown || !el) {
      rootStyle.removeProperty('--pay-bar-h');
      return;
    }
    const measure = () => rootStyle.setProperty('--pay-bar-h', `${el.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      rootStyle.removeProperty('--pay-bar-h');
    };
  }, [shown]);

  if (!shown) return null;

  const pay = () => openPayment();
  // They opened the payment page but didn't pay: back to the ask, and a save may bring the price
  // step after all (unless it already came in this run).
  const notYet = () => {
    window.openextract?.support?.notYet?.();
    setStage('ask');
  };
  const sayThanks = () => {
    window.openextract?.support?.snooze?.();
    openFeedback({ kind: 'thanks' });
  };
  // The other half of the exchange: if it didn't give them value, they owe nothing and are
  // asked why (the feedback form, as from the price step's "Not really").
  const tellWhy = () => {
    window.openextract?.support?.snooze?.();
    openFeedback({});
  };

  const link = 'hover:text-text-primary hover:underline underline-offset-2';
  const payButton = 'pay-it-forward flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-medium transition-colors flex-shrink-0';

  return (
    <div
      ref={bar}
      role="region"
      aria-label="Pay what it's worth"
      data-pay-bar={stage}
      className="flex-shrink-0 px-5 py-2 border-t border-rule bg-surface flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-text-secondary"
    >
      <Heart size={14} fill="currentColor" className="text-accent flex-shrink-0" aria-hidden="true" />

      {stage === 'ask' && (
        <>
          <p className="flex-1 min-w-[16rem] leading-snug">
            OpenExtract is free. If it gives you value, pay what it's worth to you. If it doesn't,{' '}
            <button type="button" onClick={tellWhy} className="text-accent hover:underline underline-offset-2">tell me why</button>.
          </p>
          <div className="flex items-center gap-4 ml-auto">
            <button type="button" onClick={markPaid} className={link}>Already paid?</button>
            {!thanksSent && <button type="button" onClick={sayThanks} className={link}>Say thanks</button>}
            <button type="button" onClick={pay} className={`${payButton} ${glowing ? 'pay-glow' : ''}`}>
              <Heart size={13} fill="currentColor" aria-hidden="true" />
              Pay what it's worth
            </button>
          </div>
        </>
      )}

      {stage === 'opened' && (
        <>
          <p className="flex-1 min-w-[16rem] leading-snug">
            The payment page is open in your browser. Once you've paid, tell me here.
          </p>
          <div className="flex items-center gap-4 ml-auto">
            <button type="button" onClick={notYet} className={link}>Not yet</button>
            <button type="button" onClick={markPaid} className={payButton}>I've paid</button>
          </div>
        </>
      )}

      {stage === 'paid' && (
        <>
          <p className="flex-1 min-w-[16rem] leading-snug">
            Thank you, truly. That's the exchange working: what you paid goes into the next fix.
            <span className="text-text-primary whitespace-nowrap"> — Charles</span>
          </p>
          <button type="button" onClick={() => setStage('hidden')} className="ml-auto text-base leading-none text-text-tertiary hover:text-text-primary px-1" aria-label="Close">×</button>
        </>
      )}
    </div>
  );
}
