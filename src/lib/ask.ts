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
  free: { left: number; of: number; today: boolean };
  keys: AskKeyStanding[];
  /** What the next question would use: a key's, a free one, or none (`message` says why). */
  next: 'key' | 'free' | null;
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
  | { type: 'fresh' };

export interface AskSuggestion {
  text: string;
  /** One of the few shown first. */
  featured?: boolean;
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
  /** Opens the backup for Ask (the same one open here) and asks openextract.app what's left. */
  start: (udid: string, backupDir?: string) => Promise<AskStart>;
  send: (id: string, text: string) => Promise<void>;
  /** Where the conversation's iPhone stands now. */
  standing: (id: string) => Promise<AskStanding>;
  /** Checks a pasted key and keeps it on this computer if it's good. */
  addKey: (id: string, text: string) => Promise<{ standing?: AskStanding; problem?: string }>;
  /** The notice about Anthropic has been read. */
  readNotice: () => Promise<void>;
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
  if (s.why === 'closed_today') return 'No more questions today';
  if (onKeys > 0) return `${onKeys} question${onKeys === 1 ? '' : 's'} left on your key${keys.length > 1 ? 's' : ''}`;
  if (s.next === 'free') return `${s.free.left} of ${s.free.of} free question${s.free.of === 1 ? '' : 's'} left`;
  if (keys.length) return 'No questions left on your key';
  if (s.free.left > 0) return 'No free questions left today';
  return 'Free questions used';
}
