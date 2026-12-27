import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Heart, MessageSquare, X } from 'lucide-react';
import {
  FEEDBACK_AREAS, FEEDBACK_KINDS, FIXES_URL, PRIVACY_URL, diagnosticsWithActivity, formatDiagnostics, fullReport,
  githubIssueUrl, newReportToken, usableEmail,
  type DetailPart, type FeedbackArea, type FeedbackForm, type FeedbackKind, type FeedbackRequest,
} from '../../lib/feedback';
import { SUPPORT_PAY_URL, onOpenThanks, showAsk } from '../../lib/payItForward';
import { activityText, summaryText } from '../../lib/activity';
import { ActivityList, DetailCards, PartCard, SentText } from './ReportPreview';
import ShareButtons from './ShareButtons';
import type { ActivityItem, ActivityState, FeedbackDiagnostics, KnownFix } from '../../types';

/**
 * In-app feedback. Any component can open the form with useFeedback(), or show
 * <ReportProblemButton> next to an error. Send delivers the report to
 * openextract.app (electron/feedbackReports.ts), where it's filed privately; no
 * account is needed. The user sees and can edit every word first. If sending
 * fails, they can copy the report or post it on GitHub instead.
 *
 * A report sent without an email stops once to ask for one, because without it Charles
 * can't ask a question or find out whether a fix worked. It can still be sent without.
 *
 * openFeedback({ kind: 'thanks' }) opens a short "Say thanks" form instead: an
 * optional message and email, no diagnostics, and nothing to follow up on.
 *
 * Both can include part of the activity log (electron/activityLog.ts): a report offers
 * what was done just before (included, since it explains most problems), a thank-you what
 * OpenExtract was used for (left out until the person includes it).
 *
 * Everything is shown as it reads to a person (ReportPreview.tsx): Charles by name where it
 * matters (who makes it, who reads it, the send button) but not in every line, cards in
 * everyday words, any part can be left out, and the exact text one click away.
 */

const FeedbackContext = createContext<{ openFeedback: (req?: FeedbackRequest) => void }>({
  openFeedback: () => {},
});

export function useFeedback() {
  return useContext(FeedbackContext);
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<FeedbackRequest | null>(null);
  const openFeedback = useCallback((req: FeedbackRequest = {}) => setRequest(req), []);
  // The price step's "Can't pay? Say thanks" (openThanks), which sits outside this context's users.
  useEffect(() => onOpenThanks(area => setRequest({ kind: 'thanks', area })), []);

  return (
    <FeedbackContext.Provider value={{ openFeedback }}>
      {children}
      {request && <FeedbackDialog request={request} onClose={() => setRequest(null)} />}
    </FeedbackContext.Provider>
  );
}

/**
 * Small links for error messages: one opens the form with the error and area filled in, the
 * other the fixes for common problems on openextract.app, so people can try those first.
 */
export function ReportProblemButton({ error, area, className = '' }: {
  error?: string | null;
  area: FeedbackArea;
  className?: string;
}) {
  const { openFeedback } = useFeedback();
  return (
    <span className={`inline-block text-xs ${className}`}>
      <button
        type="button"
        className="text-accent hover:underline"
        onClick={() => openFeedback({ kind: 'broken', area, error: error ?? undefined })}
      >
        Report this problem
      </button>
      <span className="text-text-secondary" aria-hidden="true"> · </span>
      <button
        type="button"
        className="text-accent hover:underline"
        onClick={() => window.openextract.openExternal(FIXES_URL)}
      >
        Common fixes
      </button>
    </span>
  );
}

type Done =
  | { via: 'app'; reference: string; knownFixes: KnownFix[] }
  | { via: 'github'; shortened: boolean };

