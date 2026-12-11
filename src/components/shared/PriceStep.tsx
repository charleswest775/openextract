import { useState } from 'react';
import { Heart, MessageSquare } from 'lucide-react';
import { PRICE_STEP_AMOUNTS, PRICE_STEP_SUGGESTED, markPaid, openFeedbackForm, openPayment, openThanks, priceStepUrl, type PriceStepAmount } from '../../lib/payItForward';
import type { FeedbackArea } from '../../lib/feedback';

/**
 * The price step, in its own window after a save (PriceStepHost; the main process decides when:
 * after the first save of each run, not in a run where they said they paid or used the pay
 * bar). Charles moved it from before the save to after it on 2026-12-09, so it asks once they
 * have what they came for. It's where the open value exchange is settled: OpenExtract is free,
 * and the person who used it is free to decide what it was worth, because it's worth different
 * things to different people (Charles, 2026-12-03; "Free" kept as a double meaning, 2026-12-08).
 *
 * Two questions, in this order:
 * 1. "Did it get you what you came for?" A small yes first, and a fair way out: "Not really"
 *    means they owe nothing, and it asks what was missing (the feedback form) instead of
 *    leaving them to close it in silence.
 * 2. After yes, "What was it worth to you?" with the amounts, $25 picked.
 *
 * The save is already done, so nothing here is in its way: "Not now" is a full button, not a
 * hidden link, and every path closes the window. Paying opens the payment page in the browser
 * (and the pay bar asks to hear back once they've paid). "Can't pay? Say thanks" opens the
 * thank-you note. "Already paid?" quiets the asks for the rest of this run, on trust; the next
 * time OpenExtract is opened they're back, since there's no "don't ask again": someone who keeps
 * getting value is reminded that it's a value exchange (Charles, 2026-12-09).
 *
 * "Apps like this cost $30 to $50" is from the site's iMazing alternatives page (iBackup
 * Viewer Pro $29.95 once, iMazing $49.99 a year). It never says how few people pay (that makes
 * not paying the norm), "only if you can" or "no strings" (Charles, 2026-11-28, 11-29 and 12-08):
 * "free" here means free to decide, never that nothing is expected. No button is focused when a
 * step opens, so Enter pressed out of habit doesn't open a payment page.
 */
export default function PriceStep({ onClose, thanksSent = false, area = 'export' }: {
  /** Closes the window: every answer does. */
  onClose: () => void;
  /** A thank-you already went out from this computer: no "Can't pay?" link. */
  thanksSent?: boolean;
  /** What was saved, for the thank-you note and the feedback form. */
  area?: FeedbackArea;
}) {
  const [stage, setStage] = useState<'ask' | 'amount' | 'missing'>('ask');
  const [amount, setAmount] = useState<PriceStepAmount>(PRICE_STEP_SUGGESTED);
  const chosen = PRICE_STEP_AMOUNTS.find(a => a.id === amount)!;

  const pay = () => {
    // The pay bar then asks to hear back once they've paid.
    openPayment(priceStepUrl(amount));
    onClose();
  };
  const sayThanks = () => {
    onClose();
    openThanks(area);
  };
  const tellMe = () => {
    onClose();
    openFeedbackForm(area);
  };
  const alreadyPaid = () => {
    markPaid();
    onClose();
  };

  const heading = stage === 'ask' ? 'Did it get you what you came for?'
    : stage === 'amount' ? 'What was it worth to you?'
    : 'Then you owe nothing.';
  const link = 'hover:text-text-primary hover:underline';
  const alreadyPaidLink = <button type="button" onClick={alreadyPaid} className={link}>Already paid?</button>;

  return (
    <div className="flex flex-col gap-4" data-price-step={stage}>
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-accent-wash border border-accent-line flex items-center justify-center font-serif text-lg text-accent flex-shrink-0" aria-hidden="true">
          C
        </div>
        <h2 id="price-step-title" className="text-xl text-text-primary leading-tight">{heading}</h2>
      </div>

      {stage === 'ask' && (
        <>
          <div className="space-y-2 text-sm text-text-secondary leading-relaxed">
            <p>OpenExtract is free, and you're free to decide what it was worth. It's worth more to some people than others, so there's no set price.</p>
          </div>
          <div className="flex flex-col gap-2 pt-1">
            <button type="button" onClick={() => setStage('amount')} className="hearth-primary-btn justify-center">Yes, it did</button>
            <button type="button" onClick={() => setStage('missing')} className="hearth-ghost-btn justify-center">Not really</button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-text-tertiary">
            <button type="button" onClick={onClose} className={link}>Not now</button>
            {alreadyPaidLink}
          </div>
        </>
      )}

      {stage === 'amount' && (
        <>
          <div className="space-y-2 text-sm text-text-secondary leading-relaxed">
            <p>Then here's the expectation: if it gave you value, pay what it was worth to you. Nobody will hold you to it.</p>
            <p>
              Apps like this cost $30 to $50. I build and fix OpenExtract on my own time, and what you
              pay is what keeps it going.
              <span className="text-text-primary whitespace-nowrap"> — Charles</span>
            </p>
          </div>

          <div role="radiogroup" aria-label="Amount" className="grid grid-cols-4 gap-2">
            {PRICE_STEP_AMOUNTS.map(a => {
              const on = a.id === amount;
              return (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setAmount(a.id)}
                  className={`px-2 py-2.5 rounded-xl border text-center transition-colors ${
                    on ? 'border-accent bg-accent-wash' : 'border-rule hover:bg-elevated'
                  }`}
                >
                  <span className="block text-[17px] font-medium text-text-primary">{a.label}</span>
                  <span className="block text-[11px] text-text-tertiary mt-0.5 h-4 truncate">{a.note}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <button type="button" onClick={pay} className="hearth-primary-btn justify-center">
              <Heart size={15} fill="currentColor" aria-hidden="true" />
              {amount === 'any' ? 'Pay what you want' : `Pay ${chosen.label}`}
            </button>
            <button type="button" onClick={onClose} className="hearth-ghost-btn justify-center">
              Not now
            </button>
          </div>

          <p className="-mt-1 text-center text-[11px] text-text-tertiary">
            The payment page opens in your browser.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-text-tertiary">
            <button type="button" onClick={() => setStage('ask')} className={link}>← Back</button>
            <span className="flex gap-4">
              {!thanksSent && (
                <button type="button" onClick={sayThanks} className={link}>Can't pay? Say thanks</button>
              )}
              {alreadyPaidLink}
            </span>
          </div>
        </>
      )}

      {stage === 'missing' && (
        <>
          <div className="space-y-2 text-sm text-text-secondary leading-relaxed">
            <p>
              Tell me what was missing, so I can make it better for the next person.
              <span className="text-text-primary whitespace-nowrap"> — Charles</span>
            </p>
          </div>
          <div className="flex flex-col gap-2 pt-1">
            <button type="button" onClick={tellMe} className="hearth-primary-btn justify-center">
              <MessageSquare size={15} aria-hidden="true" />
              Tell me what was missing
            </button>
            <button type="button" onClick={onClose} className="hearth-ghost-btn justify-center">
              Not now
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-text-tertiary">
            <button type="button" onClick={() => setStage('ask')} className={link}>← Back</button>
          </div>
        </>
      )}
    </div>
  );
}
