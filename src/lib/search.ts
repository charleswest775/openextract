import type { TimelineEntry } from '../types/timeline';

// How the one search box matches: case and accents don't count ("cafe" finds
// "Café"; a ł that was typed finds only ł), nor does the hyphen inside a word
// ("wifi" finds "Wi-Fi"), every word must appear but in any order, text in
// quotes must appear as written, and a phone number matches however it's
// punctuated, with or without its country code, wherever it's written. The
// engine's own searches go by the same rules for words (python/search_text.py;
// python/tests/fixtures/search.json holds both to it). A word is found inside a
// longer one too ("rad" finds "Fahrrad"), but the search over everything lists
// those after the records where a word starts with it (wordStartsFirst).

const MARKS = /\p{M}/gu;
// Letters that aren't another one with an accent, but are typed as one without them on the keyboard. A ł, ø or đ that
// was typed is meant, and finds only itself. Not ı and ß: their capitals are I and SS, so "ışık" has to find "Işık".
const TYPED_AS: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', ı: 'i', ß: 'ss' };

/** Folded: a text to look in, or what to look for in one. */
interface Folded {
  text: string;
  /** The same with its ł, ø and đ, each where `text` has the plain letter; left out when there are none. */
  exact?: string;
}

function folded(s: string): Folded {
  const exact = s.normalize('NFD').replace(MARKS, '').toLowerCase().replace(/[ıß]/g, c => TYPED_AS[c]);
  const text = exact.replace(/[łøđ]/g, c => TYPED_AS[c]);
  return text === exact ? { text } : { text, exact };
}

/** Lower case, without accents: "Café" → "cafe", "Łukasz" → "lukasz". */
export function fold(s: string): string {
  return folded(s).text;
}

/** Where `text` has `what`, looking from `from` on; -1 if it doesn't. */
function find(text: Folded, what: Folded, from = 0): number {
  let at = text.text.indexOf(what.text, from);
  if (what.exact === undefined || at === -1) return at;
  if (text.exact === undefined) return -1;
  // A ł, ø or đ in it has to be one there too
  const typed = what.exact.split(''), there = text.exact;
  while (at !== -1 && !typed.every((c, k) => c === what.text[k] || c === there[at + k])) at = text.text.indexOf(what.text, at + 1);
  return at;
}

// Hyphens inside a word, the plain one and the two phones put in. Only between letters: dates and numbers keep theirs
const HYPHENS = /[-\u2010\u2011](?<=\p{L}.)(?=\p{L})/gu;
const IN_A_WORD = /[\p{L}\p{N}]/u;
const withoutHyphens = ({ text, exact }: Folded): Folded => ({ text: text.replace(HYPHENS, ''), exact: exact?.replace(HYPHENS, '') });

/** Where a word of `text` starts with `start`, looking from `from` on; -1 if none does. */
function wordStart(text: Folded, start: Folded, from = 0, inAWord = IN_A_WORD): number {
  let at = find(text, start, from);
  while (at > 0 && inAWord.test(text.text[at - 1])) at = find(text, start, at + 1);
  return at;
}

// To tell a word from a part of one. Chinese, Japanese, Thai and the like have no spaces to tell them by: any letter can start one
const SPACED = /(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}])[\p{L}\p{N}]/u;
const atAStart = (text: Folded, what: Folded) => wordStart(text, what, 0, SPACED);
export const startsAWord = (text: string, at: number) => at === 0 || !SPACED.test(text[at - 1]);

/** One thing a query asks for, folded: a word, a phrase in quotes, or a number. */
export interface Term extends Folded {
  /** A word without its hyphens: it finds the words that start with it, written with a hyphen or without ("wifi", "Wi-Fi"). */
  joined?: Folded;
  /** A number's digits, as typed: "(503) 555" → "503555". */
  digits?: string;
  /** A number long enough to find however it's written: the digits to look for in a record's phone numbers. */
  forms?: string[];
  /** Words typed in a row, each on its own, for when they aren't one thing: "503-555-0123 2026", "not answered" or "starred". */
  words?: Term[];
}

// What a call says when you made it and nobody answered (callWords). "answered" alone mustn't find those, as it
// would in the words "not answered", so the two typed together look for this first.
const NOT_ANSWERED = '\u2205';
// What a starred WhatsApp message says, which only the whole word "starred" looks for: "star" is a word like any other.
// Not a star: people write those.
const STARRED = '\ue001';

