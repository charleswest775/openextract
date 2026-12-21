import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import OrganicLoader from '../shared/OrganicLoader';
import TimelineEntryCard from '../timeline/TimelineEntryCard';
import { AskIcon, SendIcon, StopIcon } from './AskIcons';
import type { AskApi, AskEvent, AskSuggestion } from '../../lib/ask';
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
  role: 'user' | 'assistant';
  text: string;
  activity?: string;
  tools?: number;
  seconds?: number;
  /** What answering cost, in dollars (the test build shows it). */
  cost?: number;
  error?: string;
  /** Stopped by the person: said in grey, not as an error. */
  stopped?: boolean;
  done?: boolean;
}

/** "about 8¢", "$1.20". */
function costWords(dollars: number): string {
  if (dollars < 0.995) return `about ${Math.max(1, Math.round(dollars * 100))}¢`;
  return `$${dollars.toFixed(2)}`;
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
        {text && <div className="leading-relaxed"><Answer text={text} /></div>}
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

/**
 * Ask about the open backup: Claude, through the Claude API, with the backup's tools (OpenExtract
 * AI's, reading only this backup) and nothing else.
 */
export default function AskPanel({ api, udid, backupDir, onClose, deviceName, items }: {
  api: AskApi;
  udid: string;
  backupDir?: string;
  onClose: () => void;
  deviceName: string;
  /** Shows the items an answer cites as cards (without it, refs are just labels). */
  items?: AskItems | null;
}) {
  // The model answering, as the conversation's start says (Opus 5.5 unless the build chose another).
  const [model, setModel] = useState<string>('claude-opus-5-5');
  const [suggestions, setSuggestions] = useState<AskSuggestion[]>([]);
  const [starting, setStarting] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState('');
  const idRef = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    return api.onEvent((id: string, event: AskEvent) => {
      if (id !== idRef.current) return;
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
          t.cost = event.cost;
          if (event.model) setModel(event.model);
          if (event.isError && !t.text) t.error = "Claude couldn't answer that.";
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
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [turns]);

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
    const started = (async () => {
      try {
        const opened = await api.start(udid, backupDir);
        if (opened.model) setModel(opened.model);
        if (opened.suggestions?.length) setSuggestions(opened.suggestions);
        idRef.current = opened.id;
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

  // The backup opens for Ask as soon as the panel does, so the first question doesn't wait for it.
  useEffect(() => {
    ensureConversation();
  }, [udid]);  // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setText('');
    const id = await ensureConversation();
    if (!id) {
      setText(q); // not lost: the problem shows above, and the question is still there to send again
      return;
    }
    setTurns(prev => [...prev, { role: 'user', text: q }, { role: 'assistant', text: '', activity: 'Thinking' }]);
    setBusy(true);
    try {
      await api.send(id, q);
    } catch (err: any) {
      setBusy(false);
      setTurns(prev => {
        const next = [...prev];
        next[next.length - 1] = { role: 'assistant', text: '', done: true, error: String(err?.message ?? err) };
        return next;
      });
    }
  };

  const stop = () => {
    if (idRef.current) api.cancel(idRef.current);
    setBusy(false);
    setTurns(prev => {
      const next = [...prev];
      const t = next[next.length - 1];
      if (t?.role === 'assistant' && !t.done) next[next.length - 1] = { ...t, done: true, activity: undefined, stopped: true };
      return next;
    });
  };

  const featured = suggestions.filter(s => s.featured);
  const more = suggestions.filter(s => !s.featured);

  return (
    <aside className="w-[440px] max-w-[45vw] flex-shrink-0 border-l border-rule bg-surface flex flex-col min-h-0" aria-label="Ask about this backup" data-ask-panel>
      <div className="px-5 py-3.5 border-b border-rule flex items-start gap-3">
        <AskIcon className="text-accent mt-0.5" size={20} />
        <div className="flex-1 min-w-0">
          <div className="text-[15px] font-medium text-text-primary">Ask about {deviceName}</div>
          <div className="text-xs text-text-tertiary">
            {modelLabel(model)} · through the Claude API, on your Claude Console account
          </div>
        </div>
        <button onClick={onClose} className="text-text-tertiary hover:text-text-primary text-xl leading-none" aria-label="Close Ask">×</button>
      </div>

      <div ref={list} className="flex-1 overflow-y-auto px-5 py-4 text-sm text-text-primary">
        {turns.length === 0 && (
          <div className="text-text-secondary">
            <p className="mb-3">Ask anything about this backup in plain words. Claude looks through the messages, calls, notes, calendar and photos, and says where it found each thing.</p>
            <div className="flex flex-col gap-2">
              {featured.map(s => (
                <button key={s.text} onClick={() => send(s.text)} disabled={busy || starting}
                  className="text-left px-3 py-2 rounded-lg border border-border-strong hover:bg-[var(--bg-elevated)] text-text-primary disabled:opacity-60">
                  {s.text}
                </button>
              ))}
            </div>
            {more.length > 0 && (
              <>
                <div className="mt-4 mb-1.5 text-xs text-text-tertiary">More to try</div>
                <div className="flex flex-col gap-1">
                  {more.map(s => (
                    <button key={s.text} onClick={() => send(s.text)} disabled={busy || starting}
                      className="text-left text-[13px] text-accent hover:underline disabled:opacity-60">
                      {s.text}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {turns.map((t, i) => t.role === 'user' ? (
          <div key={i} className="flex justify-end my-3">
            <div className="max-w-[85%] px-3.5 py-2 rounded-2xl bg-accent text-white whitespace-pre-wrap">{t.text}</div>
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
                {t.cost !== undefined ? ` · ${costWords(t.cost)}` : ''}
              </div>
            )}
          </AssistantTurn>
        ))}
        {starting && <div className="flex items-center gap-2 text-text-tertiary text-xs my-2"><OrganicLoader size={16} /> Getting your backup ready…</div>}
        {problem && <div className="text-sm text-apple-error my-2">{problem}</div>}
      </div>

      <form className="border-t border-rule p-3" onSubmit={e => { e.preventDefault(); send(text); }}>
        <div className="flex items-end gap-2 rounded-xl border border-border-strong bg-base px-3 py-2 focus-within:ring-2 focus-within:ring-accent">
          <textarea ref={input} value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Ask about this backup…"
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }}
            className="flex-1 resize-none bg-transparent text-sm text-text-primary focus:outline-none placeholder:text-text-tertiary" />
          {busy ? (
            <button type="button" onClick={stop} title="Stop" className="w-8 h-8 rounded-full bg-[var(--bg-elevated)] flex items-center justify-center text-text-primary">
              <StopIcon size={14} />
            </button>
          ) : (
            <button type="submit" disabled={!text.trim() || starting} title="Ask" className="w-8 h-8 rounded-full bg-accent text-white flex items-center justify-center disabled:opacity-40">
              <SendIcon size={16} />
            </button>
          )}
        </div>
        <p className="text-[11px] text-text-tertiary mt-2 px-1">
          Your question and the parts of the backup Claude reads to answer it go to Anthropic. OpenExtract doesn't keep
          the conversation. Test build: each question is billed to your Claude Console account.
        </p>
      </form>
    </aside>
  );
}
