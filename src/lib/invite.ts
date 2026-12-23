import type { AddressCard } from '../hooks/useTimeline';
import { SITE_URL, usableEmail } from './feedback';
import { normPhone } from './people';

/**
 * "Invite friends and family": who can be invited from an open backup's address book, and
 * the note they get (components/explore/InviteDialog.tsx).
 *
 * OpenExtract sends nothing. Each invite is a draft in the person's own email (a mailto: link
 * for an email app, or their webmail's compose page in the browser) or, on a Mac, in Messages
 * (an sms: link), which they look over and send themselves.
 * Nobody is picked for them, and who they invite isn't kept or logged anywhere. The link in
 * the note is the plain site address, the same for everyone, so no invite can be traced.
 */

/** Most people picked at one time: friends and family, not a mailing list. */
export const INVITE_MAX = 20;
/** Longest note the box takes. */
export const INVITE_NOTE_MAX = 1500;

export const INVITE_SUBJECT = "A free way to save what's on your iPhone";
/** The note to start from. The greeting ("Hi Sam,") goes above it, a different one for each person. */
export const INVITE_NOTE = `I've been using OpenExtract, and I thought you'd find it useful too. It saves the messages, photos, voicemails and more from an iPhone onto your computer, where you can read them, search them and keep them.

It's free, for Mac, Windows and Linux:
${SITE_URL}`;

/** Windows cuts a link off at about 2,080 characters (ShellExecute), so none is made longer than this. */
export const DRAFT_LINK_MAX = 2000;

export interface InviteWay {
  kind: 'email' | 'phone';
  /** As the card has it. */
  address: string;
}

export interface Invitee {
  key: string;
  name: string;
  /** What the note calls them ("Sam"), or '' when the card has nothing that reads as a name. */
  greeting: string;
  /** Every way to reach them, email first. Never empty. */
  ways: InviteWay[];
}

// Before a surname these aren't what anyone is called on their own: "Hi Aunt Linda,", not "Hi Aunt,"
const NOT_ALONE = new Set([
  'dr', 'mr', 'mrs', 'ms', 'miss', 'prof', 'professor', 'rev', 'father', 'sister', 'brother',
  'aunt', 'auntie', 'aunty', 'uncle', 'cousin',
]);