/** What a search looks through for one record. */
export interface Haystack extends Folded {
  /** The fields folded, then the bare digits of the phone numbers given, which `exact` leaves out. */
  text: string;
  /** `text` without the hyphens inside words; worked out the first time a search needs it. */
  joined: Folded | undefined;
  /** The words of ours among the fields (`added`). */
  added: Folded | undefined;
  /** Where the fields end in `text`. */
  fieldsEnd: number;
  /** The phone numbers given, as they are, one per line. */
  given: string;
  /** Every phone number in the record, given or written in the fields, as digits, one per line; worked out the first time a search needs it. */
  numbers: string | undefined;
}

// Shorter numbers ("2026", "555") match as written or inside a contact's number;
// from 6 digits on, a number also matches inside any phone number in the record,
// however that one is punctuated.
const LONG_NUMBER = 6;

// The spaces and dashes people and phones put inside numbers, besides the plain ones
const SPACES = ' \u00a0\u2007\u2009\u202f';
const DASHES = '\\-\u2010-\u2015\u2212';

// A query word that's a number: only digits and + ( ) . or a dash
const NUMBER_CHARS = new RegExp(`^[+\\d\\s().${DASHES}]+$`);

const digitCount = (s: string) => s.replace(/\D/g, '').length;

// Country codes are 1 to 3 digits, and their first digits say which:
// +1 and +7 are one digit, these are two, every other is three.
const TWO_DIGIT_CODE = /^(?:2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;

/**
 * A phone number's digits and, when it's written with its country code, the
 * rest of it: "+44 (0)20 7946 0958" → 442079460958 and 2079460958,
 * "1-503-555-0123" → 15035550123 and 5035550123.
 */
function readNumber(n: string): { digits: string; rest: string | null } {
  const abroad = /^\s*(?:\+|00)/.test(n);
  let digits = (abroad ? n.replace('(0)', '') : n).replace(/\D/g, '');
  if (!abroad) {
    // North American numbers are often written with their 1 and no +
    return { digits, rest: digits.length === 11 && digits[0] === '1' ? digits.slice(1) : null };
  }
  if (digits.startsWith('00')) digits = digits.slice(2);
  const code = digits[0] === '1' || digits[0] === '7' ? 1 : TWO_DIGIT_CODE.test(digits) ? 2 : 3;
  return { digits, rest: digits.slice(code) };
}

// The same number saved with and without its country code should find each
// other, like the calls fix in ios-backup-core: at home most countries dial a 0
// in place of the country code (+33 6 12 34 56 78 is 06 12 34 56 78), and North
// America dials the rest as is (+1 503 555 0123 is 503-555-0123).

/** A saved number as kept for searching: its digits, and as dialled at home when that isn't already in them. */
function savedForms(n: string): string[] {
  const { digits, rest } = readNumber(n);
  return rest && rest[0] !== '0' && digits[0] !== '1' ? [digits, '0' + rest] : [digits];
}

/** What to look for to find a typed number: its digits, or with a country code, the rest with or without a 0 in front. */
function typedForms(n: string): string[] {
  const { digits, rest } = readNumber(n);
  if (!rest || rest.length < LONG_NUMBER) return [digits];
  return rest[0] === '0' ? [rest] : [rest, '0' + rest];
}

// A phone number written in text: digits with one space, dot, slash, dash or
// bracket between groups, and an area code in brackets only at the start or
// after the country code: "(503) 555-0123", "+1 (503) 555-0123", "030/1234567".
const SEP = `[./${SPACES}${DASHES}]`;
const NUMBER_IN_TEXT = new RegExp(`(?:\\+?\\d{1,3}${SEP}?)?\\(?\\d+(?:(?:\\)[${SPACES}]?|${SEP})\\d+)*`, 'g');
const SPACE = new RegExp(`[${SPACES}]`);

/** Where phone numbers (7 to 15 digits) are written in `text`, as [start, end) ranges. */
function numbersIn(text: string): [number, number][] {
  const found: [number, number][] = [];
  NUMBER_IN_TEXT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NUMBER_IN_TEXT.exec(text))) {
    if (m[0].length < 7) continue;
    const count = digitCount(m[0]);
    if (count < 7) continue;
    if (count <= 15) {
      found.push([m.index, m.index + m[0].length]);
      continue;
    }
    // Longer than any phone number: several in a row, like "503-555-0123 503-555-0199"
    let at = m.index;
    for (const piece of m[0].split(SPACE)) {
      const n = digitCount(piece);
      if (n >= 7 && n <= 15) found.push([at, at + piece.length]);
      at += piece.length + 1;
    }
  }
  return found;
}

