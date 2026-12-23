import { useEffect, useMemo, useState } from 'react';
import { Check, Mail, MessageCircle } from 'lucide-react';
import { InviteIcon, SearchIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import { gatherPeople, initials, linkCards } from '../people/gather';
import { useGrowingList } from '../../hooks/useGrowingList';
import type { BackupIndex } from '../../hooks/useTimeline';
import { formatPhone } from '../../lib/people';
import { matches } from '../../lib/search';
import {
  EMAIL_SERVICES, INVITE_MAX, INVITE_NOTE, INVITE_NOTE_MAX, emailDraft, inviteText, inviteesFrom, noteMayBeMissing,
  openToAll, savedEmailService, saveEmailService, textDraft,
  type EmailService, type Invitee, type InviteWay,
} from '../../lib/invite';

interface Props {
  index: Pick<BackupIndex, 'addressBook' | 'entries'>;
  onClose: () => void;
}

const shown = (way: InviteWay) => (way.kind === 'phone' ? formatPhone(way.address) : way.address);

/**
 * "Invite friends and family": pick people from the backup's address book, look over the note,
 * and open it as a draft to each of them in your own email (an email app, or Gmail, Outlook.com or
 * Yahoo in the browser: asked once, then remembered), or in Messages on a Mac. The person sends each one; OpenExtract sends nothing and keeps no list (lib/invite.ts).
 */
export default function InviteDialog({ index, onClose }: Props) {
  const { addressBook, entries } = index;
  const mac = window.openextract?.platform === 'darwin';
  // Worked out once, when the address book is in: records still being read would move the
  // list about under the pointer.
  const [people, setPeople] = useState<Invitee[] | null>(null);
  useEffect(() => {
    if (people || !addressBook) return;
    const { personOf } = linkCards(gatherPeople(entries, addressBook), addressBook);
    setPeople(inviteesFrom(addressBook, card => personOf.get(card.id)?.total ?? 0));
  }, [people, addressBook, entries]);

  const [step, setStep] = useState<'who' | 'note'>('who');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState(INVITE_NOTE);
  // Which of someone's addresses to use, when it isn't their first
  const [wayOf, setWayOf] = useState<Record<string, number>>({});
  const [done, setDone] = useState<Record<string, true>>({});
  const [said, setSaid] = useState('');
  const [service, setService] = useState<EmailService | null>(savedEmailService);

  const found = useMemo(
    () => (people ?? []).filter(p => matches(query, p.name, ...p.ways.map(w => w.address))),
    [people, query],
  );
  const { shown: drawn, more, scrollRef, sentinelRef } = useGrowingList(found.length, query);
  const chosen = useMemo(
    () => picked.map(key => people?.find(p => p.key === key)).filter((p): p is Invitee => !!p),
    [picked, people],
  );
  const way = (p: Invitee) => p.ways[wayOf[p.key] ?? 0];
  const byEmail = chosen.filter(p => way(p).kind === 'email');
  const serviceName = EMAIL_SERVICES.find(s => s.id === service)?.label;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (key: string) => setPicked(cur => (cur.includes(key)
    ? cur.filter(k => k !== key)
    : cur.length < INVITE_MAX ? [...cur, key] : cur));

  const copy = async (text: string) => {
    try {
      await window.openextract.copyText(text);
      return true;
    } catch {
      return false;
    }
  };
  const open = (url: string) => window.openextract.openDraft(url).catch(() => false);
  const markDone = (who: Invitee[]) => setDone(cur => ({ ...cur, ...Object.fromEntries(who.map(p => [p.key, true as const])) }));

  /** One email draft: to one person, or to everyone picked with an email address. */
  async function email(who: Invitee[]) {
    if (!service) {
      setSaid('First pick which email you use, under the note.');
      return;
    }
    const text = inviteText(who.length === 1 ? who[0].greeting : '', note);
    const { url, withoutNote } = emailDraft(service, who.map(p => way(p).address), text);
    const web = service !== 'app';
    const opened = await open(url);
    const copied = (!opened || withoutNote || noteMayBeMissing(service)) && await copy(text);
    if (opened && !withoutNote) {
      setSaid(`The email is open in ${web ? `your browser, in ${serviceName}` : 'your email app'}. Look it over there, then send it. ${
        copied ? "The note is copied too, so if it isn't in the email, paste it in."
          : web ? "If it asked you to sign in and the email isn't filled in, click Open email again."
            : 'If nothing opened, pick another email above, or use Copy the note.'}`);
    } else {
      setSaid(!copied ? `${opened ? "Your note was too long to go into the email, and it couldn't be copied." : "The email couldn't be opened."} Select the note above, copy it, and paste it into an email.`
        : opened ? "Your note was too long to go into the email, so it's copied. Paste it into the email that opened."
          : "The email couldn't be opened, so the note is copied. Paste it into an email.");
      if (!copied) return;
    }
    markDone(who);
  }

  /** Emails opened somewhere else before aren't ticked off any more. */
  function pickService(next: EmailService) {
    if (next === service) return;
    setService(next);
    saveEmailService(next);
    setSaid('');
    setDone(cur => Object.fromEntries(Object.entries(cur).filter(([key]) => !byEmail.some(p => p.key === key))));
  }

  /** A text: a draft in the Mac's Messages, and the note copied for pasting everywhere. */
  async function text(p: Invitee) {
    const words = inviteText(p.greeting, note);
    const copied = await copy(words);
    const url = mac ? textDraft(way(p).address, words) : null;
    const opened = !!url && await open(url);
    setSaid(opened
      ? `The text is open in Messages. Look it over there, then send it.${copied ? ' The note is copied too, so if the text is empty, paste it in.' : ''}`
      : copied ? `Copied. Paste it into a text to ${shown(way(p))}.` : "The note couldn't be copied. Select it above and copy it.");
    if (opened || copied) markDone([p]);
  }

  async function copyNote() {
    setSaid(await copy(inviteText('', note)) ? 'Note copied. Paste it into an email, a text or a chat.' : "The note couldn't be copied. Select it above and copy it.");
  }

  const full = picked.length >= INVITE_MAX;
  const field = 'calm-field w-full text-sm rounded-lg border border-border-default bg-base text-text-primary';

  return (
    // A click outside closes it only while there's nothing to lose
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => { if (!picked.length && step === 'who') onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        className="bg-base rounded-2xl shadow-xl w-[600px] max-w-[94vw] max-h-[92vh] flex flex-col p-6"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-3">
          <div className="w-10 h-10 rounded-full bg-elevated flex items-center justify-center">
            <InviteIcon className="text-accent" size={18} />
          </div>
          <div id="invite-title" className="flex-1 text-xl text-text-primary">
            {step === 'who' ? 'Invite friends and family' : 'Your invite'}
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary text-xl leading-none" aria-label="Close">×</button>
        </div>

        {step === 'who' ? (
          <>
            <p className="text-sm text-text-secondary leading-relaxed mb-4">
              Know someone who'd want their messages and photos safe on their computer? Pick them from this
              backup's address book. Each invite opens in your own email{mac ? ' or Messages' : ''}, and
              nothing goes until you send it.
            </p>
            <label className="relative block mb-3">
              <SearchIcon size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
              <input
                type="search"
                className={`${field} pl-9 pr-3 py-2`}
                placeholder="Search by name, email or phone number"
                aria-label="Search people to invite"
                value={query}
                onChange={e => setQuery(e.target.value)}
                autoFocus
              />
            </label>
            <div ref={scrollRef} className="h-[380px] min-h-[120px] overflow-y-auto rounded-xl border border-border-default bg-surface">
              {!people && (
                <div className="flex justify-center py-12 text-accent"><OrganicLoader size={56} /></div>
              )}
              {people && found.length === 0 && (
                <p className="px-6 py-12 text-center text-sm text-text-secondary">
                  {people.length === 0
                    ? "This backup's address book has nobody with a name and an email address or phone number. You can still copy the note and send it yourself."
                    : `Nobody matches "${query}".`}
                </p>
              )}
              <ul aria-label="People to invite">
                {found.slice(0, drawn).map(p => {
                  const on = picked.includes(p.key);
                  const first = p.ways[0];
                  return (
                    <li key={p.key} className="border-b border-rule last:border-b-0">
                      <label className={`flex items-center gap-3 px-4 py-2.5 ${on ? 'bg-accent-wash' : ''} ${full && !on ? 'opacity-50' : 'cursor-pointer hover:bg-elevated'}`}>
                        <input
                          type="checkbox"
                          className="accent-[var(--accent)]"
                          checked={on}
                          disabled={full && !on}
                          onChange={() => toggle(p.key)}
                        />
                        <span className={`w-8 h-8 rounded-full ${on ? 'bg-surface' : 'bg-accent-wash'} flex items-center justify-center flex-shrink-0 text-xs font-medium text-accent`} aria-hidden="true">
                          {initials(p.name)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-text-primary truncate">{p.name}</span>
                          <span className="block text-xs text-text-secondary truncate">
                            {shown(first)}{p.ways.length > 1 ? ` and ${p.ways.length - 1} more` : ''}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div ref={sentinelRef} className={more ? 'py-4 text-center text-xs text-text-tertiary' : ''}>{more ? 'Loading more…' : null}</div>
            </div>
            <div className="flex items-center gap-3 mt-4">
              <p className="flex-1 min-w-0 text-xs text-text-secondary truncate" aria-live="polite" title={chosen.map(p => p.name).join(', ')}>
                {full ? `That's ${INVITE_MAX}, the most at one time.`
                  : picked.length > 0 ? `${picked.length} picked: ${chosen.map(p => p.name).join(', ')}`
                    : 'Most in touch first'}
              </p>
              {picked.length === 0 && (
                <button className="hearth-ghost-btn" onClick={() => setStep('note')}>Just copy the note</button>
              )}
              <button className="hearth-primary-btn" disabled={picked.length === 0} onClick={() => setStep('note')}>Next</button>
            </div>
          </>
        ) : (
          <>
            <div className="min-h-0 overflow-y-auto -mx-1 px-1">
              <label className="block mb-4">
                <span className="block text-sm font-medium text-text-primary mb-1.5">
                  Your note (change anything you like)
                </span>
                <textarea
                  className={`${field} px-3 py-2 h-40 resize-y`}
                  maxLength={INVITE_NOTE_MAX}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                />
                {chosen.length > 0 && (
                  <span className="block text-xs text-text-tertiary mt-1">
                    It starts with their name, like "{chosen[0].greeting ? `Hi ${chosen[0].greeting},` : 'Hi,'}"
                  </span>
                )}
              </label>
              {byEmail.length > 0 && (
                <div className="mb-4">
                  <div id="invite-service" className="text-sm font-medium text-text-primary mb-1.5">Which email do you use?</div>
                  <div role="radiogroup" aria-labelledby="invite-service" aria-describedby="invite-service-note" className="flex flex-wrap gap-2">
                    {EMAIL_SERVICES.map(s => (
                      <button
                        key={s.id}
                        role="radio"
                        aria-checked={service === s.id}
                        onClick={() => pickService(s.id)}
                        className={`hearth-ghost-btn !px-3 !py-1.5 ${service === s.id ? '!border-accent !bg-accent-wash text-accent' : ''}`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <p id="invite-service-note" className="text-xs text-text-tertiary mt-1.5">
                    {!service ? "The emails open there, filled in. If yours isn't here, use Copy the note."
                      : service === 'app' ? 'Opens the email app set up on this computer, such as Mail or Outlook.'
                        : `Opens ${serviceName} in your browser. The address and note are in the link, so your browser's history keeps them.`}
                  </p>
                </div>
              )}
              {chosen.length > 0 && (
                <ul aria-label="Invites" className="rounded-xl border border-border-default bg-surface">
                  {chosen.map(p => {
                    const to = way(p);
                    const Kind = to.kind === 'email' ? Mail : MessageCircle;
                    const label = to.kind === 'email' ? 'Open email' : mac ? 'Open text' : 'Copy for a text';
                    return (
                      <li key={p.key} className="flex items-center gap-3 px-4 py-2.5 border-b border-rule last:border-b-0">
                        <Kind size={16} className="text-text-tertiary flex-shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
                            <span className="truncate">{p.name}</span>
                            {done[p.key] && <Check size={14} className="text-accent flex-shrink-0" role="img" aria-label="Done" />}
                          </span>
                          {p.ways.length > 1 ? (
                            <select
                              className="calm-field max-w-full text-xs rounded border border-border-default bg-base text-text-secondary px-1 py-0.5 mt-0.5"
                              aria-label={`How to reach ${p.name}`}
                              value={wayOf[p.key] ?? 0}
                              onChange={e => {
                                const n = Number(e.target.value);
                                setWayOf(cur => ({ ...cur, [p.key]: n }));
                                setDone(({ [p.key]: _, ...rest }) => rest);
                              }}
                            >
                              {p.ways.map((w, i) => <option key={w.address} value={i}>{shown(w)}</option>)}
                            </select>
                          ) : (
                            <span className="block text-xs text-text-secondary truncate">{shown(to)}</span>
                          )}
                        </span>
                        <button
                          className="hearth-ghost-btn !px-3 !py-1.5"
                          disabled={!note.trim()}
                          aria-label={`${label}: ${p.name}`}
                          onClick={() => (to.kind === 'email' ? email([p]) : text(p))}
                        >
                          {label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {byEmail.length > 1 && openToAll(service) && (
                <p className="text-xs text-text-secondary mt-2.5">
                  <button className="text-accent font-medium hover:underline disabled:opacity-50" disabled={!note.trim()} onClick={() => email(byEmail)}>
                    Open one email to all {byEmail.length}
                  </button>
                  {' '}instead. It says "Hi," without a name, and they don't see each other's addresses.
                </p>
              )}
            </div>
            <p className="text-[13px] text-text-primary leading-relaxed mt-3 empty:mt-0" role="status">{said}</p>
            <p className="text-xs text-text-tertiary mt-3">
              OpenExtract doesn't send anything itself, or keep a list of who you invite.
            </p>
            <div className="flex items-center gap-2 mt-4">
              <button className="hearth-ghost-btn mr-auto" onClick={() => { setSaid(''); setStep('who'); }}>Back</button>
              <button className="hearth-ghost-btn" disabled={!note.trim()} onClick={copyNote}>Copy the note</button>
              <button className="hearth-primary-btn" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
