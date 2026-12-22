import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import OrganicLoader from '../shared/OrganicLoader';
import TimelineEntryCard from '../timeline/TimelineEntryCard';
import { AskIcon, SendIcon, StopIcon } from './AskIcons';
import SurveyCard from './SurveyCard';
import {
  CLAUDE, fairQuestion, footerWords, forBackup, leftWords, meaningWords, nameOf, noneLeft, notAnswered, noticeWords,
  type AskAnswering, type AskApi, type AskEvent, type AskMeaning, type AskStanding, type AskSuggestion, type AskWho,
} from '../../lib/ask';
import type { TimelineEntry } from '../../types/timeline';
import type { OpenOptions, Tab } from '../explore/sections';
import { REF_PATTERN, findRefs, refsIn, type AskRef, type RefOpens } from './askRefs';
import { resolveRef } from './askItems';

/** What an answer's cards need from the screen around the panel. */
export interface AskItems {
  udid: string;
  /** The index record a ref names ("message:4521"), once the backup's records have been read that far. */
  find: (key: string) => TimelineEntry | null;
  /** Still reading the backup's records: a ref not found yet may turn up. */
  reading: boolean;
  onOpenMessage: (entry: TimelineEntry) => void;
  onOpenWhatsApp: (entry: TimelineEntry) => void;
  /** Opens a screen (a conversation, a contact). */
  openTab: (tab: Tab, opts?: OpenOptions) => void;
}

/** The refs of the answer being drawn, numbered as they first appear, and what a chip does when clicked. */
const RefContext = createContext<{
  order: Map<string, number>;
  turn: number;
  focus: (turn: number, n: number) => void;
  open: ((o: RefOpens) => void) | null;
} | null>(null);

interface Turn {
  /** A note is a line between questions ("the conversation got too long"). */
  role: 'user' | 'assistant' | 'note';
  text: string;
  /** The ready-made question this was (AskSuggestion.id), if it was one. */
  suggestion?: string;
  activity?: string;
  tools?: number;
  seconds?: number;
  error?: string;
  /** No question could be asked: the limit card says why. */
  limit?: boolean;
  /** Stopped by the person: said in grey, not as an error. */
  stopped?: boolean;
  done?: boolean;
}

const CHIP = 'inline-block px-1.5 mx-0.5 rounded-full text-[11px] leading-[18px] align-baseline';

/** A ref in the answer, as a small chip naming the item: it points at the item's card below the answer,
 *  or opens the conversation or contact it names. */
function RefChip({ askRef }: { askRef: AskRef }) {
  const ctx = useContext(RefContext);
  const n = ctx?.order.get(askRef.key ?? askRef.ref);
  if (ctx && n !== undefined) {
    return (
      <button type="button" onClick={() => ctx.focus(ctx.turn, n)} title="Show this item"
        className={`${CHIP} bg-accent-wash text-accent hover:underline`}>
        {askRef.label} {n + 1}
      </button>
    );
  }
  if (ctx?.open && askRef.opens) {
    const opens = askRef.opens;
    return (
      <button type="button" onClick={() => ctx.open?.(opens)} title={`Open this ${askRef.label}`}
        className={`${CHIP} bg-accent-wash text-accent hover:underline`}>
        {askRef.label}
      </button>
    );
  }
  return <span className={`${CHIP} bg-[var(--bg-elevated)] text-text-secondary`}>{askRef.label}</span>;
}

/** The answer's light formatting (paragraphs, lists, tables, bold, code) as React elements: never HTML from it.
 *  Refs (vm:9, [msg:17:4521], `call:4`) become chips. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = new RegExp(`(\\*\\*[^*]+\\*\\*|\`[^\`]+\`|${REF_PATTERN})`, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    const refs = token.startsWith('**') ? null : refsIn(token);
    if (token.startsWith('**')) out.push(<strong key={k++}>{inline(token.slice(2, -2))}</strong>);
    else if (refs) for (const r of refs) out.push(<RefChip key={k++} askRef={r} />);
    else if (token.startsWith('`')) out.push(<code key={k++} className="font-mono text-[12px] bg-[var(--bg-elevated)] px-1 rounded">{token.slice(1, -1)}</code>);
    else out.push(token);
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const SHOWN_ITEMS = 8;

/**
 * Each ref's record: from the index when it holds it, else read from the engine once the index has
 * been read (a deleted voicemail, an undated photo, an old message). undefined while still looking,
 * null when it can't be found.
 */
