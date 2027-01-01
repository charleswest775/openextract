import { forwardRef, Fragment, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, type ComponentProps, type ReactNode } from 'react';
import { MESSAGES, type DrawnDay } from '../../lib/streamWindow';
import { isOffDay } from '../../lib/dayGroups';
import { END, useStreamWindow } from '../../hooks/useStreamWindow';
import Space from '../shared/Space';
import ChatBubble, { type BubbleMessage } from './ChatBubble';

/** With less than this left above or below the screen, the next messages are asked for. */
const EARLY = 2000;

/** Where a chat was opened: a new object each time it is, at a message (in the middle of the pane), its first, or (null) its newest. */
export interface Opened { at: number | 'first' | null }

export interface ThreadHandle {
  /** Shows a message in the middle of the pane; false if it isn't among those loaded. */
  show(messageId: number): boolean;
  /** Gives it the keyboard, to scroll with. */
  focus(): void;
}

interface Props extends Pick<ComponentProps<typeof ChatBubble>, 'udid' | 'query' | 'variant' | 'Attachment' | 'MapPreview' | 'showSender'> {
  /** The messages loaded, oldest first. Only the ones near the screen are drawn. */
  messages: BubbleMessage[];
  opened: Opened;
  /** Who it's with, for screen readers. */
  label: string;
  /** The Media view is up: kept, so going back finds the chat as it was. */
  hidden: boolean;
  /** The match a search is showing. */
  current: number | null;
  /** Said above one message: that there's nothing from the dates picked, and this is the nearest. */
  note: { messageId: number; text: string } | null;
  /** There are older, or newer, messages than these. */
  hasOlder: boolean;
  hasNewer: boolean;
  onOlder: () => void;
  onNewer: () => void;
  /** Home or End, with older or newer messages than these: to the chat's own first message, or its last. */
  onEnd: (first: boolean) => void;
  /** Which page couldn't be read: a button there tries again, scrolling doesn't. */
  stopped: 'older' | 'newer' | null;
  onQuoteClick: (messageId: number) => void;
  /** What's said of a page that couldn't be read, over the messages or (newer ones) under them. */
  children?: ReactNode;
}

/**
 * The messages of the open chat, in days. Only those near the screen are in the page (useStreamWindow),
 * as on the Timeline: a chat of 26,000 messages read back to its start took 1.5 GB, and each page of
 * older ones froze the window for a second. The next ones come in by themselves as the screen nears
 * them, and what's being read stays where it is.
 */