/** One word or number of a query as a term. */
function term(word: string): Term {
  const typed = folded(word), { text } = typed;
  if (!NUMBER_CHARS.test(word)) return { ...typed, joined: withoutHyphens(typed) };
  const digits = word.replace(/\D/g, '');
  if (digits.length < 3) return { text };
  if (digits.length < LONG_NUMBER) return { text, digits };
  return { text, digits, forms: typedForms(word) };
}

/**
 * The words of a query, folded; text in quotes stays one phrase, and a phone
 * number typed with spaces stays one number ("+1 503 555 0123").
 */
export function parseQuery(query: string): Term[] {
  const terms: Term[] = [];
  // Words in a row made only of digits and + ( ) . or a dash
  let run: string[] = [];
  const endRun = () => {
    const joined = run.join(' ');
    const count = digitCount(joined);
    // One number when it starts like one, or is too long to be a couple of years or codes
    if (run.length > 1 && count <= 15 && (/^[+(]/.test(joined) || count >= 9)) {
      const t = term(joined);
      // Unless it starts with +, it may be numbers side by side instead ("97201 97202"), which match one by one
      if (joined[0] !== '+') t.words = run.map(term);
      terms.push(t);
    } else for (const word of run) terms.push(term(word));
    run = [];
  };
  const re = /"([^"]*)"?|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query))) {
    const word = m[2];
    if (word !== undefined && NUMBER_CHARS.test(word)) {
      if (word.startsWith('+')) endRun();
      run.push(word);
      continue;
    }
    endRun();
    if (word !== undefined) terms.push(term(word));
    else {
      const phrase = folded((m[1] ?? '').trim());
      if (phrase.text) terms.push(phrase);
    }
  }
  endRun();
  const at = terms.findIndex((t, i) => t.text === 'not answered' || (t.text === 'answered' && terms[i - 1]?.text === 'not'));
  if (at !== -1) {
    const from = terms[at].text === 'answered' ? at - 1 : at;
    terms.splice(from, at - from + 1, { text: NOT_ANSWERED, words: terms.slice(from, at + 1) });
  }
  return terms.map(t => (t.text === 'starred' ? { text: STARRED, words: [t] } : t));
}

/** A field of words that aren't in the record but say what it is ("voicemail"): found only from where one starts, or "email" would find every voicemail. */
interface Added { added: string }
export const added = (words: string): Added => ({ added: words });
type Field = string | Added | null | undefined;
const isText = (f: Field): f is string => typeof f === 'string' && f !== '';

/**
 * What a search looks through, built once per record: the fields folded, then
 * the phone numbers given as bare digits. Every phone number in it, given or
 * written in the fields, is worked out only when a search asks for one.
 */
export function haystack(fields: Field[], numbers: (string | null | undefined)[] = []): Haystack {
  const { text: fieldText, exact } = folded(fields.filter(isText).join('\n'));
  const ours = fields.flatMap(f => (f && typeof f === 'object' && f.added) || []).join('\n');
  let text = fieldText;
  let given = '';
  for (const n of numbers) {
    if (!n || digitCount(n) < 3) continue;
    given = given ? `${given}\n${n}` : n;
    text += '\n' + n.replace(/\D/g, '');
  }
  return { text, exact, joined: undefined, added: ours ? folded(ours) : undefined, fieldsEnd: fieldText.length, given, numbers: undefined };
}

/** The record's phone numbers, worked out the first time a search asks for them. */
function numbersOf(hay: Haystack): string {
  if (hay.numbers === undefined) {
    const written = hay.text.slice(0, hay.fieldsEnd);
    const forms: string[] = [];
    for (const [start, end] of numbersIn(written)) forms.push(...savedForms(written.slice(start, end)));
    if (hay.given) for (const n of hay.given.split('\n')) forms.push(...savedForms(n));
    hay.numbers = forms.join('\n');
  }
  return hay.numbers;
}

/** `where`: how to look for it, anywhere or only where a word starts. A number counts anywhere. */
function hasTerm(hay: Haystack, t: Term, where: (text: Folded, what: Folded) => number = find): boolean {
  if (where(hay, t) !== -1) return true;
  if (t.joined !== undefined && wordStart(hay.joined ??= withoutHyphens(hay), t.joined) !== -1) return true;
  if (hay.added !== undefined && wordStart(hay.added, t.joined ?? t) !== -1) return true;
  if (t.digits !== undefined) {
    if (hay.text.includes(t.digits)) return true;
    if (t.forms !== undefined) {
      const numbers = numbersOf(hay);
      if (numbers !== '' && t.forms.some(f => numbers.includes(f))) return true;
    }
  }
  // Not one number here: each of the numbers typed side by side
  return t.words !== undefined && t.words.every(w => hasTerm(hay, w, where));
}