function useItemRecords(refs: AskRef[], items: AskItems): (r: AskRef) => TimelineEntry | null | undefined {
  const [found, setFound] = useState<Map<string, TimelineEntry | null>>(() => new Map());
  const missing = items.reading ? [] : refs.filter(r => r.key && !items.find(r.key) && !found.has(r.key));
  const missingKeys = missing.map(r => r.key).join(' ');
  useEffect(() => {
    if (!missing.length) return;
    let live = true;
    (async () => {
      for (const r of missing) {
        let entry: TimelineEntry | null = null;
        try {
          entry = await resolveRef(items.udid, r);
        } catch {
          entry = null;
        }
        if (!live) return;
        setFound(prev => new Map(prev).set(r.key as string, entry));
      }
    })();
    return () => { live = false; };
  }, [missingKeys, items.udid]);  // eslint-disable-line react-hooks/exhaustive-deps
  return r => {
    if (!r.key) return null;
    const entry = items.find(r.key);
    if (entry) return entry;
    if (found.has(r.key)) return found.get(r.key) ?? null;
    return undefined;
  };
}

/** The items an answer cites, as the Timeline's own cards: a photo opens full size, a voicemail plays,
 *  a message opens in its conversation. */
function AnswerItems({ refs, items, turn }: { refs: AskRef[]; items: AskItems; turn: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? refs : refs.slice(0, SHOWN_ITEMS);
  const record = useItemRecords(shown, items);

  // A chip for a card that isn't shown yet shows them all first.
  useEffect(() => {
    const onFocus = (e: Event) => {
      const { turn: t, n } = (e as CustomEvent).detail || {};
      if (t === turn && n >= SHOWN_ITEMS) setAll(true);
    };
    window.addEventListener('ask-item-focus', onFocus);
    return () => window.removeEventListener('ask-item-focus', onFocus);
  }, [turn]);

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {shown.map((r, n) => {
        const entry = record(r);
        return (
          <div key={r.ref} id={`ask-item-${turn}-${n}`} className="flex items-start gap-2 rounded-lg transition-shadow">
            <span className="w-3 pt-3 text-[11px] font-mono text-text-tertiary text-right flex-shrink-0">{n + 1}</span>
            <div className="flex-1 min-w-0">
              {entry ? (
                <TimelineEntryCard entry={entry} udid={items.udid} withDate
                  onOpenMessage={items.onOpenMessage} onOpenWhatsApp={items.onOpenWhatsApp} />
              ) : entry === undefined ? (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-rule text-xs text-text-tertiary">
                  <OrganicLoader size={14} /> Finding this {r.label}…
                </div>
              ) : (
                <div className="px-3 py-2.5 rounded-lg border border-rule text-xs text-text-tertiary">
                  This {r.label} couldn't be shown here.
                </div>
              )}
            </div>
          </div>
        );
      })}
      {!all && refs.length > SHOWN_ITEMS && (
        <button type="button" onClick={() => setAll(true)} className="self-start ml-5 text-xs text-accent hover:underline">
          Show {refs.length - SHOWN_ITEMS} more
        </button>
      )}
    </div>
  );
}

/** Scrolls to an answer's card and rings it for a moment. */
function focusItem(turn: number, n: number) {
  window.dispatchEvent(new CustomEvent('ask-item-focus', { detail: { turn, n } }));
  setTimeout(() => {
    const el = document.getElementById(`ask-item-${turn}-${n}`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el.classList.add('ring-2', 'ring-accent');
    setTimeout(() => el.classList.remove('ring-2', 'ring-accent'), 1400);
  }, 30);
}

const LIST_LINE = /^\s*([-*•]|\d+[.)])\s+/;
const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*$/;

type RunKind = 'list' | 'table' | 'text';
const kindOf = (line: string): RunKind => TABLE_LINE.test(line) ? 'table' : LIST_LINE.test(line) ? 'list' : 'text';
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

