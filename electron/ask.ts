/**
 * Ask: questions about the open backup, answered by Claude through openextract.app.
 *
 * Only a build that carries OpenExtract AI's ask server shows Ask (available() below).
 *
 * The backup's tools come from that ask server, one per conversation, which OpenExtract starts and
 * talks MCP to over stdin and stdout. It reads only the backup open here, never changes it, and gets
 * the backup's password (for an encrypted one) on its first line, never on the command line or in
 * the environment. Claude gets those tools and nothing else: no files, no shell, no web.
 *
 * Claude is reached through openextract.app's relay (website/static/api/_lib/ask.js), which holds the
 * Claude API key: no key is in the app, and no Claude account is needed. Each question starts at the
 * relay (/question), which counts it: 3 free on each computer, then a key's questions (30 with each
 * $29 key). It answers with the question's pass, which the Claude SDK sends instead of an API key
 * for that question's turns, and a token the ask server checks on every tool call. A question Claude
 * never answered is given back (/status, `unanswered`).
 *
 * What this computer keeps (ask.json in the app's settings folder): a random id for the computer, the
 * keys entered here, when the notice about Anthropic was read, and for the one "Was Ask useful?" card,
 * how many questions were answered (up to 3, then it stops counting) and whether the card was sent or
 * closed. Nothing of the conversation is written to disk or logged: the ask server works in a temporary
 * folder that is deleted when the conversation ends, and the relay keeps only counts.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
import type Anthropic from '@anthropic-ai/sdk';

/** The Claude SDK, loaded the first time Ask is used, so an app that never asks never loads it. */
let sdk: typeof Anthropic | undefined;
function loadSdk(): typeof Anthropic {
  if (!sdk) {
    const mod = require('@anthropic-ai/sdk');
    sdk = mod.default ?? mod;
  }
  return sdk as typeof Anthropic;
}

/** The model the relay answers with (it chooses; this is what the app asks for and shows). */
export const ASK_MODEL = 'claude-opus-5-5';
const EFFORT = 'medium';
const MAX_TOKENS = 16000;
/** The relay stops a question sooner (25 turns for a free one, 40 with a key): this is in case it doesn't. */
const MAX_TURNS = 40;
/** A conversation longer than this (as JSON) starts afresh at the next question: openextract.app takes
 *  requests up to 4.5 MB, pictures included, and each turn sends the conversation so far. */
const HISTORY_CHARS = 2_500_000;
/** The relay takes a tool result's text up to 400,000 characters. */
const RESULT_CHARS = 390_000;
/** How long the ask server may take to open the backup (a large encrypted one takes a while), and a tool. */
const OPEN_TIMEOUT_MS = 10 * 60_000;
const TOOL_TIMEOUT_MS = 5 * 60_000;

export const ASK_PROMPT = [
  'You are the Ask panel inside OpenExtract, answering the person\'s questions about their own iPhone backup',
  'through the OpenExtract tools. Their backup is already open: don\'t look for another one. Answer from the',
  'backup only, and say when something isn\'t in it. Name the people, dates and places you found, and keep',
  'answers short and plain unless asked for more. Keep plans apart from what happened. You can\'t save files,',
  'open apps or use the computer: you only have the backup tools. When a question names a time such as last',
  'weekend, yesterday or this year, work out the dates from today\'s date below and say which dates you used;',
  'if they fall outside what the backup holds, say so and offer the nearest period it does hold. When you',
  'mention a particular message, photo, voicemail, call, note or calendar event, put its ref in square brackets',
  'right after it, exactly as the tools gave it, like [vm:9]: the panel shows the item itself there (the photo,',
  'the voicemail to play, the message). Pick the few most telling items rather than citing everything, and',
  'don\'t explain refs or list them on their own.',
].join(' ');

/** Tools the panel doesn't offer: picking another backup, saving files, the add-on's own viewer and keys. */
const HIDDEN_TOOLS = new Set(['list_backups', 'open_backup', 'save_person', 'save_photos', 'show_photos', 'activate']);

const TOOL_LABELS: Record<string, string> = {
  backup_overview: "Checking what's in the backup", timeline: 'Looking at those days', find_people: 'Looking up people',
  rank_people: 'Ranking people', contact_history: 'Looking at your history with someone', search: 'Searching',
  read_conversation: 'Reading a conversation',
  open_ref: 'Opening an item', list_calls: 'Looking at calls', list_voicemails: 'Checking voicemail',
  list_notes: 'Looking at notes', read_note: 'Reading a note', list_events: 'Looking at the calendar',
  list_photos: 'Looking at photos', view_photos: 'Looking at photos', view_photo: 'Looking at a photo',
};

/** A key's place in openextract.app's count, or what's wrong with it. */
export interface AskKeyStanding {
  id?: string;
  kind?: string;
  name?: string;
  /** "JN35-Q4HN", or null for a key that works for any iPhone */
  phone?: string | null;
  until?: string | null;
  left?: number;
  of?: number;
  problem?: string;
}