const ChatThread = forwardRef<ThreadHandle, Props>(function ChatThread({
  messages, opened, label, hidden, current, note, hasOlder, hasNewer, onOlder, onNewer, onEnd, stopped, onQuoteClick, children, ...bubble
}, ref) {
  // Reactions are drawn on nothing of their own here
  const drawable = useMemo(() => messages.filter(m => !m.is_reaction), [messages]);
  const { scrollRef, drawn, keep, onKeyDown, show } = useStreamWindow(
    drawable, opened, MESSAGES, opened.at === null ? END : opened.at === 'first' ? undefined : String(opened.at),
  );

  useImperativeHandle(ref, () => ({
    show(messageId) {
      if (show(String(messageId))) return true;
      // A reaction: the message after it, which is about where it was
      const at = messages.findIndex(m => m.message_id === messageId);
      const next = at < 0 ? undefined : messages.slice(at).find(m => !m.is_reaction) ?? drawable[drawable.length - 1];
      return !!next && show(String(next.message_id));
    },
    focus: () => scrollRef.current?.focus({ preventScroll: true }),
  }));

  // The same function every time, so the bubbles aren't drawn again for it
  const quoted = useRef(onQuoteClick);
  quoted.current = onQuoteClick;
  const openQuote = useCallback((id: number) => quoted.current(id), []);

  /** Asks for the next ones, with the screen near the first or last of these. */
  const readOn = () => {
    const pane = scrollRef.current;
    if (!pane?.clientHeight) return;
    if (hasOlder && stopped !== 'older' && pane.scrollTop < EARLY) onOlder();
    else if (hasNewer && stopped !== 'newer' && pane.scrollHeight - pane.scrollTop - pane.clientHeight < EARLY) onNewer();
  };
  const latest = useRef(readOn);
  latest.current = readOn;
  // Once they're in place, as well as at every scroll: some can be too few to scroll at all (a page of reactions)
  useEffect(() => {
    const placed = setTimeout(() => latest.current());
    return () => clearTimeout(placed);
  }, [messages, hidden]);

  const trouble = (
    <>
      {children}
      {stopped && (
        <button
          // It goes once they have come: the messages take the keyboard from it, or every key would be dead
          onClick={() => { scrollRef.current?.focus({ preventScroll: true }); (stopped === 'older' ? onOlder : onNewer)(); }}
          className="w-full text-center text-sm text-accent py-2 hover:underline mb-2"
        >
          Load {stopped} messages
        </button>
      )}
    </>
  );

  return (
    <div
      ref={scrollRef}
      data-thread-scroll=""
      data-scroll-root=""
      data-loaded={messages.length}
      data-more={[hasOlder && 'older', hasNewer && 'newer'].filter(Boolean).join(' ')}
      hidden={hidden}
      // Takes the keyboard's focus itself: a message with the focus can be scrolled away and go
      tabIndex={0}
      role="region"
      aria-label={label}
      onMouseDownCapture={e => {
        e.currentTarget.dataset.pressed = '';
        if (!e.shiftKey) keep(e.target);
      }}
      onBlur={e => { if (e.target === e.currentTarget) delete e.currentTarget.dataset.pressed; }}
      onFocusCapture={e => keep(e.target)}
      onKeyDown={e => onKeyDown(e, key => {
        if (!(key === 'Home' ? hasOlder : hasNewer)) return false;
        if (!e.repeat) onEnd(key === 'Home'); // held down, it's on its way
        return true;
      })}
      onScroll={readOn}
      className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 focus-visible:-outline-offset-2 data-[pressed]:outline-none"
    >
      {stopped !== 'newer' && trouble}
      {drawn.days.map(d => (
        <Fragment key={d.day.key}>
          <Space height={d.before} />
          <Day drawn={d} messages={drawable} current={current} note={note} onQuoteClick={openQuote} {...bubble} />
        </Fragment>
      ))}
      <Space height={drawn.after} />
      {stopped === 'newer' && trouble}
    </div>
  );
});
export default ChatThread;

function Day({ drawn: { day, runs, after }, messages, current, note, ...bubble }: Omit<ComponentProps<typeof Row>, 'message' | 'current' | 'showDate' | 'note'> & {
  drawn: DrawnDay;
  messages: BubbleMessage[];
  current: number | null;
  note: Props['note'];
}) {
  return (
    <div>
      <div data-day-heading className="text-center pt-2 pb-3">
        <span className="text-xs text-text-secondary bg-sand px-3 py-0.5 rounded-full">{day.label}</span>
      </div>
      {runs.flatMap(run => [
        // Named for the message after it: a block that kept its name would be moved, and the messages with it
        <Space key={`before ${messages[run.from].message_id}`} height={run.before} />,
        ...messages.slice(run.from, run.to).map(message => (
          <Row
            key={message.message_id}
            message={message}
            current={message.message_id === current}
            showDate={isOffDay(message.date, day)}
            note={note?.messageId === message.message_id ? note.text : undefined}
            {...bubble}
          />
        )),
      ])}
      <Space key="after" height={after} />
    </div>
  );
}

/** One message. Its margins stay inside it, so it takes up as much room as it measures. */
const Row = memo(function Row({ note, ...bubble }: ComponentProps<typeof ChatBubble> & { note?: string }) {
  return (
    <div data-row={bubble.message.message_id} className="flow-root">
      {note && <p data-day-note="" className="pb-3 text-center text-balance text-sm text-text-secondary">{note}</p>}
      <ChatBubble {...bubble} />
    </div>
  );
});
