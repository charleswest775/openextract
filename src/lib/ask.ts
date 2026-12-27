/**
 * Ask about the open backup: the renderer's side of electron/ask.ts. Only builds that carry the ask
 * server have Ask (available() is false in every other build).
 */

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
export interface AskIntro {
  model: string;
  suggestions: AskSuggestion[];
  noticeRead: boolean;
  /** Whether "Was Ask useful?" is still waiting from an earlier time: neither sent nor closed. */
  survey: boolean;
}

export interface AskStart {
  id: string;
  model: string;
  suggestions: AskSuggestion[];
  /** "JN35-Q4HN" */
  phone: string;
  /** null when openextract.app couldn't be asked just now */
  standing: AskStanding | null;
  /** Whether the notice about what goes to Anthropic has been read on this computer. */
  noticeRead: boolean;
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
  /** The notice about Anthropic has been read. */
  readNotice: () => Promise<void>;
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
