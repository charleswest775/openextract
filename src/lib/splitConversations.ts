/**
 * One person, more than one conversation: Messages keeps a separate conversation
 * for each address you've written to someone at (their phone number and their
 * Apple ID email) and, in sms.db, for each way the texts went (iMessage, SMS,
 * RCS). The Messages screen lists them as the iPhone stores them, so the open
 * conversation's header says how many more messages with that person are in the
 * others, and People has them all in one place.
 *
 * "The same person" is the same name, as People counts it (personKey): the
 * address book's name, or the number itself when there's none. Group
 * conversations are never split this way, so they're left out.
 */
import { formatPhone, personKey } from './people';
import { plural } from './saveData';

/** What this needs of a conversation in the list (MessageExplorer's ChatListItem). */
export interface SplitChat {
  chat_id: number;
  chat_identifier: string;
  display_name: string;
  service: string;
  is_group: boolean;
}

/** Another conversation with the same person, and how many of its messages count. */
export interface OtherConversation<T extends SplitChat = SplitChat> {
  chat: T;
  /** Where it is, said in a word or two: "email", "phone number", "SMS", or its address. */
  where: string;
  messages: number;
}

const nameOf = (c: SplitChat) => c.display_name || c.chat_identifier || '';
const isEmail = (id: string) => id.includes('@');

/** The other one-to-one conversations with the person `chat` is with, in list order; none for a group. */
export function otherConversations<T extends SplitChat>(conversations: T[], chat: T | null | undefined): T[] {
  if (!chat || chat.is_group) return [];
  const key = personKey(nameOf(chat));
  if (!key) return [];
  return conversations.filter(c => c.chat_id !== chat.chat_id && !c.is_group && personKey(nameOf(c)) === key);
}

/**
 * How the other conversation differs from the open one, for the brackets after
 * "another conversation": the way its texts went when that differs ("SMS",
 * "RCS", "iMessage"), else the kind of address ("email", "phone number"), else
 * the address itself (two numbers or two emails).
 */
export function whereItIs(other: SplitChat, chat: SplitChat): string {
  const service = (c: SplitChat) => c.service || 'iMessage';
  if (service(other) !== service(chat)) return service(other);
  const id = other.chat_identifier || '';
  if (isEmail(id) !== isEmail(chat.chat_identifier || '')) return isEmail(id) ? 'email' : 'phone number';
  return isEmail(id) ? id : formatPhone(id);
}

/**
 * The other conversations with their message counts, in the order given. `total`
 * says how many of a conversation's messages are in the dates shown (the engine's
 * total for its first page); one it can't count is left out rather than shown as 0.
 */
export async function countOthers<T extends SplitChat>(
  others: T[], chat: SplitChat, total: (other: T) => Promise<number>,
): Promise<OtherConversation<T>[]> {
  const counted = await Promise.all(others.map(async (other): Promise<OtherConversation<T> | null> => {
    try {
      const messages = await total(other);
      return Number.isFinite(messages) ? { chat: other, where: whereItIs(other, chat), messages } : null;
    } catch {
      return null;
    }
  }));
  return counted.filter((o): o is OtherConversation<T> => o !== null);
}

/**
 * The header's note, or null when there's nothing to say (no other conversation,
 * or none with messages in the dates shown). `dates` is what the header says
 * after its count when the date filter is set ("from Jan 1, 2026 to Mar 31, 2026"),
 * so the note counts the same dates.
 *   "38 more messages with Avery Quinn in another conversation (email)"
 *   "52 more messages from Nov 3, 2026 on with Avery Quinn in 2 other conversations"
 */
export function splitNote(name: string, others: OtherConversation[], dates = ''): string | null {
  const shown = others.filter(o => o.messages > 0);
  if (shown.length === 0) return null;
  const total = shown.reduce((n, o) => n + o.messages, 0);
  const count = `${plural(total, 'more message', 'more messages')}${dates ? ` ${dates}` : ''}`;
  const where = shown.length === 1 ? `another conversation (${shown[0].where})` : `${shown.length} other conversations`;
  return `${count} with ${name} in ${where}`;
}

/** What a link to one of several other conversations says: "email · 38". */
export function otherLabel(o: OtherConversation): string {
  return `${o.where} · ${o.messages.toLocaleString()}`;
}