/** Where this computer and its keys stand for one iPhone, as openextract.app says (/api/ask/status). */
export interface AskStanding {
  free: { left: number; of: number };
  keys: AskKeyStanding[];
  /** What the next question would use: a key's, a free one, or none (`message` says why). */
  next: 'key' | 'free' | null;
  /** "key_used", "free_used", "free_network", or "free_closed" (this round's free questions are gone, on every computer) */
  why: string | null;
  message: string | null;
  /** Where to buy a key for this iPhone, with its phone code filled in. */
  buy: string;
  price: string;
  key_questions: number;
}

export type AskEvent =
  | { type: 'text'; text: string }
  | { type: 'text_start' }
  | { type: 'tool'; name: string; label: string }
  | { type: 'done'; seconds: number; turns?: number; tools: number; isError: boolean; model?: string }
  | { type: 'error'; message: string }
  /** A question started or was given back: what's left now. */
  | { type: 'standing'; standing: AskStanding }
  /** No question can be asked now: why, and how to get more. */
  | { type: 'limit'; message: string; standing: AskStanding | null }
  /** The conversation got too long to send: this question starts it afresh. */
  | { type: 'fresh' }
  /** The answer that just ended makes it time to ask, once, whether Ask was useful. */
  | { type: 'survey' };

export interface AskSuggestion {
  /** Which question it is, whatever dates its text has. */
  id: string;
  text: string;
  /** One of the few shown first. */
  featured?: boolean;
}

export interface AskBackup {
  backupDir: string;
  /** When the backup was made (an ISO date), for the questions offered before Ask has read the backup. */
  made?: string | null;
  /** The password the backup was opened with in OpenExtract (an encrypted one). */
  password?: string | null;
  /** The iPhone's unique ID (Info.plist's), for its phone code. */
  udid?: string | null;
}

// ── Phone codes and keys ───────────────────────────────────────────────────

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The phone code of the iPhone with this unique ID ("JN35Q4HN"), as OpenExtract AI makes it
 *  (access.phone_code): the first 40 bits of a SHA-256, in Crockford's base32. */
export function phoneCode(udid: unknown): string | null {
  const id = String(udid ?? '').trim().toUpperCase();
  if (!id) return null;
  const n = crypto.createHash('sha256').update(`openextract-ai phone v1:${id}`, 'utf8').digest().readUIntBE(0, 5);
  let code = '';
  for (let i = 7; i >= 0; i--) code += CROCKFORD[Math.floor(n / 2 ** (5 * i)) % 32];
  return code;
}

/** "JN35-Q4HN". */
export function showCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The key in what was pasted ("Here is my OpenExtract AI key: OEAI1-…", line breaks and all), or null. */
export function keyIn(text: unknown): string | null {
  const m = /OEAI1-[A-Za-z0-9_-]{40,}/i.exec(String(text ?? '').replace(/[\s\u200b-\u200d\ufeff]+/g, ''));
  return m ? `OEAI1-${m[0].slice(6)}` : null;
}

/** The phone code a key names (unchecked: openextract.app checks it), null for any iPhone, undefined if unreadable. */
export function keyPhone(key: string): string | null | undefined {
  try {
    const raw = Buffer.from(key.slice(6), 'base64url');
    const fields = JSON.parse(raw.subarray(0, raw.length - 64).toString('utf8'));
    return typeof fields?.p === 'string' ? fields.p : fields?.p == null ? null : undefined;
  } catch {
    return undefined;
  }
}

/** The panel asks "Was Ask useful?" once, after this many answers on this computer. */
export const SURVEY_AFTER = 3;

/** What this computer keeps for Ask: a random id for the computer, the keys entered here, when the
 *  notice about Anthropic was read, and what the "Was Ask useful?" card needs. */
interface AskState {
  install: string;
  keys: string[];
  notice: string | null;
  /** Questions answered here, up to SURVEY_AFTER: nothing is counted past that. */
  answered: number;
  /** How the card ended, or null while it hasn't. */
  survey: 'sent' | 'dismissed' | null;
}

class AskAccount {
  private file: string;
  private state: AskState | null = null;

  constructor(file: string) {
    this.file = file;
  }