function FeedbackDialog({ request, onClose }: { request: FeedbackRequest; onClose: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>(request.kind ?? 'broken');
  const [area, setArea] = useState<FeedbackArea>(request.area ?? 'general');
  const [details, setDetails] = useState('');
  // The facts for a report, once the main process has them ('none' if it couldn't say).
  const [diag, setDiag] = useState<FeedbackDiagnostics | 'loading' | 'none'>('loading');
  // The parts of those facts the person chose to leave out.
  const [omit, setOmit] = useState<ReadonlySet<DetailPart>>(new Set());
  const [email, setEmail] = useState('');
  // Asking for the email a report was about to go without, and whether they said to send it anyway.
  const [askEmail, setAskEmail] = useState(false);
  const [noEmail, setNoEmail] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [copied, setCopied] = useState(false);
  const [quote, setQuote] = useState(false);
  // On the thank-you screen: start a post with the note they just wrote. Off until they choose it.
  const [shareNote, setShareNote] = useState(false);
  // The activity log (see the comment above), whether to include it, and lines taken out of it.
  const [log, setLog] = useState<ActivityState | null>(null);
  const [includeActivity, setIncludeActivity] = useState(request.kind !== 'thanks');
  const [leftOut, setLeftOut] = useState<ReadonlySet<number>>(new Set());
  const thanks = kind === 'thanks';
  // Opened straight to "Say thanks" (from a card after an export): skip the list of problem kinds.
  const thanksOnly = request.kind === 'thanks';
  // One code per form, so pressing Send again after a failure can't file the report twice.
  const [token] = useState(newReportToken);
  const detailsRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    const api = window.openextract?.feedback;
    api?.savedEmail?.().then(saved => { if (!cancelled && saved) setEmail(e => e || saved); }).catch(() => {});
    window.openextract?.activity?.get()
      .then((a: ActivityState) => { if (!cancelled && a.enabled) setLog(a); })
      .catch(() => {});
    const load = api?.getDiagnostics;
    if (!load || request.kind === 'thanks') {
      setDiag('none');
      return;
    }
    load(request.error)
      .then(d => { if (!cancelled) setDiag(d); })
      .catch(() => { if (!cancelled) setDiag('none'); });
    return () => { cancelled = true; };
  }, [request.error, request.kind]);

  useEffect(() => {
    if (!askEmail) detailsRef.current?.focus();
  }, [askEmail]);

  // Closing the question about the email goes back to the report, which hasn't been sent yet.
  const close = useCallback(() => {
    if (!askEmail || done) onClose();
    else if (!sending) setAskEmail(false);
  }, [askEmail, done, sending, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  // A problem offers what was done just before, included; a thank-you what OpenExtract was
  // used for, not included. Switching between the two offers the other one, afresh.
  useEffect(() => {
    setIncludeActivity(!thanks);
    setLeftOut(new Set());
  }, [thanks]);

  const recent = (log?.recent ?? []).filter((_, i) => !leftOut.has(i));
  const summaryKeep = (log?.summary.lines ?? []).map((_, i) => !leftOut.has(i));
  const activity = !includeActivity || !log ? null
    : thanks ? summaryText(log.summary, summaryKeep) || null
    : recent.length ? activityText(recent) : null;
  const facts = typeof diag === 'object' ? formatDiagnostics(diag, omit) : '';
  const form: FeedbackForm = thanks
    ? { kind, area, details, diagnostics: '', quote: quote && details.trim().length > 0, activity: activity ?? undefined }
    : { kind, area, details, diagnostics: diagnosticsWithActivity(facts, activity) };
  // A thank-you can be sent without a message.
  const ready = !sending && (thanks || (details.trim().length > 0 && diag !== 'loading'));

  const toggle = (part: DetailPart) => setOmit(prev => {
    const next = new Set(prev);
    if (next.has(part)) next.delete(part);
    else next.add(part);
    return next;
  });
  const leaveOut = (index: number) => setLeftOut(prev => new Set(prev).add(index));

  const copyReport = async () => {
    try {
      await window.openextract.copyText(fullReport(form));
      return true;
    } catch {
      return false;
    }
  };

  const send = async (address = email.trim()) => {
    if (!ready) return;
    setSending(true);
    setSendError(null);
    try {
      const result = await window.openextract.feedback.send({ ...form, email: address, token });
      if (result.ok) {
        setDone({ via: 'app', reference: result.reference, knownFixes: result.knownFixes });
        // The thank-you screen has the share buttons, so the share card can wait its month.
        if (thanks) window.openextract.support?.offerShare?.(true).catch(() => {});
      } else setSendError(result.error);
    } catch {
      setSendError(thanks
        ? "Your thanks couldn't be sent just now. Please try again in a little while."
        : "Your report couldn't be sent just now. You can copy it, or post it on GitHub instead.");
    } finally {
      setSending(false);
      // Sent, or back to the report, which shows what went wrong.
      setAskEmail(false);
    }
  };

  // Send on the form: a report with no email, or one with a typo in it, asks first.
  const sendOrAsk = () => {
    if (!ready) return;
    if (thanks || usableEmail(email) || (noEmail && !email.trim())) send();
    else setAskEmail(true);
  };

  const sendWithoutEmail = () => {
    setNoEmail(true);
    setEmail('');
    send('');
  };

  const openOnGitHub = async () => {
    // Copy first: if the link had to be shortened, or the browser doesn't
    // open, the whole report is still on the clipboard.
    await copyReport();
    const { url, shortened } = githubIssueUrl(form);
    window.openextract.openExternal(url);
    setDone({ via: 'github', shortened });
  };

  if (done?.via === 'app' && thanks) {
    return (
      <Shell onClose={onClose} thanks>
        <p className="text-[15px] text-text-primary mb-2">Thank you. Charles will read every word.</p>
        <p className="text-sm text-text-secondary leading-relaxed mb-2">
          Hearing that OpenExtract helped is what keeps it going. If you know someone who could use it,
          passing on the link helps them find it.
        </p>
        <div className="mb-4">
          <ShareButtons note={shareNote ? details : ''} />
          {details.trim() && (
            <label className="flex items-start gap-2 mt-2.5 text-[13px] text-text-secondary cursor-pointer">
              <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={shareNote} onChange={e => setShareNote(e.target.checked)} />
              <span>Start my post with the note I just wrote</span>
            </label>
          )}
          <p className="text-xs text-text-tertiary leading-relaxed mt-2">
            These open in your browser with the link filled in. Nothing goes out until you send it.
          </p>
        </div>
        <p className="text-sm text-text-secondary leading-relaxed mb-5">
          And if it was worth something to you and you can afford it, pay what it was worth. If you
          can't, your thank-you is plenty. <span className="text-text-primary whitespace-nowrap">— Charles</span>
        </p>
        <div className="flex justify-end gap-2">
          <button className="hearth-ghost-btn" onClick={onClose}>Done</button>
          <button
            className="hearth-primary-btn"
            onClick={() => {
              window.openextract.openExternal(SUPPORT_PAY_URL);
              onClose();
              showAsk({ mode: 'header', stage: 'opened' });
            }}
          >
            <Heart size={14} fill="currentColor" aria-hidden="true" />
            Pay $5
          </button>
        </div>
      </Shell>
    );
  }

  if (done?.via === 'app') {
    return (
      <Shell onClose={onClose}>
        <p className="text-[15px] text-text-primary mb-2">Thank you. Charles has your report.</p>
        <p className="text-sm text-text-secondary leading-relaxed mb-2">
          Every report makes OpenExtract better for everyone who uses it, so this really helps.
        </p>
        <p className="text-sm text-text-secondary leading-relaxed mb-4">
          {email.trim()
            ? kind === 'broken' || kind === 'missing'
              ? 'Charles may write to you with a question, or to check that the fix worked. '
              : "You'll hear back if anything else would help. "
            : ''}
          OpenExtract will let you know right here when it's fixed. If you write about it again,
          your reference is <span className="font-mono text-text-primary select-text">{done.reference}</span>.
        </p>
        {done.knownFixes.length > 0 && (
          <div className="rounded-xl border border-border-default bg-surface px-4 py-3 mb-4">
            <div className="text-sm font-medium text-text-primary mb-2">While you wait, this might help</div>
            {done.knownFixes.map(fix => (
              <div key={fix.id || fix.title} className="mb-3 last:mb-0">
                <div className="text-sm text-text-primary mb-0.5">{fix.title}</div>
                <p className="text-[13px] text-text-secondary leading-relaxed whitespace-pre-line">{fix.text}</p>
                {fix.url && (
                  <button className="text-xs text-accent hover:underline mt-1" onClick={() => window.openextract.openExternal(fix.url!)}>
                    Read more
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end">
          <button className="hearth-primary-btn" onClick={onClose}>Done</button>
        </div>
      </Shell>
    );
  }

  if (done?.via === 'github') {
    return (
      <Shell onClose={onClose}>
        <p className="text-sm text-text-primary mb-2">
          Your browser should now show the report on GitHub. Look it over, then click "Create" to send it.
          If GitHub asks you to sign in, you'll come back to the report afterwards.
        </p>
        <p className="text-[13px] text-text-secondary mb-4">
          {done.shortened
            ? 'The report was too long for a link, so part of it was left out. The whole report is on your clipboard: paste it in to include the rest.'
            : 'A copy of the report is also on your clipboard, in case nothing opened.'}
        </p>
        <div className="flex justify-end gap-2">
          <button className="hearth-ghost-btn" onClick={() => setDone(null)}>Back</button>
          <button className="hearth-primary-btn" onClick={onClose}>Done</button>
        </div>
      </Shell>
    );
  }

  const field = 'calm-field w-full text-sm rounded-lg border border-border-default bg-base px-3 py-2 text-text-primary';

  if (askEmail) {
    const problem = kind === 'broken' || kind === 'missing';
    return (
      <Shell onClose={close} title="How can Charles reach you?">
        <form noValidate onSubmit={e => { e.preventDefault(); if (usableEmail(email)) send(); }}>
          <p id="feedback-ask-email" className="text-sm text-text-secondary leading-relaxed mb-4">
            {problem
              ? 'There\'s no address on your report that Charles can write to yet. With one, Charles can ask you a question if something isn\'t clear, and check with you that the fix really worked.'
              : 'There\'s no address on your message that Charles can write to yet. With one, Charles can write back to you, and ask a question if something isn\'t clear.'}
          </p>
          <label className="block mb-5">
            <span className="block text-sm font-medium text-text-primary mb-1.5">Your email</span>
            <input
              type="email"
              className={field}
              placeholder="you@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              autoComplete="email"
              autoFocus
              disabled={sending}
              aria-describedby="feedback-ask-email"
            />
            <span className="block text-xs text-text-tertiary mt-1">
              {email.trim() && !usableEmail(email)
                ? 'It needs to be a full address, like you@example.com.'
                : 'Only used to write to you about this. Never shared, and never added to a mailing list.'}
            </span>
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="text-xs text-text-secondary hover:text-text-primary mr-auto"
              disabled={sending}
              onClick={close}
            >
              Back to the report
            </button>
            <button type="button" className="hearth-ghost-btn" disabled={sending} onClick={sendWithoutEmail}>
              Send without an email
            </button>
            <button type="submit" className="hearth-primary-btn" disabled={sending || !usableEmail(email)}>
              {sending ? 'Sending…' : 'Send to Charles'}
            </button>
          </div>
        </form>
      </Shell>
    );
  }

  return (
    <Shell onClose={onClose} thanks={thanks}>
      {thanks ? (
        <p className="text-sm text-text-secondary leading-relaxed mb-5">
          OpenExtract is free. Charles makes it and reads every note that comes in. The aim is the best iPhone backup tool there is, and the easiest to use. Hearing how it
          helped you shows what's working, and means a lot.
        </p>
      ) : (
        <p className="text-sm text-text-secondary leading-relaxed mb-5">
          Charles makes OpenExtract and reads every report personally. The aim is the best iPhone backup
          tool there is, and the easiest to use, and reports like yours are how it gets there. They're
          hugely valuable.
        </p>
      )}

      {!thanksOnly && !thanks && (
        <fieldset className="mb-5">
          <legend className="text-sm font-medium text-text-primary mb-2">What's going on?</legend>
          <div className="grid grid-cols-2 gap-2">
            {FEEDBACK_KINDS.filter(k => k.id !== 'thanks').map(k => (
              <label
                key={k.id}
                className={`p-3 rounded-xl border cursor-pointer text-left transition-colors focus-within:shadow-focus ${
                  kind === k.id ? 'border-accent-line bg-accent-wash' : 'border-border-default hover:border-border-strong'
                }`}
              >
                <input type="radio" name="feedback-kind" className="sr-only" checked={kind === k.id} onChange={() => setKind(k.id)} />
                <div className="text-sm text-text-primary leading-snug">{k.label}</div>
                <div className="text-xs text-text-tertiary leading-snug mt-0.5">{k.hint}</div>
              </label>
            ))}
          </div>
          <p className="text-xs text-text-secondary mt-2">
            Did it work after all?{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => setKind('thanks')}>
              Say thanks instead
            </button>
          </p>
        </fieldset>
      )}

      {!thanksOnly && thanks && (
        <p className="text-xs text-text-secondary -mt-3 mb-4">
          Something not right?{' '}
          <button type="button" className="text-accent hover:underline" onClick={() => setKind('broken')}>
            Report a problem instead
          </button>
        </p>
      )}

      {!thanks && (
        <label className="block mb-5">
          <span className="block text-sm font-medium text-text-primary mb-1.5">Where in OpenExtract?</span>
          <select className={field} value={area} onChange={e => setArea(e.target.value as FeedbackArea)}>
            {FEEDBACK_AREAS.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </label>
      )}

      <label className="block mb-5">
        <span className="block text-sm font-medium text-text-primary mb-1.5">
          {thanks ? 'Your note (optional)' : 'What happened?'}
        </span>
        <textarea
          ref={detailsRef}
          className={`${field} h-24 resize-y`}
          placeholder={thanks
            ? 'What did OpenExtract help you do?'
            : kind === 'idea'
              ? 'What would you like OpenExtract to do, and what would it help you with?'
              : 'In your own words: what were you doing, and what did you expect to happen?'}
          value={details}
          onChange={e => setDetails(e.target.value)}
        />
        <span className="block text-xs text-text-tertiary mt-1">
          Please leave out names, phone numbers and messages from your backup. They aren't needed.
        </span>
      </label>

      {thanks && (
        <label className="flex items-start gap-2 mb-5 text-[13px] text-text-secondary cursor-pointer">
          <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={quote} onChange={e => setQuote(e.target.checked)} />
          <span>It's OK to share what I wrote on openextract.app, without my name</span>
        </label>
      )}

      {thanks && log && log.summary.lines.length > 0 && (
        <div className="mb-5">
          <PartCard
            title="What you used OpenExtract for"
            included={includeActivity}
            onToggle={() => setIncludeActivity(v => !v)}
          >
            <p className="mb-1.5">
              This shows what people really use OpenExtract for, which helps decide what to make better next. {log.summary.days === 1 ? 'From today:' : `From the last ${log.summary.days} days:`}
            </p>
            <ul className="flex flex-col gap-0.5">
              {log.summary.lines.map((line, i) => !leftOut.has(i) && (
                <li key={i} className="group flex items-baseline gap-2">
                  <span className="text-text-tertiary" aria-hidden="true">•</span>
                  <span className="flex-1">{line}</span>
                  <button
                    type="button"
                    onClick={() => leaveOut(i)}
                    className="text-text-tertiary opacity-40 group-hover:opacity-100 focus:opacity-100 hover:text-text-primary"
                    aria-label={`Leave out: ${line}`}
                    title="Leave this out"
                  >
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </PartCard>
          {!includeActivity && (
            <p className="text-xs text-text-tertiary mt-1.5">
              Only actions and counts, never names, messages or what you searched for. Click "Left out" to include it.
            </p>
          )}
        </div>
      )}

      {!thanks && (
        <div className="mb-5">
          <h2 className="text-sm font-medium text-text-primary mb-1">What else is included</h2>
          <p className="text-[13px] text-text-secondary leading-relaxed mb-2.5">
            These help work out exactly what went wrong, so it can be fixed properly, for you and for
            everyone else. Nothing from inside your backup is included, and you can leave out any part.
          </p>
          {diag === 'loading' && <p className="text-[13px] text-text-tertiary">Getting these ready…</p>}
          <div className="flex flex-col gap-2">
            {typeof diag === 'object' && <DetailCards d={diag} omit={omit} onToggle={toggle} />}
            {log && log.recent.length > 0 && (
              <PartCard
                title="What you did just before"
                included={includeActivity}
                onToggle={() => setIncludeActivity(v => !v)}
              >
                <p className="mb-2">From the list OpenExtract keeps on this computer. Click × to leave out a line.</p>
                <ActivityList
                  items={log.recent.map((item, i) => (leftOut.has(i) ? null : item)).filter(Boolean) as ActivityItem[]}
                  onLeaveOut={visibleIndex => {
                    // The list shows only the lines still in, so find the one clicked among all.
                    const kept = log.recent.map((_, i) => i).filter(i => !leftOut.has(i));
                    leaveOut(kept[visibleIndex]);
                  }}
                />
              </PartCard>
            )}
          </div>
        </div>
      )}

      <label className="block mb-5">
        <span className="block text-sm font-medium text-text-primary mb-1.5">Your email (optional)</span>
        <input
          type="email"
          className={field}
          placeholder={thanks ? "If you'd like a reply" : 'So Charles can write back to you'}
          value={email}
          onChange={e => setEmail(e.target.value)}
          autoComplete="email"
        />
        <span className="block text-xs text-text-tertiary mt-1">
          {thanks ? 'Only used to write back to you.' : 'Only used to write to you about this.'}
          {' '}Never shared, and never added to a mailing list.
        </span>
      </label>

      <div className="mb-4">
        <SentText text={thanks
          ? [details.trim() || '(No note, just thanks.)', ...(activity ? ['', activity] : [])].join('\n')
          : fullReport(form)}
        />
      </div>

      <p className="text-[13px] text-text-secondary leading-relaxed mb-4">
        {thanks
          ? `It's private. ${activity ? 'Nothing else about your computer or your backup is sent' : 'Nothing about your computer or your backup is sent'}, and you don't need an account.`
          : "It's private: it isn't posted anywhere, and you don't need an account. While it's open, OpenExtract checks on it every few days and lets you know here when it's fixed."}
        {' '}
        <button className="text-accent hover:underline" onClick={() => window.openextract.openExternal(PRIVACY_URL)}>
          How this works
        </button>
      </p>

      {sendError && (
        <div role="alert" className="rounded-xl border border-border-strong bg-surface px-4 py-3 mb-4">
          <p className={`text-[13px] text-text-primary leading-relaxed ${thanks ? '' : 'mb-2'}`}>{sendError}</p>
          {!thanks && (
            <button className="text-xs text-accent hover:underline" disabled={!ready} onClick={() => openOnGitHub()}>
              Post it on GitHub instead (public, needs a GitHub account)
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {!thanks && (
          <button
            className="text-xs text-text-secondary hover:text-text-primary mr-auto"
            disabled={!ready}
            onClick={async () => {
              if (await copyReport()) {
                setCopied(true);
                setTimeout(() => setCopied(false), 2500);
              }
            }}
          >
            {copied ? 'Copied' : 'Copy it instead'}
          </button>
        )}
        <button className="hearth-primary-btn" disabled={!ready} onClick={sendOrAsk}>
          {sending ? 'Sending…' : sendError ? 'Try again' : thanks ? 'Send thanks' : 'Send to Charles'}
        </button>
      </div>
    </Shell>
  );
}

function Shell({ onClose, thanks = false, title, children }: {
  onClose: () => void;
  thanks?: boolean;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        className="bg-base rounded-2xl shadow-xl w-[580px] max-w-[94vw] max-h-[92vh] overflow-y-auto p-6"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-elevated flex items-center justify-center">
            {thanks ? <Heart className="text-accent" size={18} /> : <MessageSquare className="text-text-secondary" size={18} />}
          </div>
          <div id="feedback-title" className="flex-1 text-xl text-text-primary">
            {title ?? (thanks ? 'Say thanks to Charles' : 'Tell Charles what happened')}
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary text-xl leading-none" aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
