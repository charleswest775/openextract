import { useState, useEffect, useRef, Component } from 'react';
import type { ReactNode } from 'react';
import { sidecarCall } from '../../lib/ipc';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import SomeUnreadable from '../shared/SomeUnreadable';
import { ReportProblemButton } from '../shared/Feedback';
import { GlobeIcon } from '../shared/Icons';
import { SaveButtons } from '../shared/SaveDialog';
import ListSaveDialog from './ListSaveDialog';
import { useSaveAction } from '../../hooks/useSaveAction';
import { useScreenHeading } from '../../hooks/useScreenHeading';
import { plural, saveBrowserHistory, type RecordFormat } from '../../lib/saveData';
import { thatMatch } from '../../lib/chatDates';
import OrganicLoader from '../shared/OrganicLoader';
import type { HistoryVisit } from '../../lib/browserHistoryStats';
import BrowserHistoryOverview from './BrowserHistoryOverview';
import BrowserHistoryTable from './BrowserHistoryTable';

class BrowserHistoryErrorBoundary extends Component<
  { children: ReactNode },
  { crashed: boolean }
> {
  state = { crashed: false };
  static getDerivedStateFromError() { return { crashed: true }; }
  reset = () => this.setState({ crashed: false });
  render() {
    if (this.state.crashed) {
      return (
        <div className="h-full flex items-center justify-center text-sm text-text-secondary">
          Couldn't show the web history overview.{' '}
          <button onClick={this.reset} className="text-accent underline ml-1">Retry</button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface Props {
  udid: string;
  /** What the top search box holds; searching shows the list of visits that match. */
  query: string;
  /** The visit a search found, as a timeline id ("browser:…"): marked and scrolled to. */
  selectId?: string;
}

export default function BrowserHistoryExplorer({ udid, query, selectId }: Props) {
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const [view, setView] = useState<'overview' | 'history'>('overview');
  const page = useRef<HTMLDivElement>(null);
  useScreenHeading(page, [view]);
  const [drillDomain, setDrillDomain] = useState<string | null>(null);
  const [drillDate, setDrillDate] = useState<string | null>(null);
  const { busy: exporting, run } = useSaveAction('browser_history');
  // What the open Save dialog is for: the visits the screen shows
  const [choosing, setChoosing] = useState<HistoryVisit[] | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    sidecarCall<{ visits?: HistoryVisit[]; error?: string; incomplete?: string }>('list_browser_history', { udid })
      .then(result => {
        if (!live) return;
        setVisits(result.visits ?? []);
        setError(result.error ?? null);
        setIncomplete(result.incomplete ?? null);
      })
      .catch(err => { if (live) setError(err?.message || String(err)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [udid]);

  // Save saves the visits the list shows (a browser, a day, a site, a search), and over the
  // charts, which show everything, every visit (SaveButtons). Of the dates picked in its window (`ids`)
  const narrowed = !!choosing && choosing.length < visits.length;
  function handleExport(format: RecordFormat, ids?: string[]) {
    setChoosing(null);
    run(() => saveBrowserHistory(udid, format, ids));
  }

  // Both views open the same dialog
  const saveDialog = choosing && (
    <ListSaveDialog
      title={narrowed && query ? `Save page visits ${thatMatch(query)}` : 'Save web history'}
      noun="page visit"
      rows={choosing.map(v => ({ id: v.visit_id, date: v.visit_date }))}
      whole={!narrowed}
      onSave={handleExport}
      onCancel={() => setChoosing(null)}
    />
  );

  function handleDrillDomain(domain: string) {
    setDrillDomain(domain);
    setDrillDate(null);
    setView('history');
  }

  function handleDrillDate(date: string) {
    setDrillDate(date);
    setDrillDomain(null);
    setView('history');
  }

  function handleViewAll() {
    setDrillDomain(null);
    setDrillDate(null);
    setView('history');
  }

  function handleBackToOverview() {
    setDrillDomain(null);
    setDrillDate(null);
    setView('overview');
  }

  // In history view, BrowserHistoryTable renders its own header. A search always lists the visits.
  if (!loading && !error && (view === 'history' || query || selectId)) {
    return (
      <div ref={page} className="h-full flex flex-col">
        <SomeUnreadable words={incomplete} area="browser_history" />
        <BrowserHistoryTable
          visits={visits}
          udid={udid}
          query={query}
          selectId={selectId}
          initialDomainFilter={drillDomain}
          initialDateFilter={drillDate}
          onBack={query || selectId ? undefined : handleBackToOverview}
          onSave={setChoosing}
          saving={exporting}
        />
        {saveDialog}
      </div>
    );
  }

  // Overview
  return (
    <div ref={page} className="h-full flex flex-col">
      <PageHeader
        title="Web history"
        count={visits.length > 0 ? plural(visits.length, 'page visit') : undefined}
        actions={<SaveButtons onSave={() => setChoosing(visits)} busy={exporting} disabled={visits.length === 0} />}
      />

      <SomeUnreadable words={incomplete} area="browser_history" />

      {/* Body */}
      <div className="flex-1 overflow-hidden">
        {loading ? (
          <div className="h-full flex items-center justify-center text-accent">
            <OrganicLoader size={96} />
          </div>
        ) : error ? (
          <EmptyState
            icon={GlobeIcon}
            title="Couldn't read the web history"
            detail={<>{error}<div><ReportProblemButton error={error} area="browser_history" className="mt-2" /></div></>}
          />
        ) : (
          <BrowserHistoryErrorBoundary>
            <BrowserHistoryOverview
              visits={visits}
              onSelectDomain={handleDrillDomain}
              onSelectDate={handleDrillDate}
              onViewAll={handleViewAll}
            />
          </BrowserHistoryErrorBoundary>
        )}
      </div>
      {saveDialog}
    </div>
  );
}
