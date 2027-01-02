import { memo, useState, useEffect, useMemo } from 'react';
import { ChevronDown, ChevronUp, PhoneIncoming, PhoneMissed, PhoneOutgoing } from 'lucide-react';
import { CallIcon, LockIcon } from '../shared/Icons';
import { formatDateTime } from '../../lib/dates';
import { displayName, formatPhone } from '../../lib/people';
import OrganicLoader from '../shared/OrganicLoader';
import { ReportProblemButton } from '../shared/Feedback';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import SomeUnreadable from '../shared/SomeUnreadable';
import { SaveButtons } from '../shared/SaveDialog';
import ListSaveDialog from './ListSaveDialog';
import { useSaveAction } from '../../hooks/useSaveAction';
import { useFoundRow } from '../../hooks/useFoundRow';
import { useGrowingList } from '../../hooks/useGrowingList';
import { plural, saveCalls, type RecordFormat } from '../../lib/saveData';
import { callApp, callKind, isMissed, NEWEST_FIRST, sortCalls, sortedBy, type CallColumn, type CallSort } from '../../lib/calls';
import { thatMatch } from '../../lib/chatDates';
import { added, callWords, matches } from '../../lib/search';
import Highlight from '../shared/Highlight';

interface Call {
  call_id: number;
  address: string;
  contact_name: string;
  date: string;
  duration: number;
  direction: 'incoming' | 'outgoing' | 'unknown';
  status: 'answered' | 'missed' | 'unknown';
  app: string;
}

const COLUMNS: [CallColumn, string][] = [['who', 'Who'], ['when', 'When'], ['long', 'How long'], ['call', 'Call'], ['app', 'App']];

interface Props {
  udid: string;
  /** What the top search box holds; the list shows only calls that match. */
  query: string;
  /** The call a search found, as a timeline id ("call:12"): marked and scrolled to. */
  selectId?: string;
}

function formatDuration(seconds: number): string {
  if (seconds === 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0 || parts.length === 0) parts.push(`${s % 1 === 0 ? s : s.toFixed(1)}s`);
  return parts.join(' ');
}