function Table({ lines }: { lines: string[] }) {
  const hasHead = lines.length > 1 && TABLE_RULE.test(lines[1]);
  const rows = lines.filter(l => !TABLE_RULE.test(l)).map(cells);
  const head = hasHead ? rows[0] : null;
  const body = hasHead ? rows.slice(1) : rows;
  const cell = 'px-1.5 py-1 border-b border-[var(--border-subtle)] text-left';
  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[12.5px] leading-snug">
        {head && (
          <thead>
            <tr>{head.map((c, j) => <th key={j} className={`${cell} font-semibold align-bottom`}>{inline(c)}</th>)}</tr>
          </thead>
        )}
        <tbody>
          {body.map((row, j) => (
            <tr key={j}>{row.map((c, n) => <td key={n} className={`${cell} align-top`}>{inline(c)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Answer({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <>
      {blocks.flatMap((block, i) => {
        // Runs of list lines become lists, of table lines tables; the lines between them, paragraphs.
        const runs: { kind: RunKind; lines: string[] }[] = [];
        for (const l of block.split('\n').filter(x => x.trim())) {
          const kind = kindOf(l);
          const last = runs[runs.length - 1];
          if (last && last.kind === kind) last.lines.push(l);
          else runs.push({ kind, lines: [l] });
        }
        return runs.map((run, r) => {
          const key = `${i}.${r}`;
          if (run.kind === 'table') return <Table key={key} lines={run.lines} />;
          if (run.kind === 'list') {
            const items = run.lines.map((l, j) => <li key={j}>{inline(l.replace(LIST_LINE, ''))}</li>);
            return /^\s*\d/.test(run.lines[0])
              ? <ol key={key} className="list-decimal pl-5 my-2 space-y-1">{items}</ol>
              : <ul key={key} className="list-disc pl-5 my-2 space-y-1">{items}</ul>;
          }
          return (
            <p key={key} className="my-2">
              {run.lines.map((l, j) => (
                <span key={j}>
                  {j > 0 && <br />}
                  {/^#{1,4}\s/.test(l) ? <strong>{inline(l.replace(/^#{1,4}\s/, ''))}</strong> : inline(l)}
                </span>
              ))}
            </p>
          );
        });
      })}
    </>
  );
}

/** One answer: its text with refs as chips, its cards once it's finished, then the rest (activity, timing). */
function AssistantTurn({ turn, text, done, items, children }: {
  turn: number; text: string; done: boolean; items: AskItems | null; children: ReactNode;
}) {
  const refs = useMemo(() => findRefs(text), [text]);
  const withCards = items ? refs.filter(r => r.card) : [];
  const ctx = useMemo(() => ({
    order: new Map(withCards.map((r, n) => [r.key ?? r.ref, n])),
    turn,
    focus: focusItem,
    open: items ? (o: RefOpens) => items.openTab(o.tab, { chatId: o.chatId, waChatId: o.waChatId, contactId: o.contactId }) : null,
  }), [withCards.map(r => r.ref).join(' '), turn, items]);  // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="my-3">
      <RefContext.Provider value={ctx}>
        {text && <div className="leading-relaxed break-words"><Answer text={text} /></div>}
      </RefContext.Provider>
      {done && items && withCards.length > 0 && <AnswerItems refs={withCards} items={items} turn={turn} />}
      {children}
    </div>
  );
}

/** "claude-opus-5-5" -> "Claude Opus 5.5". */
function modelLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (!m) return id;
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/** Ready-made questions, one button each. */
function Questions({ of, onAsk, disabled }: { of: AskSuggestion[]; onAsk: (s: AskSuggestion) => void; disabled: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      {of.map(s => (
        <button key={s.id} type="button" onClick={() => onAsk(s)} disabled={disabled}
          className="text-left px-3 py-2 rounded-lg border border-border-strong hover:bg-[var(--bg-elevated)] text-text-primary disabled:opacity-60">
          {s.text}
        </button>
      ))}
    </div>
  );
}

/** Who gets the question and what's read to answer it, said before the first one is sent to them. */
function Notice({ question, who, direct, onRead, onCancel }: {
  question: string; who: AskWho; direct: boolean; onRead: () => void; onCancel: () => void;
}) {
  const [what, rest] = noticeWords(who, direct);
  return (
    <div className="my-3 rounded-xl border border-border-strong bg-[var(--bg-elevated)] px-4 py-3 text-[13px] text-text-secondary" data-ask-notice>
      <p className="mb-2 text-text-primary font-medium">Before Ask answers “{question}”</p>
      <p className="mb-2">{what}</p>
      <p className="mb-3">
        {rest}{' '}
        {!direct && (
          <button type="button" className="text-accent hover:underline"
            onClick={() => window.openextract.openExternal('https://www.openextract.app/privacy#ask')}>
            Privacy
          </button>
        )}
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={onRead} autoFocus
          className="px-3 py-1.5 rounded-lg bg-accent text-white text-[13px] font-medium">
          OK, ask it
        </button>
        <button type="button" onClick={onCancel} className="px-3 py-1.5 rounded-lg text-text-secondary hover:text-text-primary">Not now</button>
      </div>
    </div>
  );
}

/** Why no more questions can be asked now, a key to buy for this iPhone, and the box for one. */
function Limit({ message, standing, onKey }: { message: string; standing: AskStanding | null; onKey: () => void }) {
  // Nothing to buy once questions can be asked again (a key went in)
  const canAsk = !!standing?.next;
  return (
    <div className="my-3 rounded-xl border border-border-strong px-4 py-3 text-[13px]" data-ask-limit>
      <p className="text-text-primary mb-3">{message}</p>
      {!canAsk && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => window.openextract.openExternal(standing?.buy || 'https://www.openextract.app/ai/buy')}
            className="px-3 py-1.5 rounded-lg bg-accent text-white font-medium">
            Buy a key: {standing?.price || '$29'} for {standing?.key_questions || 30} questions
          </button>
          <button type="button" onClick={onKey} className="px-3 py-1.5 rounded-lg border border-border-strong text-text-primary">
            I have a key
          </button>
        </div>
      )}
    </div>
  );
}

/** Where a key is pasted: openextract.app checks it, and a good one is kept on this computer. */
function KeyBox({ onAdd, onClose }: { onAdd: (text: string) => Promise<string | null>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    const said = await onAdd(text);
    setBusy(false);
    if (said) setProblem(said);
  };
  return (
    <div className="mb-2 rounded-xl border border-border-strong px-3 py-2.5 text-[13px]" data-ask-key>
      <label htmlFor="ask-key" className="block text-text-primary mb-1.5">
        Paste your OpenExtract AI key for this iPhone
      </label>
      <textarea id="ask-key" value={text} onChange={e => setText(e.target.value)} rows={2} spellCheck={false} autoFocus
        placeholder="OEAI1-…" className="w-full resize-none rounded-lg border border-border-strong bg-base px-2 py-1.5 font-mono text-[12px] text-text-primary focus:outline-none focus:ring-2 focus:ring-accent" />
      {problem && <p className="text-xs text-apple-error mt-1">{problem}</p>}
      <div className="flex gap-2 mt-2">
        <button type="button" onClick={add} disabled={!text.trim() || busy}
          className="px-3 py-1.5 rounded-lg bg-accent text-white font-medium disabled:opacity-50">
          {busy ? 'Checking…' : 'Use this key'}
        </button>
        <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg text-text-secondary hover:text-text-primary">Cancel</button>
      </div>
    </div>
  );
}

/**
 * Ask about the open backup: Claude, or whichever model openextract.app says answers, with the backup's
 * tools (OpenExtract AI's, reading only this backup) and nothing else.
 *
 * `quiet`: the panel opened by itself beside the backup. It offers its questions, and that's all: Ask's
 * program doesn't start and openextract.app isn't asked anything until the person uses it (a question, the
 * text box or a key). Opened by the person, it gets the backup ready at once, so the first answer is quicker.
 */
export default function AskPanel({ api, udid, backupDir, quiet = false, hasCalendar = false, onStart, onClose, deviceName, items }: {
  api: AskApi;
  udid: string;
  backupDir?: string;
  quiet?: boolean;
  /** The backup has calendar events, so the question about them can be offered. */
  hasCalendar?: boolean;
  /** Ask is being used: its answers will need the backup's records. */
  onStart?: () => void;
  onClose: () => void;
  deviceName: string;
  /** Shows the items an answer cites as cards (without it, refs are just labels). */
  items?: AskItems | null;
}) {
  // Who answers, as the app says: Claude, or another model openextract.app uses or offers
  const [who, setWho] = useState<AskWho>(CLAUDE);
  const [choices, setChoices] = useState<AskWho[]>([]);
  // The Claude that wrote the last answer (openextract.app's fallback may be another than usual)
  const [model, setModel] = useState<string>('claude-opus-5-5');
  // The test build's questions don't pass through openextract.app
  const [direct, setDirect] = useState(false);
  const [meaning, setMeaning] = useState<AskMeaning | null>(null);
  const [suggestions, setSuggestions] = useState<AskSuggestion[]>([]);
  const [starting, setStarting] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [standing, setStanding] = useState<AskStanding | null>(null);
  // Who the notice has been read for (AskWho.to). Not read until the app says it was: a question asked
  // before that shows the notice
  const [readFor, setReadFor] = useState<string[]>([]);
  const noticeRead = readFor.includes(who.to);
  /** The first question, waiting for the notice to be read. */
  const [held, setHeld] = useState<{ text: string; suggestion?: string } | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyAdded, setKeyAdded] = useState(false);
  // "Was Ask useful?": due after the third answer on this computer, and kept until it's sent or closed
  const [survey, setSurvey] = useState<false | 'due' | 'sent'>(false);
  const idRef = useRef<string | null>(null);
  const lastId = useRef<string | null>(null);
  // The question last sent: one refused for want of questions goes back in the box, to send with a key
  const asked = useRef('');
  const askedAs = useRef<string | undefined>(undefined);
  // Counts questions sent or stopped, so one stopped while the backup was still opening is never sent
  const run = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const cardBox = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const whoRef = useRef(who);
  whoRef.current = who;
  const answering = (now?: Partial<AskAnswering>) => {
    const next = now?.who ?? CLAUDE;
    setWho(next);
    if (now?.noticeRead) setReadFor(prev => (prev.includes(next.to) ? prev : [...prev, next.to]));
  };

  useEffect(() => {
    return api.onEvent((id: string, event: AskEvent) => {
      if (event.type === 'standing' && id === lastId.current) {
        setStanding(event.standing);
        return;
      }
      if (event.type === 'meaning' && id === lastId.current) {
        setMeaning({ state: event.state, done: event.done, total: event.total });
        return;
      }
      if (id !== idRef.current) return;
      if (event.type === 'survey') {
        setSurvey('due');
        return;
      }
      if (event.type === 'who') {
        setWho(event.who);
        return;
      }
      if (event.type === 'notice') {
        // Not sent: whoever answers now isn't who the notice was read for. The question waits for it.
        setWho(event.who);
        setReadFor(prev => prev.filter(to => to !== event.who.to));
        setBusy(false);
        setTurns(prev => (prev[prev.length - 1]?.role === 'assistant' && !prev[prev.length - 1].done ? prev.slice(0, -2) : prev));
        if (asked.current) setHeld({ text: asked.current, suggestion: askedAs.current });
        setText(cur => cur || asked.current); // still in the box if they choose "Not now"
        return;
      }
      if (event.type === 'fresh') {
        setTurns(prev => {
          const next = [...prev];
          next.splice(Math.max(0, next.length - 2), 0, { role: 'note', text: "Earlier questions aren't sent with this one: the conversation got too long to send. Ask again about anything you need from them." });
          return next;
        });
        return;
      }
      if (event.type === 'limit') {
        if (event.standing) setStanding(event.standing);
        setBusy(false);
        setText(cur => cur || asked.current);
        setTurns(prev => {
          const next = [...prev];
          const t = next[next.length - 1];
          if (t?.role === 'assistant' && !t.done) next[next.length - 1] = { ...t, done: true, activity: undefined, limit: true, text: '', error: event.message };
          return next;
        });
        return;
      }
      setTurns(prev => {
        const next = [...prev];
        const lastTurn = next[next.length - 1];
        if (!lastTurn || lastTurn.role !== 'assistant' || lastTurn.done) return prev; // a stopped answer stays stopped
        const t = { ...lastTurn };
        if (event.type === 'text') {
          t.text += event.text;
          t.activity = undefined;
        } else if (event.type === 'text_start') {
          if (t.text.trim()) t.text += '\n\n';
        } else if (event.type === 'tool') {
          t.activity = event.label;
        } else if (event.type === 'done') {
          t.done = true;
          t.activity = undefined;
          t.seconds = event.seconds;
          t.tools = event.tools;
          if (event.model) setModel(event.model);
          if (event.isError && !t.text) t.error = `${nameOf(whoRef.current)} couldn't answer that.`;
        } else if (event.type === 'error') {
          t.done = true;
          t.activity = undefined;
          t.error = event.message;
        }
        next[next.length - 1] = t;
        return next;
      });
      if (event.type === 'done' || event.type === 'error') setBusy(false);
      if (event.type === 'error') idRef.current = null; // the next question starts a new conversation
    });
  }, [api]);

  useEffect(() => {
    const box = list.current;
    if (!box || !(turns.length || held)) return;
    // A card left open is tall: stop at its first question, so the answer above it stays in view
    const card = cardBox.current?.getBoundingClientRect();
    box.scrollTo({ top: card && card.height > 200 ? box.scrollTop + card.top + 90 - box.getBoundingClientRect().bottom : box.scrollHeight });
  }, [turns, held, standing?.next, survey]);

  // The last question left has been answered: openextract.app says what comes next (a key), so the panel
  // shows that rather than offering questions it can't ask.
  const usedUp = !busy && !!standing?.next && noneLeft(standing);
  useEffect(() => {
    if (usedUp && idRef.current) api.standing(idRef.current).then(setStanding).catch(() => {});
  }, [usedUp, api]);

  // Ends the conversation when the panel closes.
  useEffect(() => () => {
    if (idRef.current) api.stop(idRef.current);
  }, [api]);

  // Notices move left of the panel while it's open, so they never cover the question box.
  useEffect(() => {
    document.body.classList.add('ask-open');
    return () => document.body.classList.remove('ask-open');
  }, []);

  const startingRef = useRef<Promise<string | null> | null>(null);
  const ensureConversation = (): Promise<string | null> => {
    if (idRef.current) return Promise.resolve(idRef.current);
    if (startingRef.current) return startingRef.current;
    setStarting(true);
    setProblem(null);
    onStart?.();
    const started = (async () => {
      try {
        const opened = await api.start(udid, backupDir);
        if (opened.model) setModel(opened.model);
        if (opened.suggestions?.length) setSuggestions(opened.suggestions);
        setStanding(opened.standing ?? null);
        answering(opened);
        setChoices(opened.choices ?? []);
        setDirect(!!opened.direct);
        setMeaning(opened.meaning ?? null);
        if (opened.problem) setProblem(opened.problem);
        idRef.current = opened.id;
        lastId.current = opened.id;
        return opened.id;
      } catch (err: any) {
        setProblem(String(err?.message ?? err));
        return null;
      } finally {
        setStarting(false);
        startingRef.current = null;
      }
    })();
    startingRef.current = started;
    return started;
  };

  // The questions to offer, from this computer alone. Then, if the person opened the panel, the backup
  // opens for Ask at once, so the first question doesn't wait for it.
  useEffect(() => {
    let live = true;
    api.intro(udid, backupDir).then(intro => {
      if (live && intro?.survey) setSurvey(cur => cur || 'due');
      if (!live || !intro || idRef.current) return;
      setModel(intro.model);
      setSuggestions(intro.suggestions);
      answering(intro);
      setChoices(intro.choices ?? []);
      setDirect(!!intro.direct);
    }).catch(() => {});
    if (!quiet) ensureConversation();
    return () => { live = false; };
  }, [udid]);  // eslint-disable-line react-hooks/exhaustive-deps

  const addKey = async (keyText: string): Promise<string | null> => {
    const id = await ensureConversation();
    if (!id) return 'Ask isn\'t ready: see above.';
    try {
      const out = await api.addKey(id, keyText);
      if (out.problem) return out.problem;
      if (out.standing) setStanding(out.standing);
      setKeyOpen(false);
      setKeyAdded(true);
      return null;
    } catch (err: any) {
      return String(err?.message ?? err);
    }
  };

  const endSurvey = (how: 'sent' | 'dismissed') => {
    api.endSurvey(how).catch(() => {});
    setSurvey(how === 'sent' ? 'sent' : false);
    // The card's gone, so the keyboard goes back to the question box (which starts Ask, if it hasn't been used)
    if (how === 'dismissed' && idRef.current) input.current?.focus();
  };

  // A network's count frees up by itself, so that question can be tried again; the others need a key
  const blocked = standing?.next === null && standing.why !== 'free_network';

  const send = async (question: string, suggestion?: string, read = noticeRead) => {
    const q = question.trim();
    if (!q || busy || blocked) return;
    if (!read) {
      setHeld({ text: q, suggestion });
      return;
    }
    setHeld(null);
    setText('');
    asked.current = q;
    askedAs.current = suggestion;
    setKeyAdded(false);
    setSurvey(cur => cur === 'sent' ? false : cur);
    const mine = ++run.current;
    const ready = !!idRef.current;
    setTurns(prev => [...prev, { role: 'user', text: q, suggestion },
      { role: 'assistant', text: '', activity: ready ? 'Thinking' : 'Getting your backup ready' }]);
    setBusy(true);
    const id = await ensureConversation();
    if (run.current !== mine) return; // stopped while the backup was opening
    if (!id) {
      // Not lost: the problem shows above the box, and the question is back in it to send again
      setTurns(prev => prev.slice(0, -2));
      setText(cur => cur || q);
      setBusy(false);
      return;
    }
    if (!ready) {
      setTurns(prev => {
        const next = [...prev];
        const t = next[next.length - 1];
        if (t?.role === 'assistant' && !t.done) next[next.length - 1] = { ...t, activity: 'Thinking' };
        return next;
      });
    }
    try {
      await api.send(id, q);
    } catch (err: any) {
      // Refused at once: the conversation is over (its ask server ended), so the next question starts a
      // new one, and this question waits in the box to be asked again
      if (idRef.current === id) idRef.current = null;
      setText(cur => cur || q);
      setBusy(false);
      setTurns(prev => {
        const next = [...prev];
        next[next.length - 1] = { role: 'assistant', text: '', done: true, error: String(err?.message ?? err) };
        return next;
      });
    }
  };

  const readNotice = () => {
    setReadFor(prev => [...prev, who.to]);
    api.readNotice(who.to).catch(() => {});
    if (held) send(held.text, held.suggestion, true);
  };

  // Another model starts the conversation over: it shouldn't be sent the last one's answers, and its own can
  // then be told apart
  const pick = async (id: string) => {
    if (id === who.id) return;
    run.current++;
    setBusy(false);
    setHeld(null);
    setTurns([]);
    setProblem(null);
    if (startingRef.current) await startingRef.current;
    try {
      answering(await api.setModel(idRef.current, id));
    } catch (err: any) {
      setProblem(String(err?.message ?? err));
    }
  };

  const stop = () => {
    run.current++;
    if (idRef.current) api.cancel(idRef.current);
    setBusy(false);
    setTurns(prev => {
      const next = [...prev];
      const t = next[next.length - 1];
      if (t?.role === 'assistant' && !t.done) next[next.length - 1] = { ...t, done: true, activity: undefined, stopped: true };
      return next;
    });
  };

  const ask = (s: AskSuggestion) => { send(s.text, s.id); };
  const offered = forBackup(suggestions, { calendar: hasCalendar });
  const featured = offered.filter(s => s.featured);
  const more = offered.filter(s => !s.featured);
  // After an answer: the next few ready-made questions, featured ones first
  const next = notAnswered([...featured, ...more], turns).slice(0, 3);
  const left = leftWords(standing);
  const label = who.maker === 'Anthropic' && /^claude-/.test(model) && who.id === CLAUDE.id ? modelLabel(model) : who.label;
  const learning = meaningWords(meaning);
  const lastTurn = turns[turns.length - 1];
  // The limit card after the last answer, unless the last question just showed it
  const showLimit = blocked && !(lastTurn?.limit) && !busy;

  return (
    <aside className="w-[440px] max-w-[45vw] flex-shrink-0 border-l border-rule bg-surface flex flex-col min-h-0" aria-label="Ask about this backup" data-ask-panel>
      <div className="px-5 py-3.5 border-b border-rule flex items-start gap-3">
        <AskIcon className="text-accent mt-0.5" size={20} />
        <div className="flex-1 min-w-0">
          <div className="text-[15px] font-medium text-text-primary">Ask about {deviceName}</div>
          <div className="text-xs text-text-tertiary" data-ask-left>
            {choices.length > 1 ? (
              <select value={who.id} onChange={e => pick(e.target.value)} aria-label="Which AI model answers" data-ask-model
                title="Choosing another model starts a new conversation"
                className="-ml-1 bg-transparent text-text-secondary rounded border border-border-strong px-1 py-0.5 focus:outline-none focus:ring-2 focus:ring-accent">
                {choices.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            ) : label}{left ? ` · ${left}` : ''}
          </div>
        </div>
        <button onClick={onClose} className="text-text-tertiary hover:text-text-primary text-xl leading-none" aria-label="Close Ask">×</button>
      </div>

      <div ref={list} className="flex-1 overflow-y-auto px-5 py-4 text-sm text-text-primary">
        {turns.length === 0 && (
          <div className="text-text-secondary">
            <p className="mb-3">Ask anything about this backup in plain words. {nameOf(who)} looks through the messages, calls, notes, calendar and photos, and says where it found each thing.</p>
            <Questions of={featured} onAsk={ask} disabled={busy || blocked} />
            {more.length > 0 && (
              <>
                <div className="mt-4 mb-1.5 text-xs text-text-tertiary">More to try</div>
                <div className="flex flex-col gap-1">
                  {more.map(s => (
                    <button key={s.id} type="button" onClick={() => ask(s)} disabled={busy || blocked}
                      className="text-left text-[13px] text-accent hover:underline disabled:opacity-60">
                      {s.text}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {turns.map((t, i) => t.role === 'note' ? (
          <div key={i} className="my-3 text-xs text-text-tertiary border-t border-rule pt-2">{t.text}</div>
        ) : t.limit ? (
          <Limit key={i} message={t.error || ''} standing={standing} onKey={() => setKeyOpen(true)} />
        ) : t.role === 'user' ? (
          <div key={i} className="flex justify-end my-3">
            <div className="max-w-[85%] px-3.5 py-2 rounded-2xl bg-accent text-white whitespace-pre-wrap break-words">{t.text}</div>
          </div>
        ) : (
          <AssistantTurn key={i} turn={i} text={t.text} done={!!t.done} items={items ?? null}>
            {!t.done && t.activity && (
              <div className="flex items-center gap-2 text-text-tertiary text-xs my-2">
                <OrganicLoader size={16} />
                {t.activity}…
              </div>
            )}
            {t.error && <div className="text-xs text-apple-error my-1">{t.error}</div>}
            {t.stopped && <div className="text-xs text-text-tertiary my-1">Stopped.</div>}
            {t.done && t.seconds !== undefined && !t.error && (
              <div className="text-[11px] font-mono text-text-tertiary">
                {t.seconds} s{t.tools ? ` · ${t.tools} look-up${t.tools === 1 ? '' : 's'}` : ''}
              </div>
            )}
          </AssistantTurn>
        ))}
        {turns.length > 0 && !busy && !blocked && !usedUp && !held && next.length > 0 && (
          <div className="mt-5" data-ask-next>
            <div className="mb-1.5 text-xs text-text-tertiary">Ask another</div>
            <Questions of={next} onAsk={ask} disabled={false} />
          </div>
        )}
        {held && !noticeRead && <Notice question={held.text} who={who} direct={direct} onRead={readNotice} onCancel={() => setHeld(null)} />}
        {starting && !busy && <div className="flex items-center gap-2 text-text-tertiary text-xs my-2"><OrganicLoader size={16} /> Getting your backup ready…</div>}
        {problem && <div className="text-sm text-apple-error my-2">{problem}</div>}
        {showLimit && standing?.message && <Limit message={standing.message} standing={standing} onKey={() => setKeyOpen(true)} />}
        {keyAdded && (
          <div className="my-3 text-[13px] text-text-secondary" role="status">Your key is saved on this computer.{left ? ` ${left}.` : ''}</div>
        )}
        {/* Last, so it never comes between an answer and what can be asked or bought next. Out of the way
            while an answer is written, with what's been filled in kept. */}
        {survey && (
          <div ref={cardBox} hidden={busy}>
            <SurveyCard fairWords={fairQuestion(standing)} onEnd={endSurvey} />
          </div>
        )}
      </div>

      <form className="border-t border-rule p-3" onSubmit={e => { e.preventDefault(); send(text); }}>
        {learning && <p className="text-[11px] text-text-tertiary mb-2 px-1" data-ask-meaning>{learning}</p>}
        {keyOpen && <KeyBox onAdd={addKey} onClose={() => setKeyOpen(false)} />}
        <div className="flex items-end gap-2 rounded-xl border border-border-strong bg-base px-3 py-2 focus-within:ring-2 focus-within:ring-accent">
          <textarea ref={input} value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Ask about this backup…"
            onFocus={() => { if (!problem) ensureConversation(); }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }}
            className="flex-1 resize-none bg-transparent text-sm text-text-primary focus:outline-none placeholder:text-text-tertiary" />
          {busy ? (
            <button type="button" onClick={stop} title="Stop" className="w-8 h-8 rounded-full bg-[var(--bg-elevated)] flex items-center justify-center text-text-primary">
              <StopIcon size={14} />
            </button>
          ) : (
            <button type="submit" disabled={!text.trim() || blocked} title="Ask" className="w-8 h-8 rounded-full bg-accent text-white flex items-center justify-center disabled:opacity-40">
              <SendIcon size={16} />
            </button>
          )}
        </div>
        <p className="text-[11px] text-text-tertiary mt-2 px-1">
          {footerWords(who, direct)}{' '}
          {!keyOpen && !direct && (
            <button type="button" onClick={() => { setKeyOpen(true); ensureConversation(); }} className="text-accent hover:underline">Have a key?</button>
          )}
        </p>
      </form>
    </aside>
  );
}
