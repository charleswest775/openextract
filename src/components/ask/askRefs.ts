/**
 * Refs in Ask answers. The AI tools name every item they return with a ref (msg:17:4521, vm:9, …)
 * and Claude cites them; the panel turns each into a chip and the item's card. This finds them in an
 * answer and says which record of the backup's index (useTimeline's ids) each one names.
 *
 * The formats are the AI add-on's (server/mcp_tools.py, _REF): msg:<chat>:<message>, wa:<chat>:<message>,
 * att:/waatt:<chat>:<message>:<file>, call:<id>, vm:<id or A-<UUID>.<id>>, note:<id or legacy_n>,
 * photo:<uuid or file hash>, event:<id>, chat:/wachat:<chat>, contact:<id>.
 */

/** Where a conversation or contact ref leads. */
export interface RefOpens {
  tab: 'messages' | 'whatsapp' | 'contacts';
  chatId?: number;
  waChatId?: number;
  contactId?: number;
}

export interface AskRef {
  /** The ref itself, without brackets or backticks. */
  ref: string;
  /** The index record it names ("message:4521"), for kinds the index holds; else null. */
  key: string | null;
  /** What its chip says. */
  label: string;
  /** Whether it gets a card below the answer. */
  card: boolean;
  /** For a conversation or contact: the screen its chip opens. */
  opens?: RefOpens;
}

const KINDS = 'msg|att|waatt|wachat|wa|call|vm|note|photo|event|chat|contact';
const BODY = `(?:${KINDS}):[A-Za-z0-9](?:[\\w.:-]*[A-Za-z0-9])?`;
const SEP = '\\s*[,;]\\s*';
/**
 * A ref alone, or one or more in [brackets] or (parentheses) that hold only refs. For a RegExp's
 * source (it has alternatives: wrap it in a group).
 */
export const REF_PATTERN = `\\[\\s*${BODY}(?:${SEP}${BODY})*\\s*\\]|\\(\\s*${BODY}(?:${SEP}${BODY})*\\s*\\)|\\b${BODY}`;

const KIND_RE = new RegExp(`^(${KINDS}):(.+)$`);
const isNum = (s: string | undefined) => s !== undefined && /^\d+$/.test(s);

/** The ref one bare token names, or null. */
export function parseRef(token: string): AskRef | null {
  const ref = token.trim();
  const m = KIND_RE.exec(ref);
  if (!m) return null;
  const parts = m[2].split(':');
  switch (m[1]) {
    case 'msg':    // msg:<chat>:<message>
      return isNum(parts[0]) && isNum(parts[1]) ? { ref, key: `message:${parts[1]}`, label: 'message', card: true } : null;
    case 'att':    // att:<chat>:<message>:<file>: the message, whose card shows its files
      return isNum(parts[0]) && isNum(parts[1]) ? { ref, key: `message:${parts[1]}`, label: 'attachment', card: true } : null;
    case 'wa':     // wa:<chat>:<message>; a person key looks like wa:<digits> and isn't an item
      return isNum(parts[0]) && isNum(parts[1]) ? { ref, key: `whatsapp:${parts[1]}`, label: 'WhatsApp message', card: true } : null;
    case 'waatt':  // waatt:<chat>:<message>:<file>
      return isNum(parts[0]) && isNum(parts[1]) ? { ref, key: `whatsapp:${parts[1]}`, label: 'attachment', card: true } : null;
    case 'call':
      return { ref, key: `call:${m[2]}`, label: 'call', card: true };
    case 'vm':
      return { ref, key: `voicemail:${m[2]}`, label: 'voicemail', card: true };
    case 'note':
      return { ref, key: `note:${m[2]}`, label: 'note', card: true };
    case 'photo':
      return { ref, key: `photo:${m[2]}`, label: 'photo', card: true };
    case 'event':
      return { ref, key: null, label: 'calendar event', card: false };
    case 'chat':
      return isNum(m[2]) ? { ref, key: null, label: 'conversation', card: false, opens: { tab: 'messages', chatId: Number(m[2]) } } : null;
    case 'wachat':
      return isNum(m[2]) ? { ref, key: null, label: 'WhatsApp chat', card: false, opens: { tab: 'whatsapp', waChatId: Number(m[2]) } } : null;
    case 'contact':
      return isNum(m[2]) ? { ref, key: null, label: 'contact', card: false, opens: { tab: 'contacts', contactId: Number(m[2]) } } : null;
    default:
      return null;
  }
}

/** The refs a token holds when it holds only refs ("[vm:9]", "(msg:1:2, msg:1:3)", "`call:4`"); else null. */
export function refsIn(token: string): AskRef[] | null {
  let t = token.trim();
  const ends = t[0] + t[t.length - 1];
  if (t.length > 1 && (ends === '[]' || ends === '()' || ends === '``')) t = t.slice(1, -1);
  const pieces = t.split(/[\s,;]+/).filter(Boolean);
  if (!pieces.length) return null;
  const out: AskRef[] = [];
  for (const p of pieces) {
    const r = parseRef(p);
    if (!r) return null;
    out.push(r);
  }
  return out;
}

/** The refs in an answer, each record once, in the order they first appear. */
export function findRefs(text: string): AskRef[] {
  const out: AskRef[] = [];
  const seen = new Set<string>();
  const re = new RegExp(REF_PATTERN, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    for (const r of refsIn(m[0]) ?? []) {
      const id = r.key ?? r.ref;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(r);
    }
  }
  return out;
}