export default function CallExplorer({ udid, query, selectId }: Props) {
  const [calls, setCalls] = useState<Call[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const { busy, run } = useSaveAction('calls');
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  // The column clicked; null until one is
  const [sort, setSort] = useState<CallSort | null>(null);
  const order = sort ?? NEWEST_FIRST;

  useEffect(() => {
    loadCalls();
  }, [udid]);

  async function loadCalls() {
    setLoading(true);
    setError(null);
    setEmptyReason(null);
    setIncomplete(null);
    try {
      const res = await window.openextract.call('list_calls', { udid, limit: 999999 });
      if (!res.success) {
        setCalls([]);
        setTotal(0);
        setError(res.error || 'Failed to load calls');
      } else if (res.data) {
        setCalls(res.data.calls || []);
        setTotal(res.data.total ?? res.data.calls?.length ?? 0);
        setEmptyReason(res.data.empty_reason ?? null);
        setIncomplete(res.data.incomplete ?? null);
        // An unencrypted backup without call history also carries an error;
        // it gets the encryption hint below instead.
        if (res.data.error && res.data.empty_reason !== 'requires_encryption') {
          setError(res.data.error);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  // Save saves the calls the screen shows (SaveButtons), of the dates picked in its window (`ids`)
  function handleSave(format: RecordFormat, ids?: string[]) {
    setChoosing(false);
    run(() => saveCalls(udid, format, ids));
  }

  const filtered = useMemo(
    () => calls.filter(c => `call:${c.call_id}` === selectId || matches(
      query, c.contact_name, c.address, c.app, added(callWords(c.direction, c.status)),
    )),
    [calls, query, selectId],
  );
  const sorted = useMemo(() => sortCalls(filtered, order), [filtered, order]);
  // Calls are drawn a part at a time as you scroll: with thousands on the page, each letter typed in the
  // search box stopped the window for half a second or more. The call a search found is drawn however far down
  // it is, in that search and in the whole list; any other search starts from the top.
  const [openedWith] = useState(query);
  const atLeast = query === openedWith || !query ? sorted.findIndex(c => `call:${c.call_id}` === selectId) + 1 : 0;
  const { shown, more, scrollRef, sentinelRef } = useGrowingList(sorted.length, `${query}\n${order.by}${order.down}`, { step: 600, atLeast });
  const foundRow = useFoundRow(query);
  const narrowed = !!query && filtered.length < total;

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Calls"
        count={total > 0 ? (query ? `${filtered.length.toLocaleString()} of ${plural(total, 'call')}` : plural(total, 'call')) : undefined}
        actions={<SaveButtons onSave={() => setChoosing(true)} opening={!query} what={plural(filtered.length, 'call')} busy={busy} disabled={filtered.length === 0} />}
      />
      <SomeUnreadable words={incomplete} area="calls" />
      {/* There's nothing to press in its rows, so Tab stops at the whole of it, for Page Down and End, as in the Timeline */}
      <div ref={scrollRef} tabIndex={0} role="region" aria-label={order.by === 'when' && order.down ? 'Calls, newest first' : 'Calls'} className="flex-1 overflow-y-auto focus-visible:-outline-offset-2">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-base border-b border-rule">
            <tr>
              {COLUMNS.map(([by, label]) => {
                const Arrow = order.down ? ChevronDown : ChevronUp;
                return (
                  <th key={by} aria-sort={order.by !== by ? undefined : order.down ? 'descending' : 'ascending'} className="p-0 font-medium text-text-secondary text-xs">
                    <button
                      onClick={() => setSort(sortedBy(by, order))}
                      className={`w-full text-left py-2.5 ${by === 'who' ? 'px-6' : 'px-4'} font-medium hover:text-text-primary focus-visible:-outline-offset-2`}
                    >
                      {/* The arrow takes no room, so no column moves when it comes */}
                      <span className="relative whitespace-nowrap">
                        {label}
                        {sort?.by === by && <Arrow size={14} aria-hidden="true" className="absolute left-full top-0 ml-0.5" />}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, shown).map(c => (
              <CallRow key={c.call_id} call={c} query={query} foundRow={`call:${c.call_id}` === selectId ? foundRow : undefined} />
            ))}
          </tbody>
        </table>
        {/* Not for a screen reader: nothing is loading, more calls come as you scroll */}
        {more && <div ref={sentinelRef} className="py-6 text-center text-sm text-text-tertiary" aria-hidden="true">Loading more…</div>}
        {loading && (
          <div className="flex justify-center py-12 text-accent">
            <OrganicLoader size={72} />
          </div>
        )}
        {!loading && filtered.length === 0 && (
          calls.length > 0 ? (
            <EmptyState icon={CallIcon} title={`No calls match "${query}"`} detail="Try part of a name or a phone number." />
          ) : error ? (
            <EmptyState
              icon={CallIcon}
              title="Couldn't read the call history"
              detail={<>{error}<div><ReportProblemButton error={error} area="calls" className="mt-2" /></div></>}
            />
          ) : emptyReason === 'requires_encryption' ? (
            <EmptyState
              icon={LockIcon}
              title="Call history needs an encrypted backup"
              detail={<>Apple leaves call history out of unencrypted backups. Make a new backup with
                encryption on: choose "Encrypt backup" when backing up in OpenExtract, or turn on
                "Encrypt local backup" in Finder or iTunes.</>}
            />
          ) : (
            <EmptyState icon={CallIcon} title="No calls in this backup" />
          )
        )}
      </div>
      {choosing && (
        <ListSaveDialog
          title={narrowed ? `Save calls ${thatMatch(query)}` : 'Save calls'}
          noun="call"
          rows={filtered.map(c => ({ id: String(c.call_id), date: c.date }))}
          whole={!narrowed}
          onSave={handleSave}
          onCancel={() => setChoosing(false)}
        />
      )}
    </div>
  );
}

/** One call. Drawn again only when something in it changes: as the list grows, only the new ones are. */
const CallRow = memo(function CallRow({ call: c, query, foundRow }: {
  call: Call;
  query: string;
  /** For the call a search found: marked, and brought into view. */
  foundRow?: (row: HTMLElement | null) => void;
}) {
  const kind = isMissed(c)
    ? { Icon: PhoneMissed, color: 'text-apple-error' }
    : c.direction === 'incoming'
      ? { Icon: PhoneIncoming, color: 'text-text-secondary' }
      : c.direction === 'outgoing'
        ? { Icon: PhoneOutgoing, color: 'text-text-secondary' }
        : { Icon: CallIcon, color: 'text-text-tertiary' };
  return (
    <tr
      ref={foundRow}
      aria-current={foundRow ? 'true' : undefined}
      className={`border-b border-rule ${foundRow ? 'bg-accent-wash' : 'hover:bg-surface'}`}
    >
      <td className="px-6 py-3">
        <div className="font-medium text-text-primary"><Highlight text={displayName(c.contact_name, c.address)} query={query} /></div>
        {c.address && displayName(c.contact_name, c.address) !== formatPhone(c.address) && (
          <div className="text-xs text-text-tertiary">{formatPhone(c.address)}</div>
        )}
      </td>
      <td className="px-4 py-3 text-text-secondary">{formatDateTime(c.date)}</td>
      <td className="px-4 py-3 text-text-secondary tabular-nums">{formatDuration(c.duration)}</td>
      <td className="px-4 py-3">
        <span className={`inline-flex items-center gap-2 font-medium ${kind.color}`}>
          <kind.Icon size={18} />
          {callKind(c)}
        </span>
      </td>
      <td className="px-4 py-3 text-text-secondary">{callApp(c)}</td>
    </tr>
  );
});
