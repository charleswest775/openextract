/**
 * Ask about the open backup: the renderer's side of electron/ask.ts. Only the OpenExtract Ask
 * Preview test build carries Ask (available() is false in every other build).
 */

export type AskEvent =
  | { type: 'text'; text: string }
  | { type: 'text_start' }
  | { type: 'tool'; name: string; label: string }
  | { type: 'done'; seconds: number; turns?: number; tools: number; isError: boolean; cost?: number; model?: string }
  | { type: 'error'; message: string };

export interface AskSuggestion {
  text: string;
  /** One of the few shown first. */
  featured?: boolean;
}

export interface AskApi {
  available: () => Promise<boolean>;
  /** Opens the backup for Ask (the same one open here) and checks the Claude API sign-in. */
  start: (udid: string, backupDir?: string) => Promise<{ id: string; model: string; suggestions: AskSuggestion[] }>;
  send: (id: string, text: string) => Promise<void>;
  /** Stops the answer being written; the conversation goes on. */
  cancel: (id: string) => Promise<void>;
  /** Ends the conversation. */
  stop: (id: string) => Promise<void>;
  onEvent: (callback: (id: string, event: AskEvent) => void) => () => void;
}

export function askApi(): AskApi | null {
  return (window.openextract as any)?.ask ?? null;
}
