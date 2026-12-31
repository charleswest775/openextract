import { ChevronRightIcon, PeopleIcon } from '../shared/Icons';
import { otherLabel, splitNote, type OtherConversation } from '../../lib/splitConversations';

interface Props {
  /** Who the conversation is with, as the header names them. */
  name: string;
  /** The other conversations with them and their message counts (src/lib/splitConversations.ts). */
  others: OtherConversation[];
  /** "from Jan 1, 2026 to Mar 31, 2026" while the date filter is set: the counts are for those dates. */
  dates?: string;
  onOpen: (chatId: number) => void;
  /** Opens their page on People, where all of it is together. */
  onOpenPerson?: () => void;
}

/**
 * Under a Messages conversation's header when the same person has messages in
 * another conversation too (their email, or texts that went as SMS): how many,
 * a link to that conversation, and one to everything with them on People.
 * Nothing at all when there's no other conversation with messages to count.
 */
export default function SplitConversationNote({ name, others, dates = '', onOpen, onOpenPerson }: Props) {
  const text = splitNote(name, others, dates);
  if (!text) return null;
  const shown = others.filter(o => o.messages > 0);
  const link = 'text-accent font-medium hover:underline whitespace-nowrap';
  return (
    <div role="note" className="px-5 py-2 border-b border-rule bg-surface text-sm text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{text}.</span>
      {shown.length === 1 ? (
        <button onClick={() => onOpen(shown[0].chat.chat_id)} className={link}>Open that conversation</button>
      ) : shown.map(o => (
        <button
          key={o.chat.chat_id}
          onClick={() => onOpen(o.chat.chat_id)}
          className={link}
          aria-label={`Open the other conversation (${o.where}), ${o.messages.toLocaleString()} ${o.messages === 1 ? 'message' : 'messages'}`}
        >
          {otherLabel(o)}
        </button>
      ))}
      {onOpenPerson && (
        <button onClick={onOpenPerson} className={`${link} inline-flex items-center gap-1`}>
          <PeopleIcon size={16} />
          Everything with {name}
          <ChevronRightIcon size={14} />
        </button>
      )}
    </div>
  );
}
