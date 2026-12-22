/**
 * Ask about the open backup: the renderer's side of electron/ask.ts. Only builds that carry the ask
 * server have Ask (available() is false in every other build).
 */

/** Who answers (electron/ask.ts, AskWho): the model, who made it, and who gets the questions. */
export interface AskWho {
  id: string;
  /** "Claude Opus 5.5" */
  label: string;
  maker: string;
  /** The company whose computers run it. */
  runs_on: string;
  /** Who passes the question on to that company, besides openextract.app. */
  through: string | null;
  /** Every request asks that nothing be kept, or trained on. */
  no_keeping?: boolean;
  no_training?: boolean;
  /** What the notice is read for: "Anthropic", "Baseten through Vercel". */
  to: string;
}

/** Until the app has said who answers. */
export const CLAUDE: AskWho = {
  id: 'opus', label: 'Claude Opus 5.5', maker: 'Anthropic', runs_on: 'Anthropic', through: null, to: 'Anthropic',
};

/** Who answers, and whether the notice has been read on this computer for them. */
export interface AskAnswering {
  who: AskWho;
  noticeRead: boolean;
}

/** How far the backup has been read for searching by meaning. */
export interface AskMeaning {
  state: 'reading' | 'ready' | 'off';
  done: number;
  total: number;
}

/** A key's place in openextract.app's count, or what's wrong with it. */
export interface AskKeyStanding {
  id?: string;
  kind?: string;
  name?: string;
  phone?: string | null;
  until?: string | null;
  left?: number;
  of?: number;
  problem?: string;
}

/** Where this computer and its keys stand for one iPhone, as openextract.app says. */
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
  /** "$29" */
  price: string;
  /** How many questions a key gives. */
  key_questions: number;
}

export type AskEvent =
  | { type: 'text'; text: string }
  | { type: 'text_start' }
  | { type: 'tool'; name: string; label: string }
  | { type: 'done'; seconds: number; turns?: number; tools: number; isError: boolean; model?: string }
  | { type: 'error'; message: string }
  | { type: 'standing'; standing: AskStanding }
  | { type: 'limit'; message: string; standing: AskStanding | null }
  | { type: 'fresh' }
  /** Someone else answers now than the panel says. */
  | { type: 'who'; who: AskWho }
  /** The question wasn't sent: the notice about who gets it hasn't been read for this company. */
  | { type: 'notice'; who: AskWho }
  /** How far the backup has been read for searching by meaning. */
  | ({ type: 'meaning' } & AskMeaning)
  /** Time to ask, once, whether Ask was useful. */
  | { type: 'survey' };

export interface AskSuggestion {
  /** Which question it is, whatever dates its text has. */
  id: string;
  text: string;
  /** One of the few shown first. */
  featured?: boolean;
}

/** What the panel shows before it's used: nothing has been started or sent for it. */
export interface AskIntro extends AskAnswering {
  model: string;
  suggestions: AskSuggestion[];
  /** The models to choose from, when there's a choice. */
  choices: AskWho[];
  /** The questions don't pass through openextract.app (the test build's own relay). */
  direct: boolean;
  /** Whether "Was Ask useful?" is still waiting from an earlier time: neither sent nor closed. */
  survey: boolean;
}

export interface AskStart extends AskAnswering {
  id: string;
  model: string;
  suggestions: AskSuggestion[];
  /** "JN35-Q4HN" */
  phone: string;
  /** null when openextract.app couldn't be asked just now */
  standing: AskStanding | null;
  choices: AskWho[];
  direct: boolean;
  meaning: AskMeaning | null;
  /** Something to put right before Ask can answer. */
  problem: string | null;
}

