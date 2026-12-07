import { useState, useEffect, Component } from 'react';
import type { ReactNode } from 'react';
import PageHeader from '../shared/PageHeader';
import SaveDialog, { RECORD_FORMATS, SaveButtons, type SaveScope } from '../shared/SaveDialog';
import { useSaveAction } from '../../hooks/useSaveAction';
import { plural, saveBrowserHistory, type RecordFormat } from '../../lib/saveData';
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
  preloadedVisits?: HistoryVisit[] | null;
  preloadedLoading?: boolean;
}

export default function BrowserHistoryExplorer({ udid, query, selectId, preloadedVisits, preloadedLoading }: Props) {
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<'overview' | 'history'>('overview');
  const [drillDomain, setDrillDomain] = useState<string | null>(null);
  const [drillDate, setDrillDate] = useState<string | null>(null);
  const { busy: exporting, run } = useSaveAction('browser_history');
  // The open Save dialog: the visits the list shows (by id), or every visit (no ids)
  const [choosing, setChoosing] = useState<{ scope: SaveScope; ids?: string[] } | null>(null);
  const [savingScope, setSavingScope] = useState<SaveScope>('shown');

  useEffect(() => {
    if (preloadedVisits !== undefined) {
      // preloadedVisits=null means still loading; non-null array means ready
      if (preloadedVisits !== null) {
        setVisits(preloadedVisits);
      }
    } else {
      // No preload provided — fetch ourselves
      loadHistory();
    }
  }, [preloadedVisits, udid]);

  async function loadHistory() {
    setLoading(true);
    try {
      const res = await window.openextract.call('list_browser_history', { udid });
      if (res.success && res.data) {
        setVisits(res.data.visits || []);
      }
    } finally {
      setLoading(false);
    }
  }

  // Save saves the visits the list shows (a browser, a day, a site, a search); Save all every
  // visit from every browser (SaveButtons). The charts show everything, so there it's one Save.
  function handleExport(format: RecordFormat) {
    const asked = choosing;
    setChoosing(null);
    setSavingScope(asked?.scope ?? 'shown');
    run(() => saveBrowserHistory(udid, format, asked?.ids));
  }

  function chooseFromList(scope: SaveScope, shown: HistoryVisit[]) {
    setChoosing(scope === 'shown' && shown.length < visits.length ? { scope, ids: shown.map(v => v.visit_id) } : { scope: 'all' });
  }

  // Both views open the same dialog
  const saveDialog = choosing && (
    <SaveDialog
      title={choosing.ids ? `Save ${plural(choosing.ids.length, 'page visit')}`
        : visits.length > 0 ? `Save all ${plural(visits.length, 'page visit')}` : 'Save web history'}
      formats={RECORD_FORMATS}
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

  const isLoading = loading || (preloadedVisits === null && (preloadedLoading ?? false));

  // In history view, BrowserHistoryTable renders its own header. A search always lists the visits.
  if (view === 'history' || query || selectId) {
    return (
      <div className="h-full flex flex-col">
        <BrowserHistoryTable
          visits={visits}
          udid={udid}
          query={query}
          selectId={selectId}
          initialDomainFilter={drillDomain}
          initialDateFilter={drillDate}
          onBack={query || selectId ? undefined : handleBackToOverview}
          onSave={chooseFromList}
          saving={exporting}
          savingScope={savingScope}
        />
        {saveDialog}
      </div>
    );
  }

  // Overview
  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Web history"
        count={visits.length > 0 ? plural(visits.length, 'page visit') : undefined}
        actions={<SaveButtons onSave={() => setChoosing({ scope: 'all' })} narrowed={false} busy={exporting} disabled={visits.length === 0} />}
      />

      {/* Body */}
      <div className="flex-1 overflow-hidden">
        {isLoading ? (
          <div className="h-full flex items-center justify-center text-accent">
            <OrganicLoader size={96} />
          </div>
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