/** A name as a letter would write it: without emoji, "(work)" or what comes after a comma. */
function spoken(name: string): string {
  const kept = name.replace(/\([^)]*\)/g, ' ').split(',')[0]
    // (an emoji's invisible variation marks count as \p{M}, so they're named)
    .replace(/[\uFE0E\uFE0F]|[^\p{L}\p{M}\p{N}\s.'’&-]/gu, '').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(kept) ? kept : '';
}

/** What to call someone: their first name, or the whole name when that isn't one by itself. */
export function greetingFor(card: Pick<AddressCard, 'first_name' | 'last_name'>): string {
  const first = spoken(card.first_name ?? '');
  const last = spoken(card.last_name ?? '');
  if (!first) return last;
  return NOT_ALONE.has(first.toLowerCase().replace(/\.$/, '')) && last ? `${first} ${last}` : first;
}

/** An email address a draft can be made to: a comma or semicolon would make it two people's. */
function emailable(address: string): boolean {
  return usableEmail(address) && !/[,;]/.test(address);
}

/** A phone number as a text's link needs it ("+15035550123"), or null for one that can't be texted. */
export function textNumber(phone: string): string | null {
  // "ext. 5", "1-800-FLOWERS", pauses and star codes aren't numbers to text
  if (/[\p{L}*#,;]/u.test(phone)) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return /^\D*\+/.test(phone) ? `+${digits}` : digits;
}

/**
 * Everyone in the address book an invite could go to, most in touch first (`inTouch` says how
 * much), then by name. Cards with only a company name are left out, and so is anyone with no
 * email address or phone number. Cards with the same name are one person, as on People.
 */
export function inviteesFrom(cards: AddressCard[], inTouch: (card: AddressCard) => number = () => 0): Invitee[] {
  const byName = new Map<string, { who: Invitee; total: number; seen: Set<string> }>();
  for (const card of cards) {
    const name = [card.first_name, card.last_name].map(s => (s ?? '').trim()).filter(Boolean).join(' ');
    if (!name) continue;
    const ways: InviteWay[] = [
      ...card.emails.map(e => e.trim()).filter(emailable).map(address => ({ kind: 'email' as const, address })),
      ...card.phones.map(p => p.trim()).filter(p => textNumber(p)).map(address => ({ kind: 'phone' as const, address })),
    ];
    if (ways.length === 0) continue;
    const key = name.toLowerCase();
    let person = byName.get(key);
    if (!person) {
      person = { who: { key, name, greeting: greetingFor(card), ways: [] }, total: 0, seen: new Set() };
      byName.set(key, person);
    }
    for (const way of ways) {
      const id = way.kind === 'email' ? way.address.toLowerCase() : normPhone(way.address);
      if (person.seen.has(id)) continue;
      person.seen.add(id);
      person.who.ways.push(way);
    }
    person.total = Math.max(person.total, inTouch(card));
  }
  const people = [...byName.values()];
  for (const { who } of people) who.ways.sort((a, b) => Number(a.kind === 'phone') - Number(b.kind === 'phone'));
  return people.sort((a, b) => b.total - a.total || a.who.name.localeCompare(b.who.name)).map(p => p.who);
}

/** The whole note: "Hi Sam," and what the person wrote. */
export function inviteText(greeting: string, note: string): string {
  return `${greeting ? `Hi ${greeting},` : 'Hi,'}\n\n${note.trim()}`;
}

// Half of an emoji (which a cut-off paste can leave) can't be put in a link at all
const inLink = (text: string) => encodeURIComponent(text.replace(/\p{Surrogate}/gu, '').replace(/\r?\n/g, '\r\n'));
const addressInLink = (email: string) => encodeURIComponent(email.trim()).replace(/%40/g, '@');

export interface Draft {
  url: string;
  /** The note didn't fit in a link: the draft opens without it, and it has to be pasted in. */
  withoutNote: boolean;
}

/** Where someone writes their email. Many people have only webmail, and no email app set up. */
export const EMAIL_SERVICES = [
  { id: 'gmail', label: 'Gmail' },
  { id: 'outlook', label: 'Outlook.com' },
  { id: 'yahoo', label: 'Yahoo' },
  { id: 'app', label: 'My email app' },
] as const;
export type EmailService = (typeof EMAIL_SERVICES)[number]['id'];

const mailto = (to: string[], text: string | null) => (to.length === 1
  ? `mailto:${addressInLink(to[0])}?`
  : `mailto:?bcc=${to.map(addressInLink).join(',')}&`)
  + `subject=${inLink(INVITE_SUBJECT)}${text === null ? '' : `&body=${inLink(text)}`}`;

/**
 * How each one's draft opens, tried by hand on 2026-12-22. electron/main.ts opens only links
 * that start like these. Outlook.com gets the whole mailto: link, because its own to, subject
 * and body fields come with a bcc that it drops without a word. Yahoo asked for a sign-in, so
 * what it does after that wasn't seen (openToAll, noteMayBeMissing).
 */
const LINKS: Record<EmailService, (to: string[], text: string | null) => string> = {
  app: mailto,
  gmail: (to, text) => `https://mail.google.com/mail/?view=cm&fs=1&${to.length === 1 ? 'to' : 'bcc'}=${to.map(addressInLink).join(',')}`
    + `&su=${inLink(INVITE_SUBJECT)}${text === null ? '' : `&body=${inLink(text)}`}`,
  outlook: (to, text) => `https://outlook.live.com/mail/0/deeplink/compose?mailtouri=${encodeURIComponent(mailto(to, text))}`,
  yahoo: ([to], text) => `https://compose.mail.yahoo.com/?to=${addressInLink(to)}&subject=${inLink(INVITE_SUBJECT)}${text === null ? '' : `&body=${inLink(text)}`}`,
};

/** Whether one email can go to several people in Bcc. Not Yahoo: if it dropped them, nobody would be on it. */
export const openToAll = (service: EmailService | null): boolean => service !== 'yahoo';
/** Whether the note is worth copying as well, in case the draft opens without it. */
export const noteMayBeMissing = (service: EmailService): boolean => service === 'yahoo';

/** An email draft to one person, or to several who don't see each other's addresses (Bcc, see openToAll). */
export function emailDraft(service: EmailService, to: string[], text: string): Draft {
  if (to.length > 1 && !openToAll(service)) throw new Error(`One email to several people can't open in ${service}`);
  const url = LINKS[service](to, text);
  return url.length <= DRAFT_LINK_MAX ? { url, withoutNote: false } : { url: LINKS[service](to, null), withoutNote: true };
}

// Which one they picked, remembered on this computer for next time: a word from the list, nothing else.
const SERVICE_KEY = 'invite-email';
export function savedEmailService(): EmailService | null {
  try {
    const saved = window.localStorage.getItem(SERVICE_KEY);
    return EMAIL_SERVICES.find(s => s.id === saved)?.id ?? null;
  } catch {
    return null;
  }
}
export function saveEmailService(service: EmailService) {
  try { window.localStorage.setItem(SERVICE_KEY, service); } catch { /* asked again next time */ }
}

/** A text in the Mac's Messages, or null for a number that can't be texted. */
export function textDraft(phone: string, text: string): string | null {
  const number = textNumber(phone);
  return number && `sms:${number}&body=${inLink(text)}`;
}

// ── Opening the window from elsewhere ────────────────────────────────────────

let host: (() => void) | null = null;

/** An open backup registers how to open its invite window; the returned function unregisters it. */
export function setInviteHost(open: () => void): () => void {
  host = open;
  return () => { if (host === open) host = null; };
}

/** Opens the invite window, or null when no backup is open to pick people from. */
export function inviteHost(): (() => void) | null {
  return host;
}