/** Whether every term appears in the haystack. No terms matches everything. */
export function matchesTerms(hay: Haystack, terms: Term[]): boolean {
  return terms.every(t => hasTerm(hay, t));
}

/**
 * Found records, with those where a word starts with what was typed before those that only have it inside one:
 * "cat" in "the cat", then in "vacation". Within each, the order they came in.
 */
export function wordStartsFirst<T>(found: T[], hayOf: (record: T) => Haystack, terms: Term[]): T[] {
  const first: T[] = [], inside: T[] = [];
  for (const record of found) (terms.every(t => hasTerm(hayOf(record), t, atAStart)) ? first : inside).push(record);
  return inside.length === 0 || first.length === 0 ? found : [...first, ...inside];
}

/** Whether a name has every word typed, each as a whole word: "halloween" in "Halloween 2024", "hal" not. */
export function hasWholeWords(name: string, query: string): boolean {
  const text = folded(name), terms = parseQuery(query);
  const whole = (t: Term): boolean => {
    for (let at = wordStart(text, t, 0, SPACED); at !== -1; at = wordStart(text, t, at + 1, SPACED)) {
      if (!SPACED.test(text.text[at + t.text.length] ?? '')) return true;
    }
    return !!t.words?.every(whole);
  };
  return terms.length > 0 && terms.every(whole);
}

// A field that's one phone number, like a contact's "+1 (503) 555-0123" or "030/1234567": on one line, 3 to 15 digits
const NUMBER_FIELD = new RegExp(`^[+\\d()./${SPACES}${DASHES}]+$`);
const isNumber = (f: Field): f is string => {
  if (!isText(f) || !NUMBER_FIELD.test(f)) return false;
  const count = digitCount(f);
  return count >= 3 && count <= 15;
};

// A WhatsApp chat's own address ("120363…@g.us") isn't a phone number, and its digits shouldn't match one.
// The same test as people.ts isWhatsAppAddress (this file stays free of imports).
const WHATSAPP_ADDRESS = /@(?:s\.whatsapp\.net|g\.us|lid|broadcast|newsletter)$/i;
const isWhatsAppAddress = (f: Field) => isText(f) && WHATSAPP_ADDRESS.test(f.trim());

/**
 * Whether a query matches these fields: `matches('bread', note.title, note.body)`.
 * A WhatsApp chat's address among them is never searched: no one types it, and
 * "612" would find a group whose address happens to have those digits in it.
 */
export function matches(query: string, ...fields: Field[]): boolean {
  const terms = parseQuery(query);
  return terms.length === 0 || matchesTerms(fieldsText(fields), terms);
}

/** What `matches` looks through for these fields. */
export function fieldsText(fields: Field[]): Haystack {
  const searched = fields.filter(f => !isWhatsAppAddress(f));
  return haystack(searched, searched.filter(isNumber));
}

const entryText = new WeakMap<TimelineEntry, Haystack>();

// What a WhatsApp message without words was, so "whatsapp photo" finds the photos
const WHATSAPP_KINDS: Record<string, string> = {
  image: 'photo', video: 'video', audio: 'audio', gif: 'gif', sticker: 'sticker',
  shared_location: 'location', live_location: 'live location', contact: 'contact card',
  poll: 'poll', document: 'document', link: 'link', view_once: 'view once',
};

/**
 * The words a call is found by (`added`), in Calls, on the Timeline and on someone's page: "outgoing" finds every call
 * you made, answered or not, "incoming" every one that came in, "missed" only those of them that weren't answered, and
 * "not answered" those of yours (calls.ts says what each is called). `status` is the call history's, `what` "call" or "whatsapp call".
 */
export function callWords(direction: string, status: string, what = 'call'): string {
  const words = [`${direction} ${what}`];
  if (status === 'missed') words.push(direction === 'outgoing' ? NOT_ANSWERED : `missed ${what}`);
  else if (status === 'answered') words.push('answered');
  return words.join('\n');
}