  read(keep = true): AskState {
    if (this.state) return this.state;
    let saved: any = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      saved = null;
    }
    const good = typeof saved?.install === 'string' && /^[0-9a-f]{32}$/.test(saved.install);
    this.state = {
      install: good ? saved.install : crypto.randomBytes(16).toString('hex'),
      keys: Array.isArray(saved?.keys) ? saved.keys.filter((k: unknown) => typeof k === 'string' && keyIn(k) === k) : [],
      notice: typeof saved?.notice === 'string' ? saved.notice : null,
      answered: Number.isInteger(saved?.answered) && saved.answered > 0 ? Math.min(saved.answered, SURVEY_AFTER) : 0,
      survey: saved?.survey === 'sent' || saved?.survey === 'dismissed' ? saved.survey : null,
    };
    if (!good && keep) this.save();
    return this.state;
  }

  update(change: (state: AskState) => void) {
    const kept = this.read();
    // Another copy of the app may have written since this one read it: never lose a key it added
    this.state = null;
    const disk = this.read(false);
    this.state = { ...kept, keys: [...new Set([...kept.keys, ...disk.keys])], notice: kept.notice ?? disk.notice,
      answered: Math.max(kept.answered, disk.answered), survey: kept.survey ?? disk.survey };
    change(this.state);
    this.save();
  }

  /** What's kept, if anything. Unlike read(), this never makes the computer's id: the panel opens by
   *  itself beside a backup, and someone who never uses Ask shouldn't get one. */
  private peek(): Partial<AskState> | null {
    if (this.state) return this.state;
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  /** Whether the notice was read on this computer. */
  noticeRead(): boolean {
    return typeof this.peek()?.notice === 'string';
  }

  /** Whether "Was Ask useful?" is waiting for an answer: enough questions answered, and not sent or closed. */
  surveyDue(): boolean {
    const kept = this.peek();
    return !kept?.survey && Number(kept?.answered) >= SURVEY_AFTER;
  }

  /** Counts an answered question. True for the one that makes the card due. */
  countAnswer(): boolean {
    const { survey, answered } = this.read();
    if (survey || answered >= SURVEY_AFTER) return false;
    this.update(state => { state.answered++; });
    return this.surveyDue();
  }

  /** The keys to send for this iPhone: its own, and those for any iPhone. */
  keysFor(phone: string): string[] {
    return this.read().keys.filter(k => {
      const p = keyPhone(k);
      return p === null || p === phone;
    }).slice(0, 8);
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.state, null, 2));
      fs.renameSync(temp, this.file);
    } catch {
      // kept for this run only
    }
  }
}

// ── openextract.app's relay ────────────────────────────────────────────────

export const RELAY_URL = 'https://www.openextract.app/api/ask';

/** Where Ask's questions go: openextract.app, or in development OPENEXTRACT_ASK_RELAY (a local relay with a
 *  stand-in Claude, scripts/ask-relay-local.mjs, which costs nothing). */
export function relayUrl(isDev: boolean): string {
  const named = isDev ? process.env.OPENEXTRACT_ASK_RELAY : undefined;
  return (named || RELAY_URL).replace(/\/+$/, '');
}

const UNREACHABLE = "Couldn't reach openextract.app. Check the internet connection and try again.";

/** A question openextract.app has started: the pass for its turns and the ask server's token. */
interface Begun {
  question: string;
  token: string;
}

/** The relay's two questions about counting, for one iPhone on this computer. */
class Relay {
  private base: string;
  private fetchFn: typeof fetch;
  private account: AskAccount;
  /** The last standing per iPhone, kept current as questions start. */
  private last = new Map<string, AskStanding>();

  constructor(base: string, fetchFn: typeof fetch, account: AskAccount) {
    this.base = base;
    this.fetchFn = fetchFn;
    this.account = account;
  }

  private async post(what: 'status' | 'question', body: any): Promise<{ status: number; body: any }> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/${what}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error(UNREACHABLE);
    }
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, body: json };
  }

  private fail(out: { status: number; body: any }): Error {
    const said = out.body?.error?.message;
    return new Error(typeof said === 'string' && said ? said : `openextract.app couldn't answer (${out.status}). Try again in a minute.`);
  }

  /** Where this iPhone stands on this computer; `keys` in place of the ones kept here, `unanswered` to give one back. */
  async standing(phone: string, { keys, unanswered }: { keys?: string[]; unanswered?: string } = {}): Promise<AskStanding & { gave_back?: boolean }> {
    const out = await this.post('status', {
      install: this.account.read().install, phone, keys: keys ?? this.account.keysFor(phone), ...(unanswered ? { unanswered } : {}),
    });
    if (out.status !== 200 || !out.body?.free) throw this.fail(out);
    if (!keys) this.last.set(phone, out.body);
    return out.body;
  }

  /** Starts a question: its pass and token, or null when none can be asked now (`limit` says why). */
  async begin(phone: string, limit: (message: string, standing: AskStanding | null) => void,
    left: (standing: AskStanding) => void): Promise<Begun | null> {
    const out = await this.post('question', { install: this.account.read().install, phone, keys: this.account.keysFor(phone) });
    if (out.status === 402) {
      const standing = out.body?.status?.free ? out.body.status as AskStanding : null;
      if (standing) this.last.set(phone, standing);
      limit(String(out.body?.error?.message || 'No more questions can be asked now.'), standing);
      return null;
    }
    const q = out.body;
    if (out.status !== 200 || typeof q?.question !== 'string' || typeof q?.token !== 'string') throw this.fail(out);
    const was = this.last.get(phone);
    if (was) {
      const now: AskStanding = { ...was, free: { ...was.free }, keys: was.keys.map(k => ({ ...k })) };
      if (typeof q.left?.free === 'number') now.free.left = q.left.free;
      const key = now.keys.find(k => k.id && k.id === q.left?.key_id && !k.problem);
      if (key && typeof q.left?.key === 'number') key.left = q.left.key;
      this.last.set(phone, now);
      left(now);
    }
    return { question: q.question, token: q.token };
  }

  /** Gives back a question Claude never answered (openextract.app checks that it wasn't). */
  async giveBack(phone: string, pass: string): Promise<AskStanding | null> {
    try {
      const standing = await this.post('status', {
        install: this.account.read().install, phone, keys: this.account.keysFor(phone), unanswered: pass,
      });
      if (standing.status !== 200 || !standing.body?.free) return null;
      this.last.set(phone, standing.body);
      return standing.body;
    } catch {
      return null;
    }
  }
}

