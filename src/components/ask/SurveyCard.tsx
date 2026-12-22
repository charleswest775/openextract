import { useEffect, useRef, useState } from 'react';
import { FAIR, USEFUL, surveyReport, type SurveyAnswers } from '../../lib/ask';
import { newReportToken, usableEmail } from '../../lib/feedback';

/** One choice of a few, as a row of buttons: radio buttons underneath, so the arrow keys and screen readers work. */
function Choice<T extends string>({ name, legend, optional = false, of, value, onPick }: {
  name: string;
  legend: string;
  optional?: boolean;
  of: readonly T[];
  value: T | null;
  onPick: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="text-text-primary font-medium mb-1.5">
        {legend}{optional && <span className="font-normal text-text-tertiary"> (optional)</span>}
      </legend>
      <div className="flex flex-wrap gap-2">
        {of.map(v => (
          <label key={v} className={`px-3 py-1 rounded-full border cursor-pointer focus-within:ring-2 focus-within:ring-accent ${
            value === v ? 'border-accent bg-accent-wash text-accent' : 'border-border-strong text-text-primary hover:bg-surface'}`}>
            <input type="radio" name={name} className="sr-only" checked={value === v} onChange={() => onPick(v)} />
            {v}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * "Was Ask useful?", once on each computer, after the third answer (electron/ask.ts counts them). It starts
 * as one question; answering it opens the rest. Nothing is sent until Send, and then only what the card
 * shows, by the same way as the feedback form (electron/feedbackReports.ts), to Charles's private list.
 */
export default function SurveyCard({ fairWords, onEnd }: {
  /** "Does $29 for 30 more questions seem fair?" */
  fairWords: string;
  /** Sent or closed: either way, never again. */
  onEnd: (how: 'sent' | 'dismissed') => void;
}) {
  const [useful, setUseful] = useState<SurveyAnswers['useful'] | null>(null);
  const [fair, setFair] = useState<SurveyAnswers['fair']>(null);
  const [better, setBetter] = useState('');
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // One code per card, so pressing Send again after a failure can't send it twice
  const [token] = useState(newReportToken);
  const card = useRef<HTMLElement>(null);
  const thanks = useRef<HTMLParagraphElement>(null);
  const open = useful !== null;
  const follow = useRef(false);

  // The address typed in the feedback form last time, as that form fills it in
  useEffect(() => {
    let live = true;
    window.openextract?.feedback?.savedEmail?.()
      .then(saved => { if (live && saved) setEmail(cur => cur || saved); }).catch(() => {});
    return () => { live = false; };
  }, []);

  // The Send button is gone, so the keyboard and a screen reader go to the thanks
  useEffect(() => {
    if (sent && follow.current) thanks.current?.focus();
  }, [sent]);

  const emailOk = !email.trim() || usableEmail(email);
  const { report, shown } = surveyReport({ useful: useful ?? 'Yes', fair, better, email }, fairWords);

  // The card opens, and what will be sent grows, downwards: keep that and Send in view
  useEffect(() => {
    if (open) card.current?.scrollIntoView({ block: 'nearest' });
  }, [open, shown]);

  const send = async () => {
    if (sending || !open || !emailOk) return;
    setSending(true);
    setProblem(null);
    try {
      const result = await window.openextract.feedback.send({ ...report, token });
      if (result.ok) {
        const at = card.current?.ownerDocument.activeElement;
        follow.current = !at || at.tagName === 'BODY' || !!card.current?.contains(at);
        setSent(true);
        onEnd('sent');
      } else setProblem(result.error);
    } catch {
      setProblem("Your answers couldn't be sent just now. Please try again in a little while.");
    } finally {
      setSending(false);
    }
  };

  const box = 'my-3 rounded-xl border border-border-strong bg-[var(--bg-elevated)] px-4 py-3 text-[13px] text-text-secondary';
  if (sent) {
    return (
      <section className={box} aria-label="Was Ask useful?" data-ask-survey="sent">
        <p ref={thanks} tabIndex={-1} className="text-text-primary focus:outline-none">
          Thank you. Charles has your answers{email.trim() ? ', and may write back' : ''}.
        </p>
      </section>
    );
  }

  const field = 'w-full rounded-lg border border-border-strong bg-base px-2 py-1.5 text-[13px] text-text-primary focus:outline-none focus:ring-2 focus:ring-accent';
  return (
    <section ref={card} className={`${box} relative scroll-my-3`} aria-label="Was Ask useful?" data-ask-survey={open ? 'open' : 'asked'}>
      <button type="button" onClick={() => onEnd('dismissed')} disabled={sending} title="Close, and don't ask again"
        aria-label="Close, and don't ask again" className="absolute top-2 right-3 text-text-tertiary hover:text-text-primary text-xl leading-none">×</button>
      <Choice name="ask-useful" legend="Was Ask useful?" of={USEFUL} value={useful} onPick={setUseful} />
      {!open && <p className="mt-2 text-xs">Charles makes OpenExtract and would like to know. Nothing is sent until you click Send.</p>}
      {open && (
        <div className="mt-3 flex flex-col gap-3">
          <div>
            <label htmlFor="ask-better" className="block text-text-primary font-medium mb-1.5">
              What would make it better? <span className="font-normal text-text-tertiary">(optional)</span>
            </label>
            <textarea id="ask-better" rows={2} maxLength={2000} value={better} onChange={e => setBetter(e.target.value)}
              aria-describedby="ask-better-hint" className={`${field} resize-y`} />
            <p id="ask-better-hint" className="text-xs text-text-tertiary">Please leave out names and messages from your backup.</p>
          </div>
          <Choice name="ask-fair" legend={fairWords} optional of={FAIR} value={fair} onPick={setFair} />
          <div>
            <label htmlFor="ask-email" className="block text-text-primary font-medium mb-1.5">
              Your email, if you'd like a reply <span className="font-normal text-text-tertiary">(optional)</span>
            </label>
            <input id="ask-email" type="email" autoComplete="email" placeholder="you@example.com" value={email}
              onChange={e => setEmail(e.target.value)} aria-invalid={!emailOk} aria-describedby="ask-email-hint" className={field} />
            <p id="ask-email-hint" className="text-xs text-text-tertiary mt-1">
              {emailOk ? 'Only used to write to you about this.' : 'It needs to be a full address, like you@example.com. Or leave it empty.'}
            </p>
          </div>
          <div>
            <p className="mb-1.5">
              This is all Charles gets. Your questions, Claude's answers and what's in your backup are never sent with it.
            </p>
            <div className="rounded-lg bg-surface px-2.5 py-2 text-xs whitespace-pre-wrap break-words max-h-32 overflow-y-auto" data-ask-survey-text>
              {shown}
            </div>
          </div>
          {problem && <p role="alert" className="text-xs text-apple-error">{problem}</p>}
          <button type="button" onClick={send} disabled={sending || !emailOk}
            className="self-start px-3 py-1.5 rounded-lg border border-accent text-accent font-medium hover:bg-accent-wash disabled:opacity-50">
            {sending ? 'Sending…' : problem ? 'Try again' : 'Send to Charles'}
          </button>
        </div>
      )}
    </section>
  );
}