// Words for what kind of record it is, so "missed", "voicemail" or "screenshot" find them
function kindWords(e: TimelineEntry): string {
  switch (e.type) {
    case 'call': return callWords(e.call!.direction, e.call!.status);
    case 'voicemail': return 'voicemail';
    case 'message': return e.message?.photos ? 'photo' : '';
    case 'photo': return e.photo!.duration > 0 || e.photo!.kind === 'video' ? 'video' : `${e.photo!.kind.replace('_', ' ')} photo`;
    case 'whatsapp': {
      const w = e.whatsapp;
      if (!w) return 'whatsapp';
      const words = ['whatsapp'];
      if (w.call) {
        words.push(callWords(w.call.direction, w.call.outcome === 'no_answer' ? 'missed' : w.call.outcome, 'whatsapp call'));
        if (w.call.isVideo !== null) words.push(w.call.isVideo ? 'video call' : 'voice call');
      } else if (w.messageType === 'call') {
        words.push('whatsapp call');
      }
      const kind = WHATSAPP_KINDS[w.messageType];
      if (kind) words.push(kind);
      if (w.starred) words.push(STARRED);
      return words.join(' ');
    }
    default: return '';
  }
}

/** Everything about one timeline record that a search can find, cached. */
export function searchText(e: TimelineEntry): Haystack {
  let hay = entryText.get(e);
  if (hay === undefined) {
    hay = haystack(
      [
        e.contactName,
        e.message?.text, e.message?.conversationName,
        e.whatsapp?.text, e.whatsapp?.conversationName, e.whatsapp?.eventText?.replace(', not answered', ''), e.whatsapp?.attachmentLabel,
        // Who said it in a group ("me" isn't a name to search by)
        e.message?.isGroup && !e.message.isFromMe ? e.message.sender : null,
        e.whatsapp && !e.whatsapp.isFromMe ? e.whatsapp.sender : null,
        added(kindWords(e)),
        e.call?.app,
        e.photo?.filename,
        e.voicemail?.transcript,
        e.note?.title, e.note?.folder, e.note?.body,
        e.browser?.title, e.browser?.domain, e.browser?.url,
      ],
      [isWhatsAppAddress(e.contactIdentifier) ? null : e.contactIdentifier, e.voicemail?.phoneNumber],
    );
    entryText.set(e, hay);
  }
  return hay;
}

/** Where the terms appear in `text`, as sorted, non-overlapping [start, end) ranges. */
export function highlightRanges(text: string, terms: Term[]): [number, number][] {
  if (!text || terms.length === 0) return [];
  // Fold one character at a time, remembering where each folded character came from
  const all = { text: '', exact: '' };
  const from: number[] = [];
  let i = 0;
  for (const ch of text) {
    const f = folded(ch);
    all.text += f.text;
    all.exact += f.exact ?? f.text;
    for (let k = 0; k < f.text.length; k++) from.push(i);
    i += ch.length;
  }
  from.push(text.length);
  // Where the folded character before `k` ends: "ß" is two folded ones
  const endOf = (k: number) => {
    while (from[k] === from[k - 1]) k++;
    return from[k];
  };

  const ranges: [number, number][] = [];
  const mark = (what: Folded) => {
    for (let at = find(all, what); at !== -1; at = find(all, what, at + what.text.length)) {
      ranges.push([from[at], endOf(at + what.text.length)]);
    }
  };
  // A word written with a hyphen where the search has none, or the other way round: all of it
  const hyphens = Array.from(all.text.matchAll(HYPHENS), m => m.index!);
  const joined = withoutHyphens(all);
  const markJoined = (what: Folded) => {
    const { length } = what.text;
    // Where a character of `joined` is in `all`
    const place = (k: number) => hyphens.reduce((at, hyphen) => (hyphen <= at ? at + 1 : at), k);
    for (let at = wordStart(joined, what); at !== -1; at = wordStart(joined, what, at + length)) {
      ranges.push([from[place(at)], endOf(place(at + length - 1) + 1)]);
    }
  };
  let written: [number, number][] | undefined;
  const markTerm = (t: Term) => {
    const before = ranges.length;
    mark(t);
    if (t.joined) markJoined(t.joined);
    if (t.digits !== undefined && t.digits !== t.text) mark({ text: t.digits });
    // A number written another way: mark the digits typed, or all of it when it matched without its country code
    if (t.forms) {
      if (!written) written = numbersIn(all.text);
      for (const [start, end] of written) {
        const at: number[] = [];
        for (let k = start; k < end; k++) if (all.text[k] >= '0' && all.text[k] <= '9') at.push(k);
        const d = at.map(k => all.text[k]).join('').indexOf(t.digits!);
        if (d !== -1) ranges.push([from[at[d]], from[at[d + t.digits!.length - 1] + 1]]);
        else if (savedForms(all.text.slice(start, end)).some(f => t.forms!.some(q => f.includes(q)))) ranges.push([from[start], from[end]]);
      }
    }
    // Not one number here: each of its words
    if (t.words && ranges.length === before) t.words.forEach(markTerm);
  };
  terms.forEach(markTerm);
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
