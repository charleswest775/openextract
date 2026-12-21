/**
 * Conversations the app gave up waiting for the engine to read (in-app report OE-354).
 *
 * The engine reads one thing at a time. When reading a conversation never ends, the app
 * stops waiting after the call's time limit, then refuses every call after it until the
 * engine is done ("OpenExtract is still busy…", sidecar.ts). In OE-354 it was the read in
 * the background that fills search, the Timeline and People (useBackupIndex), which reads
 * every conversation each time a backup is opened: quitting and reopening, as that message
 * says to, got stuck on the same conversation again, every time.
 *
 * So such a conversation is remembered here, by backup, and that read leaves it out from
 * then on. Only until OpenExtract is updated: a newer version may read it fine.
 */

/** The reads of one conversation, and which part of the index each fills. */
const CONVERSATION_READS: Record<string, SlowKind> = {
  get_messages: 'message',
  get_whatsapp_messages: 'whatsapp',
};
export type SlowKind = 'message' | 'whatsapp';
export type SlowChats = Record<SlowKind, number[]>;

/** The most remembered: each was a read that never ended, so there are never many. */
const MAX_REMEMBERED = 100;
const STORE_KEY = 'slowReads';

interface Remembered {
  /** The version that couldn't read them. */
  version: string;
  reads: { udid: string; kind: SlowKind; chat: number }[];
}

export interface KeyValueStore {
  get(key: string, fallback?: any): any;
  set(key: string, value: any): void;
}

/** The engine didn't answer within the call's time limit (sidecar.ts, giveUp). */
export function ranOutOfTime(error: unknown): boolean {
  const e = error as any;
  return e?.code === 'ENGINE_TIMED_OUT' || /^Sidecar call timed out:/.test(String(e?.message ?? e ?? ''));
}

export class SlowReads {
  constructor(private store: KeyValueStore, private version: string) {}

  /**
   * A call failed with `error`: when it was a conversation's read that ran out of time,
   * remember the conversation. True if it was remembered.
   */
  note(method: string, params: any, error: unknown): boolean {
    const kind = CONVERSATION_READS[method];
    const udid = params?.udid;
    const chat = params?.chat_id;
    if (!kind || !ranOutOfTime(error) || typeof udid !== 'string' || !udid || !Number.isInteger(chat)) return false;
    const reads = this.reads().filter(r => !(r.udid === udid && r.kind === kind && r.chat === chat));
    reads.push({ udid, kind, chat });
    this.store.set(STORE_KEY, { version: this.version, reads: reads.slice(-MAX_REMEMBERED) } satisfies Remembered);
    return true;
  }

  /** The conversations of backup `udid` to leave out of the background read, by kind. */
  forBackup(udid: string): SlowChats {
    const out: SlowChats = { message: [], whatsapp: [] };
    for (const r of this.reads()) if (r.udid === udid) out[r.kind].push(r.chat);
    return out;
  }

  /** What this version remembers; nothing from another version, which may have read them fine. */
  private reads(): Remembered['reads'] {
    const saved = this.store.get(STORE_KEY, null) as Remembered | null;
    if (!saved || saved.version !== this.version || !Array.isArray(saved.reads)) return [];
    return saved.reads.filter(r => r && typeof r.udid === 'string' && (r.kind === 'message' || r.kind === 'whatsapp')
      && Number.isInteger(r.chat));
  }
}