export interface AskApi {
  available: () => Promise<boolean>;
  /** Whether the panel opens by itself beside a backup: yes, until someone closes it. */
  panelOpen: () => Promise<boolean>;
  setPanelOpen: (open: boolean) => Promise<void>;
  /** The questions to offer before Ask is used. Starts nothing and sends nothing. */
  intro: (udid: string, backupDir?: string) => Promise<AskIntro>;
  /** Opens the backup for Ask (the same one open here) and asks openextract.app what's left. */
  start: (udid: string, backupDir?: string) => Promise<AskStart>;
  send: (id: string, text: string) => Promise<void>;
  /** Where the conversation's iPhone stands now. */
  standing: (id: string) => Promise<AskStanding>;
  /** Checks a pasted key and keeps it on this computer if it's good. */
  addKey: (id: string, text: string) => Promise<{ standing?: AskStanding; problem?: string }>;
  /** The notice has been read for whoever gets the questions (AskWho.to). */
  readNotice: (to: string) => Promise<void>;
  /** Another model was chosen: the conversation starts over. Without one (null), it's for the next. */
  setModel: (id: string | null, model: string) => Promise<AskAnswering>;
  /** "Was Ask useful?" was sent or closed: it never shows again. */
  endSurvey: (how: 'sent' | 'dismissed') => Promise<void>;
  /** Stops the answer being written; the conversation goes on. */
  cancel: (id: string) => Promise<void>;
  /** Ends the conversation. */
  stop: (id: string) => Promise<void>;
  onEvent: (callback: (id: string, event: AskEvent) => void) => () => void;
}

export function askApi(): AskApi | null {
  return (window.openextract as any)?.ask ?? null;
}

// ── Who answers ────────────────────────────────────────────────────────────

/** What a sentence calls whoever answers: "Claude", or the model's full name. */
export function nameOf(who: AskWho): string {
  return who.maker === 'Anthropic' ? 'Claude' : who.label;
}

/** " through openextract.app and Vercel": everyone who passes a question on. */
function throughWords(who: AskWho, direct: boolean): string {
  const by = [...(direct ? [] : ['openextract.app']), ...(who.through ? [who.through] : [])];
  return by.length ? ` through ${by.join(' and ')}` : '';
}

/** What goes to whom, read once for each company before the first question is sent to it. */
export function noticeWords(who: AskWho, direct = false): [string, string] {
  const name = nameOf(who);
  const model = name === 'Claude' ? `Claude, an AI made by ${who.maker},` : `${name}, an AI model made by ${who.maker},`;
  const place = who.runs_on === who.maker ? who.runs_on : `${who.runs_on}, the company whose computers run it,`;
  const asks = who.no_keeping && who.no_training ? ' Every request asks that none of it be kept or used for training.'
    : who.no_keeping ? ' Every request asks that none of it be kept.' : who.no_training ? ' Every request asks that none of it be used for training.' : '';
  return [
    `${model} answers your questions. Each question, and the parts of this backup ${name === 'Claude' ? name : 'it'} reads to answer it `
      + `(messages, notes, photos and the rest), goes to ${place}${throughWords(who, direct)}.`,
    [
      ...(direct ? [] : ['openextract.app passes them on and keeps nothing of them: it only counts questions.']),
      ...(who.runs_on === 'Anthropic' ? ["Anthropic doesn't use them to train its models."] : []),
      ...(asks ? [asks.trim()] : []),
      ...(who.runs_on === who.maker ? [] : [`${who.maker} gets none of it.`]),
      'Nothing else from your backup leaves this computer.',
    ].join(' '),
  ];
}

/** The line under the question box: the same, in short. */
export function footerWords(who: AskWho, direct = false): string {
  const start = `Your question and the parts of the backup ${nameOf(who)} reads to answer it go to ${who.runs_on}`;
  if (direct) return `${start}${throughWords(who, true)}.`;
  return who.through ? `${start} through ${who.through} and openextract.app, which keeps none of it.`
    : `${start} through openextract.app, which keeps none of it.`;
}

/** "Learning what this backup's messages mean: 43%. Ask works meanwhile.", while it's being read. */
export function meaningWords(m: AskMeaning | null): string | null {
  if (m?.state !== 'reading') return null;
  const percent = m.total > 0 ? Math.min(99, Math.floor(100 * m.done / m.total)) : 0;
  return `Learning what this backup's messages mean: ${percent}%. Ask works meanwhile.`;
}