// ── Dates in words ─────────────────────────────────────────────────────────

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

function longDate(d: Date, { year = true, weekday = false } = {}): string {
  const text = `${d.getDate()} ${MONTHS[d.getMonth()]}${year ? ` ${d.getFullYear()}` : ''}`;
  return weekday ? `${DAYS[d.getDay()]} ${text}` : text;
}

function dayOf(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Monday to Friday, the weekend just past; on a Saturday or Sunday, the one before. */
export function lastWeekend(today: Date): [Date, Date] {
  const monday0 = (today.getDay() + 6) % 7; // Monday 0 .. Sunday 6
  const saturday = addDays(dayOf(today), -(monday0 + 2));
  return [saturday, addDays(saturday, 1)];
}

/** "December 19–20, 2026", with the month first as on the app's screens (longDate is for Claude's context). */
export function weekendWords([saturday, sunday]: [Date, Date]): string {
  const day = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  if (saturday.getFullYear() !== sunday.getFullYear()) {
    return `${day(saturday)}, ${saturday.getFullYear()} to ${day(sunday)}, ${sunday.getFullYear()}`;
  }
  if (saturday.getMonth() !== sunday.getMonth()) return `${day(saturday)} to ${day(sunday)}, ${sunday.getFullYear()}`;
  return `${day(saturday)}–${sunday.getDate()}, ${sunday.getFullYear()}`;
}

function dateOf(iso: unknown): Date | null {
  if (typeof iso !== 'string' || !iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "December 2025 to December 2026": the year up to today, or up to the backup's last message if that's earlier. */
export function lastYearWords(end: Date): string {
  const month = `${MONTHS[end.getMonth()]}`;
  return `${month} ${end.getFullYear() - 1} to ${month} ${end.getFullYear()}`;
}

/** The questions offered before the first one and after each answer, with their dates written out. */
export function suggestionsFor(overview: any, now: Date = new Date()): AskSuggestion[] {
  const weekend = lastWeekend(now);
  const lastMessage = dateOf(overview?.messages_to);
  // A backup that ends before last weekend: its own last weekend
  const weekendQuestion = lastMessage && lastMessage < weekend[0]
    ? `What was I up to on the weekend of ${weekendWords(lastWeekend(addDays(dayOf(lastMessage), 1)))}?`
    : `What was I up to last weekend (${weekendWords(weekend)})?`;
  const yearEnd = lastMessage && lastMessage < now ? lastMessage : now;
  return [
    { id: 'nicest', text: 'What are the nicest things people have said to me?', featured: true },
    { id: 'year', text: `Show me my last year in review: the highlights and happy moments, ${lastYearWords(yearEnd)}.`, featured: true },
    { id: 'most', text: 'Who do I talk to most, and what about?', featured: true },
    { id: 'weekend', text: weekendQuestion },
    { id: 'birthday', text: 'What did I do on my last birthday?' },
    { id: 'birthdays', text: 'Whose birthdays should I remember?' },
    { id: 'trips', text: 'What trips have I taken? Show me a photo from each.' },
    { id: 'addresses', text: "Show me all the addresses I've lived at." },
    { id: 'calendar', text: "What's coming up on my calendar?" },
  ];
}

/** Today's date and what the backup covers, so "last weekend" and "this year" mean the right days. */
export function contextBlock(overview: any, now: Date = new Date()): string {
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offset = `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const lines = [`Today is ${longDate(now, { weekday: true })}, ${clock} (${zone ? `${zone}, ` : ''}${offset}).`];
  const owner = overview?.owner?.name;
  let about = `The open backup is of ${overview?.device || 'an iPhone'}${owner ? ` (${owner})` : ''}`;
  const made = dateOf(overview?.backup_date);
  if (made && dayOf(made) <= dayOf(now)) about += `, made ${longDate(made)}`;
  const first = dateOf(overview?.messages_from);
  const last = dateOf(overview?.messages_to);
  if (first && last) about += `. Its messages run from ${longDate(first)} to ${longDate(last)}`;
  lines.push(`${about}.`);
  return lines.join('\n');
}

// ── The ask server (MCP over stdio) ────────────────────────────────────────

/** The ask server's command: bundled with the test build, or named by OPENEXTRACT_ASK_SERVER in development. */
export function askServerCommand(resourcesPath: string, isDev: boolean): { command: string; args: string[] } | null {
  const named = isDev ? process.env.OPENEXTRACT_ASK_SERVER : undefined;
  if (named) {
    if (named.endsWith('.py')) {
      const python = process.env.OPENEXTRACT_ASK_PYTHON;
      return python ? { command: python, args: [named] } : null;
    }
    return { command: named, args: [] };
  }
  const exe = path.join(resourcesPath, 'ask-server', process.platform === 'win32' ? 'openextract-ask.exe' : 'openextract-ask');
  try {
    fs.accessSync(exe, fs.constants.X_OK);
    return { command: exe, args: [] };
  } catch {
    return null;
  }
}

class AskServer {
  private proc: any;
  private partial = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: any }>();
  private stderrTail = '';
  private dir: string;
  exited = false;

  constructor(command: { command: string; args: string[] }, aiHome: string, backup: AskBackup) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openextract-ask-'));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string' && !k.startsWith('ANTHROPIC_')) env[k] = v;
    }
    Object.assign(env, {
      TMPDIR: this.dir, TMP: this.dir, TEMP: this.dir,
      OPENEXTRACT_AI_HOME: aiHome,
      OPENEXTRACT_LOG_PATH: path.join(this.dir, 'engine_log.txt'),
      OPENEXTRACT_MCP_NO_PASSWORD_BOX: '1',
      PYTHONIOENCODING: 'utf-8',
    });
    this.proc = spawn(command.command, command.args, { cwd: this.dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => this.read(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => { this.stderrTail = (this.stderrTail + chunk).slice(-3000); });
    this.proc.stdin.on('error', () => { /* gone: the exit handler says so */ });
    this.proc.on('exit', () => this.ended("The backup's tools stopped."));
    this.proc.on('error', (err: any) => this.ended(`The backup's tools didn't start: ${err?.message ?? err}`));
    // The hello line: which backup, and the password it was opened with (never kept here)
    this.proc.stdin.write(JSON.stringify({ backup_dir: backup.backupDir, password: backup.password || null }) + '\n');
  }

  private ended(message: string) {
    if (this.exited) return;
    this.exited = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    this.pending.clear();
    fs.rm(this.dir, { recursive: true, force: true }, () => {});
  }

  /** The last lines the server wrote to stderr, for a problem report (no conversation is in them). */
  lastWords(): string {
    return this.stderrTail.trim().split('\n').slice(-6).join('\n');
  }

  private read(text: string) {
    this.partial += text;
    const lines = this.partial.split('\n');
    this.partial = lines.pop() ?? '';
    for (const line of lines) {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const waiting = typeof msg?.id === 'number' ? this.pending.get(msg.id) : undefined;
      if (!waiting) continue; // a notification, or an answer no one waits for any more
      this.pending.delete(msg.id);
      clearTimeout(waiting.timer);
      if (msg.error) waiting.reject(Object.assign(new Error(String(msg.error.message || 'The backup tools failed.')), { code: msg.error.code }));
      else waiting.resolve(msg.result);
    }
  }

  request(method: string, params: any, timeoutMs: number): Promise<any> {
    if (this.exited) return Promise.reject(new Error("The backup's tools stopped."));
    const id = this.nextId++; // unique for the life of this server
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The backup's tools took too long to answer."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method: string, params: any = {}) {
    if (!this.exited) this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  /** Ends the server: gently (stdin closes, then a kill after 3 s), or at once when the app quits, work folder included. */
  close(now = false) {
    if (now) {
      try {
        if (this.proc.exitCode === null) this.proc.kill();
      } catch {
        // gone
      }
      try {
        fs.rmSync(this.dir, { recursive: true, force: true });
      } catch {
        // tidied at a later start
      }
      return;
    }
    try {
      this.proc.stdin.end();
    } catch {
      // gone
    }
    const proc = this.proc;
    setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill();
      } catch {
        // gone
      }
    }, 3000).unref?.();
  }
}

// ── Claude ─────────────────────────────────────────────────────────────────

/** The ask server's JSON-RPC error for a call without a good token from openextract.app (ask_server.py). */
const TOKEN_REFUSED = -32010;
const ENDED = 'This question took too long and has ended. Ask it again.';

/** What went wrong reaching Claude through openextract.app, in words for the person. */
export function apiProblem(err: any): string {
  const status = err?.status;
  const type = String(err?.error?.error?.type ?? '');
  const text = String(err?.error?.error?.message ?? err?.message ?? err ?? '');
  // The relay's own answers are written for people
  if (type.startsWith('openextract_')) {
    if (type === 'openextract_question_limit') return 'This question needed more looking than Ask allows for one question. Try asking something narrower.';
    return text || "Ask isn't available right now. Please try again later.";
  }
  if (status === 413) return 'This question gathered more than Ask can send at once (too many pictures). Ask about fewer photos at a time.';
  if (status === 401) return ENDED;
  if (status === 429) return 'Ask is getting too many questions right now. Wait a minute and ask again.';
  if (status === 529 || status >= 500) return 'Claude is busy right now. Wait a minute and ask again.';
  // The SDK is loaded by the time the API can have failed.
  if ((sdk && err instanceof sdk.APIConnectionError) || /fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(text)) {
    return UNREACHABLE;
  }
  return `Claude couldn't answer: ${text.slice(0, 300)}`;
}

/** The Claude SDK for one question: openextract.app's relay, with the question's pass in place of an API
 *  key (null, so no key on this computer is ever sent). */
function questionClient(base: string, pass: string): Anthropic {
  const Claude = loadSdk();
  return new Claude({ baseURL: base, apiKey: null, authToken: pass, maxRetries: 3 });
}

/** What a conversation needs from the runner to start a question and give one back. */
interface Questions {
  base: string;
  begin: () => Promise<Begun | null>;
  giveBack: (pass: string) => void;
}

/** One conversation: its ask server, Claude's tools and the messages so far. */
class Conversation {
  readonly id = crypto.randomBytes(9).toString('base64url');
  private server: AskServer;
  private questions: Questions;
  /** The ask server's token for the question being answered. */
  private token = '';
  private tools: any[] = [];
  private system: any[] = [];
  private messages: any[] = [];
  private abort: AbortController | null = null;
  private running: Promise<void> | null = null;
  private emit: (event: AskEvent) => void;
  busy = false;
  last = Date.now();

  /** The ask server stopped: nothing more can be asked in this conversation. */
  get ended(): boolean {
    return this.server.exited;
  }

  constructor(server: AskServer, questions: Questions, emit: (id: string, event: AskEvent) => void) {
    this.server = server;
    this.questions = questions;
    this.emit = (event) => emit(this.id, event);
  }

  /** Opens the backup in the ask server and reads its overview: what the first question needs. */
  async open(version: string): Promise<any> {
    const init = await this.server.request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'OpenExtract', version },
    }, OPEN_TIMEOUT_MS);
    this.server.notify('notifications/initialized');
    const listed = await this.server.request('tools/list', {}, TOOL_TIMEOUT_MS);
    this.tools = (listed?.tools ?? [])
      .filter((t: any) => t?.name && !HIDDEN_TOOLS.has(t.name))
      .map((t: any) => ({ name: t.name, description: t.description || '', input_schema: t.inputSchema || { type: 'object' } }));
    const first = await this.server.request('tools/call', { name: 'backup_overview', arguments: {} }, OPEN_TIMEOUT_MS);
    const text = (first?.content ?? []).find((c: any) => c?.type === 'text')?.text ?? '';
    if (first?.isError) {
      if (/encrypted and wasn't opened/.test(text)) {
        throw new Error("Ask couldn't open this encrypted backup. Go back to your backups, open it again with its password, then open Ask.");
      }
      throw new Error(`The backup didn't open for Ask: ${text.slice(0, 300)}`);
    }
    let overview: any = {};
    try {
      overview = JSON.parse(text);
    } catch {
      overview = {};
    }
    this.system = [
      ...(init?.instructions ? [{ type: 'text', text: String(init.instructions) }] : []),
      { type: 'text', text: ASK_PROMPT, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: contextBlock(overview) },
    ];
    return overview;
  }

  async ask(question: string) {
    // Right after a stop, the stopped answer may still be winding down
    if (this.busy && this.abort?.signal.aborted && this.running) await this.running.catch(() => {});
    if (this.busy) throw new Error('Still answering the last question.');
    const run = this.answer(question);
    this.running = run;
    return run;
  }

  private async answer(question: string) {
    this.busy = true;
    this.last = Date.now();
    const started = Date.now();
    const abort = new AbortController();
    this.abort = abort;
    if (this.messages.length && JSON.stringify(this.messages).length > HISTORY_CHARS) {
      this.messages = [];
      this.emit({ type: 'fresh' });
    }
    const before = this.messages.length;
    let looked = 0;
    let turns = 0;
    let model = ASK_MODEL;
    let begun: Begun | null = null;
    let finished = false;
    const finish = (extra: Partial<Extract<AskEvent, { type: 'done' }>> = {}) => {
      finished = true;
      this.emit({ type: 'done', seconds: Math.round((Date.now() - started) / 100) / 10, turns, tools: looked,
        isError: false, model, ...extra });
    };
    try {
      begun = await this.questions.begin();
      if (!begun) return; // none can be asked now: the panel says why
      if (abort.signal.aborted) return;
      this.token = begun.token;
      const client = questionClient(this.questions.base, begun.question);
      this.messages.push({ role: 'user', content: [{ type: 'text', text: question }] });
      for (;;) {
        if (turns >= MAX_TURNS) {
          this.emit({ type: 'text_start' });
          this.emit({ type: 'text', text: '(Stopped here: this question took too many steps.)' });
          this.messages.length = before; // the next question starts from before this one
          finish({ isError: true });
          return;
        }
        turns++;
        const stream = (client.beta.messages as any).stream({
          model: ASK_MODEL,
          max_tokens: MAX_TOKENS,
          system: this.system,
          tools: this.tools,
          messages: this.messages,
          thinking: { type: 'adaptive' },
          output_config: { effort: EFFORT },
          cache_control: { type: 'ephemeral' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        }, { signal: abort.signal });
        for await (const event of stream) {
          if (event.type === 'content_block_start') {
            const block = event.content_block || {};
            if (block.type === 'text') this.emit({ type: 'text_start' });
            else if (block.type === 'tool_use') this.emit({ type: 'tool', name: block.name, label: TOOL_LABELS[block.name] || 'Looking' });
          } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
            this.emit({ type: 'text', text: event.delta.text || '' });
          }
        }
        const message = await stream.finalMessage();
        model = message.model || model;
        // Every block goes back as it came (thinking, fallback and tool blocks included)
        this.messages.push({ role: 'assistant', content: message.content });
        if (message.stop_reason === 'refusal') {
          this.messages.length = before;
          this.emit({ type: 'text_start' });
          this.emit({ type: 'text', text: "(Claude won't answer that one. Try asking it another way.)" });
          finish({ isError: true });
          return;
        }
        const calls = (message.content || []).filter((b: any) => b.type === 'tool_use');
        if (message.stop_reason !== 'tool_use' || !calls.length) {
          if (message.stop_reason === 'max_tokens') {
            this.emit({ type: 'text', text: '\n\n(The answer was cut off here: it ran too long.)' });
          }
          finish();
          return;
        }
        const results: any[] = [];
        for (const call of calls) {
          if (abort.signal.aborted) throw new Error('stopped');
          looked++;
          this.emit({ type: 'tool', name: call.name, label: TOOL_LABELS[call.name] || 'Looking' });
          results.push(await this.runTool(call));
        }
        this.messages.push({ role: 'user', content: results });
      }
    } catch (err: any) {
      this.messages.length = before; // the next question starts from before this one
      if (abort.signal.aborted) return; // stopped: the panel says so
      this.emit({ type: 'error', message: sdk && err instanceof sdk.AnthropicError ? apiProblem(err)
        : String(err?.message ?? err) });
    } finally {
      // A question that didn't get its answer: openextract.app gives it back if Claude never answered
      if (begun && !finished) this.questions.giveBack(begun.question);
      this.token = '';
      this.busy = false;
      this.abort = null;
      this.last = Date.now();
    }
  }

  private async runTool(call: any): Promise<any> {
    try {
      const result = await this.server.request('tools/call', {
        name: call.name, arguments: call.input || {}, _meta: { 'openextract/token': this.token },
      }, TOOL_TIMEOUT_MS);
      const content = (result?.content ?? []).map((c: any) => c?.type === 'image'
        ? { type: 'image', source: { type: 'base64', media_type: c.mimeType || 'image/jpeg', data: c.data } }
        : { type: 'text', text: cut(String(c?.text ?? '')) });
      return { type: 'tool_result', tool_use_id: call.id, content: content.length ? content : [{ type: 'text', text: '(nothing)' }],
        ...(result?.isError ? { is_error: true } : {}) };
    } catch (err: any) {
      if (this.server.exited) throw err; // the conversation can't go on
      if (err?.code === TOKEN_REFUSED) throw new Error(ENDED); // the question's time is up
      return { type: 'tool_result', tool_use_id: call.id, content: [{ type: 'text', text: String(err?.message ?? err) }], is_error: true };
    }
  }

  /** Stops the answer being written; the conversation goes on from before that question. */
  cancel() {
    this.abort?.abort();
  }

  close(now = false) {
    this.abort?.abort();
    this.server.close(now);
  }
}

