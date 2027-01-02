/**
 * Reads a backup's chats for the index (useTimeline.ts), a page at a time: in the order they're given, but those of
 * whoever is open on People before the rest. A chat is handed over once all of it is read, so nothing shows half a
 * chat as if it were the whole.
 */
import { engineCantAnswer } from './ipc';

/** Messages per request. */
export const CHAT_PAGE = 500;
// While chats are read, hand over what's there at most this often, so search fills in as it goes.
const PUT_MS = 1500;

export interface ChatPage<E> {
  entries: E[];
  /** How much of the allowance (`most`) it takes up. */
  rows: number;
  /** Whether the chat ends here. */
  last: boolean;
}

interface Reading<C, E> {
  chats: C[];
  /** A page of one chat; one that fails ends that chat with what was read of it, unless the engine can't answer at all. */
  page: (chat: C, offset: number) => Promise<ChatPage<E>>;
  /** Past this many, only chats asked for are read, so a very large backup can't overwhelm the app. */
  most: number;
  /** Whether a chat can end partway at that allowance; else it's finished first. */
  cut?: boolean;
  /** What's been read so far, and the chats that aren't in it. */
  put: (entries: E[], waiting: C[]) => void;
  /** There's nothing more to read; again after each chat asked for past the allowance. `stopped`: the engine's error when it can't answer. */
  over: (outcome: { loaded: number; capped: boolean; stopped?: any }) => void;
  /** Whether anyone still wants it: not once the backup is closed or read again. */
  live: () => boolean;
}

// Not push(...more): a chat can have more messages than a call can have arguments
function add<E>(list: E[], more: E[]) {
  for (const e of more) list.push(e);
}

/**
 * Starts reading. `readFirst` has some chats read before the rest, in place of the ones asked for before; `done` is
 * when there was nothing more to read the first time.
 */
export function readChats<C extends { chat_id: number }, E>(
  { chats, page, most, cut = false, put, over, live }: Reading<C, E>,
): { readFirst: (chatIds: number[]) => void; done: Promise<void> } {
  const waiting = chats.map(chat => ({ chat, offset: 0, read: [] as E[] }));
  const entries: E[] = [];
  let first = new Set<number>();
  let loaded = 0;
  let cutOne = false;
  let reading = false;
  let stopped: any;
  let putAt = Date.now();

  const next = () => waiting.find(w => first.has(w.chat.chat_id)) ?? (loaded < most ? waiting[0] : waiting.find(w => w.offset > 0));
  const putNow = () => {
    put(entries, waiting.map(w => w.chat));
    putAt = Date.now();
  };

  async function read() {
    reading = true;
    for (let w = next(); w; w = next()) {
      let done = true;
      try {
        const got = await page(w.chat, w.offset);
        if (!live()) return;
        add(w.read, got.entries);
        loaded += got.rows;
        w.offset += CHAT_PAGE;
        done = got.last;
        if (!done && cut && loaded >= most && !first.has(w.chat.chat_id)) done = cutOne = true;
      } catch (e) {
        if (!live()) return;
        // The rest would only wait behind it, and be refused
        if (engineCantAnswer(e)) {
          stopped = e;
          for (const begun of waiting) add(entries, begun.read);
          break;
        }
      }
      if (!done) continue;
      waiting.splice(waiting.indexOf(w), 1);
      add(entries, w.read);
      if (first.has(w.chat.chat_id) || Date.now() - putAt > PUT_MS) putNow();
    }
    reading = false;
    putNow();
    over({ loaded, capped: cutOne || waiting.length > 0, stopped });
  }

  const readFirst = (chatIds: number[]) => {
    first = new Set(chatIds);
    if (!reading && !stopped && live() && waiting.some(w => first.has(w.chat.chat_id))) void read();
  };
  return { readFirst, done: read() };
}