/** What's left, in a few words: "2 of 3 free questions left", "29 questions left on your key". */
export function leftWords(s: AskStanding | null): string | null {
  if (!s) return null;
  const keys = s.keys.filter(k => !k.problem && typeof k.left === 'number');
  const onKeys = keys.reduce((n, k) => n + (k.left ?? 0), 0);
  if (onKeys > 0) return `${onKeys} question${onKeys === 1 ? '' : 's'} left on your key${keys.length > 1 ? 's' : ''}`;
  // Free questions can end for everyone before this computer has used its own
  if (s.why === 'free_closed') return 'No free questions left';
  if (s.free.left > 0) return `${s.free.left} of ${s.free.of} free question${s.free.of === 1 ? '' : 's'} left`;
  if (keys.length) return 'No questions left on your key';
  return 'Free questions used';
}

/** No free question and none on a key, as far as this computer has counted. */
export function noneLeft(s: AskStanding): boolean {
  return s.free.left <= 0 && !s.keys.some(k => !k.problem && (k.left ?? 0) > 0);
}

/**
 * The ready-made questions to offer next, given the conversation so far: the ones not answered in it. One
 * that failed, was stopped or was refused is offered again.
 */
export function notAnswered(suggestions: AskSuggestion[], turns: {
  role: string; suggestion?: string; error?: string; stopped?: boolean; limit?: boolean;
}[]): AskSuggestion[] {
  const answered = new Set<string>();
  turns.forEach((t, i) => {
    const answer = turns[i + 1];
    if (t.suggestion && answer?.role === 'assistant' && !answer.error && !answer.stopped && !answer.limit) answered.add(t.suggestion);
  });
  return suggestions.filter(s => !answered.has(s.id));
}

/** The ready-made questions this backup can answer: the calendar's only once it's known to have events. */
export function forBackup(suggestions: AskSuggestion[], { calendar }: { calendar: boolean }): AskSuggestion[] {
  return suggestions.filter(s => calendar || s.id !== 'calendar');
}

// ── "Was Ask useful?" ──────────────────────────────────────────────────────

export const USEFUL = ['Yes', 'Somewhat', 'No'] as const;
export const FAIR = ['Yes', 'No', 'Not sure'] as const;

/** What was answered on the card (SurveyCard.tsx). Only the first question needs an answer. */
export interface SurveyAnswers {
  useful: typeof USEFUL[number];
  fair: typeof FAIR[number] | null;
  better: string;
  email: string;
}

/** "Does $29 for 30 more questions seem fair?", with the price and number openextract.app gave. */
export function fairQuestion(standing: AskStanding | null): string {
  return `Does ${standing?.price || '$29'} for ${standing?.key_questions || 30} more questions seem fair?`;
}

/**
 * The card's answers as a feedback report, and `shown`, the same words for the person to read first. It's
 * made from the answers alone, so it can't hold a question, an answer of Claude's or anything of the backup.
 *
 * It goes as "Something else" about "The app in general", which openextract.app takes as it is; its first
 * line, "Was Ask useful? Yes", is the title Charles sees.
 */
export function surveyReport({ useful, fair, better, email }: SurveyAnswers, fairWords: string): {
  report: { kind: 'other'; area: 'general'; details: string; diagnostics: string; email: string; followUp: false };
  shown: string;
} {
  const details = [
    `Was Ask useful? ${useful}`,
    ...(fair ? [`${fairWords} ${fair}`] : []),
    ...(better.trim() ? [`What would make it better? ${better.trim()}`] : []),
  ].join('\n');
  const address = email.trim();
  return {
    // Said in words, because the site takes an empty one to mean the sender removed the diagnostics
    report: { kind: 'other', area: 'general', details, diagnostics: 'None', email: address, followUp: false },
    shown: [details, `Your email: ${address || 'none'}`, 'About your computer or backup: nothing'].join('\n'),
  };
}