/** A tool result's text, cut to what openextract.app takes. */
function cut(text: string): string {
  return text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS)}\n(cut short here: too long to send)` : text;
}

export interface AskRunnerOptions {
  resourcesPath: string;
  isDev: boolean;
  aiHome: string;
  version: string;
  /** ask.json: what this computer keeps for Ask (AskState). */
  statePath: string;
  /** For tests: in place of the global fetch, for openextract.app. */
  fetchFn?: typeof fetch;
}

/** What the panel shows before it's used: nothing has been started or sent for it. */
export interface AskIntro {
  model: string;
  suggestions: AskSuggestion[];
  /** Whether the notice about what goes to Anthropic has been read on this computer. */
  noticeRead: boolean;
  /** Whether "Was Ask useful?" is still waiting from an earlier time: neither sent nor closed. */
  survey: boolean;
}

/** What the panel shows when a conversation starts. */
export interface AskStart {
  id: string;
  model: string;
  suggestions: AskSuggestion[];
  /** "JN35-Q4HN": the phone code a key for this iPhone is bought for. */
  phone: string;
  /** Where this computer stands, or null when openextract.app couldn't be asked just now. */
  standing: AskStanding | null;
  /** Whether the notice about what goes to Anthropic has been read on this computer. */
  noticeRead: boolean;
}

export class AskRunner {
  private conversations = new Map<string, Conversation>();
  private phones = new Map<string, string>();
  private emit: (id: string, event: AskEvent) => void;
  private log: (line: string) => void;
  private opts: AskRunnerOptions;
  private account: AskAccount;
  private relay: Relay;

  constructor(opts: AskRunnerOptions, emit: (id: string, event: AskEvent) => void, log: (line: string) => void) {
    this.opts = opts;
    this.log = log;
    this.account = new AskAccount(opts.statePath);
    this.emit = (id, event) => {
      emit(id, event);
      // Only an answer that finished counts: a stopped question sends no "done", a failed one an error
      if (event.type === 'done' && !event.isError && this.account.countAnswer()) emit(id, { type: 'survey' });
    };
    this.relay = new Relay(relayUrl(opts.isDev), opts.fetchFn ?? fetch, this.account);
    // Work folders an earlier run left behind (it quit before its servers ended)
    try {
      for (const name of fs.readdirSync(os.tmpdir())) {
        const dir = path.join(os.tmpdir(), name);
        if (name.startsWith('openextract-ask-') && Date.now() - fs.statSync(dir).mtimeMs > 12 * 3600_000) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    } catch {
      // nothing to tidy
    }
    setInterval(() => {
      for (const [id, c] of this.conversations) {
        if (!c.busy && Date.now() - c.last > 30 * 60 * 1000) {
          c.close();
          this.conversations.delete(id);
          this.phones.delete(id);
        }
      }
    }, 60_000).unref();
  }

  /** Whether this build can Ask (it carries the ask server). */
  available(): boolean {
    return askServerCommand(this.opts.resourcesPath, this.opts.isDev) !== null;
  }

  /**
   * What the panel shows when it opens by itself beside a backup. It starts nothing, asks openextract.app
   * nothing and writes nothing: that waits until someone uses Ask (start()). No message in a backup is newer
   * than the backup, so its date stands in for the last message's.
   */
  intro(backup: AskBackup | null, now: Date = new Date()): AskIntro {
    return { model: ASK_MODEL, suggestions: suggestionsFor({ messages_to: backup?.made }, now),
      noticeRead: this.account.noticeRead(), survey: this.account.surveyDue() };
  }

  async start(backup: AskBackup): Promise<AskStart> {
    const command = askServerCommand(this.opts.resourcesPath, this.opts.isDev);
    if (!command) throw new Error("This build of OpenExtract doesn't include Ask.");
    if (!backup?.backupDir) throw new Error('Open a backup first.');
    const phone = phoneCode(backup.udid);
    if (!phone) throw new Error("Ask can't tell which iPhone this backup is from. Open the backup again, then ask.");
    fs.mkdirSync(this.opts.aiHome, { recursive: true });
    const server = new AskServer(command, this.opts.aiHome, backup);
    const base = relayUrl(this.opts.isDev);
    const conversation = new Conversation(server, {
      base,
      begin: () => this.relay.begin(phone,
        (message, standing) => this.emit(conversation.id, { type: 'limit', message, standing }),
        (standing) => this.emit(conversation.id, { type: 'standing', standing })),
      giveBack: (pass) => {
        this.relay.giveBack(phone, pass).then((standing) => {
          if (standing) this.emit(conversation.id, { type: 'standing', standing });
        });
      },
    }, this.emit);
    let overview: any;
    try {
      overview = await conversation.open(this.opts.version);
    } catch (err: any) {
      const words = server.lastWords();
      conversation.close();
      if (words) this.log(`[Ask] the backup's tools: ${words.split('\n').pop()}`);
      throw new Error(String(err?.message ?? err));
    }
    let standing: AskStanding | null = null;
    try {
      standing = await this.relay.standing(phone);
    } catch (err: any) {
      // Not a reason to stop: the first question tries again, and says what's wrong
      this.log(`[Ask] openextract.app's count: ${String(err?.message ?? err).slice(0, 200)}`);
    }
    this.conversations.set(conversation.id, conversation);
    this.phones.set(conversation.id, phone);
    this.log('[Ask] conversation started');
    return { id: conversation.id, model: ASK_MODEL, suggestions: suggestionsFor(overview), phone: showCode(phone),
      standing, noticeRead: !!this.account.read().notice };
  }

  /** The notice about what goes to Anthropic has been read: it isn't shown again on this computer. */
  readNotice() {
    this.account.update(state => { state.notice = new Date().toISOString(); });
  }

  /** "Was Ask useful?" was sent or closed: it never shows again on this computer. */
  endSurvey(how: unknown) {
    this.account.update(state => { state.survey = how === 'sent' ? 'sent' : 'dismissed'; });
  }

  /** Where the conversation's iPhone stands now. */
  async standing(id: string): Promise<AskStanding> {
    const phone = this.phones.get(id);
    if (!phone) throw new Error('That conversation has ended.');
    return this.relay.standing(phone);
  }

  /** Checks a pasted key with openextract.app and keeps it if it's good: the new standing, or what's wrong with it. */
  async addKey(id: string, text: string): Promise<{ standing?: AskStanding; problem?: string }> {
    const phone = this.phones.get(id);
    if (!phone) throw new Error('That conversation has ended.');
    const key = keyIn(text);
    if (!key) return { problem: "That isn't an OpenExtract AI key: those start with OEAI1-. Copy the whole key again." };
    const checked = await this.relay.standing(phone, { keys: [key] });
    const said = checked.keys[0];
    if (!said || said.problem) return { problem: said?.problem || "openextract.app couldn't check that key. Try again in a minute." };
    this.account.update(state => {
      if (!state.keys.includes(key)) state.keys.push(key);
    });
    this.log('[Ask] a key was added');
    return { standing: await this.relay.standing(phone) };
  }

  send(id: string, text: string) {
    const conversation = this.conversations.get(id);
    if (conversation?.ended) {
      conversation.close();
      this.conversations.delete(id);
    }
    if (!conversation || conversation.ended) throw new Error('That conversation has ended. Ask again to start a new one.');
    const question = String(text || '').trim();
    if (!question) throw new Error('Ask something.');
    // Answered in the background: the panel follows it through the events
    conversation.ask(question.slice(0, 4000)).catch((err: any) => this.emit(id, { type: 'error', message: String(err?.message ?? err) }));
  }

  cancel(id: string) {
    this.conversations.get(id)?.cancel();
  }

  stop(id: string) {
    const conversation = this.conversations.get(id);
    if (conversation) {
      conversation.close();
      this.conversations.delete(id);
      this.phones.delete(id);
    }
  }

  /** The app is quitting: every server ends now and its work folder goes. */
  stopAll() {
    for (const c of this.conversations.values()) c.close(true);
    this.conversations.clear();
  }
}
