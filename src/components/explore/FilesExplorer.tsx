import { useEffect, useMemo, useRef, useState } from 'react';
import { FileIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import { ReportProblemButton } from '../shared/Feedback';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import { SaveButtons, SaveProgress, type SaveScope } from '../shared/SaveDialog';
import Highlight from '../shared/Highlight';
import { useSaveAction } from '../../hooks/useSaveAction';
import { useExportProgress } from '../../hooks/useExportProgress';
import { percentDone } from '../../lib/exportProgress';
import { plural, saveFiles } from '../../lib/saveData';
import { matches } from '../../lib/search';
import { handOver, type CopiedFile } from '../../lib/openFile';
import {
  ALL_FILES, DELETED_NOTE, NOT_HERE_NOTE, RECENTLY_DELETED, fileLine, fileLists, filesSaveProgress, totalSize,
  type FileList, type FileListId,
} from '../../lib/files';
import type { FilesResult, PhoneFile } from '../../types/files';

interface Props {
  udid: string;
  /** What the top search box holds; the list shows only files whose name or folder matches. */
  query: string;
}

// A long list is shown a page at a time
const PAGE = 200;

/**
 * What's kept in the iPhone's Files app under On My iPhone: every file, the
 * folders on the iPhone, and Recently Deleted. The list comes from the backup's
 * own index, so nothing is read or decrypted until a file is opened or saved.
 */
export default function FilesExplorer({ udid, query }: Props) {
  const [files, setFiles] = useState<PhoneFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [listId, setListId] = useState<FileListId>(ALL_FILES);
  const [limit, setLimit] = useState(PAGE);
  // "Opening…", or what happened when a file was handed to another app, by file
  const [opening, setOpening] = useState<Record<string, string | null>>({});
  const [savingScope, setSavingScope] = useState<SaveScope>('shown');
  const { busy, run } = useSaveAction('files');
  const progress = useExportProgress('files', !!busy);
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [udid]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await window.openextract.call('list_files', { udid });
      if (!alive.current) return;
      const data = res.data as FilesResult | undefined;
      const list = res.success && Array.isArray(data?.files) ? data.files : [];
      setFiles(list);
      if (!res.success || data?.error) setError(res.error || data?.error || "The files couldn't be read.");
      setListId(list.length > 0 && list.every(f => f.is_deleted) ? RECENTLY_DELETED : ALL_FILES);
    } catch (err: any) {
      if (alive.current) setError(err?.message || String(err));
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  const lists = useMemo(() => fileLists(files), [files]);
  const current: FileList = [lists.all, ...lists.folders, ...(lists.deleted ? [lists.deleted] : [])]
    .find(l => l.id === listId) ?? lists.all;
  const keep = (f: PhoneFile) => matches(query, f.name, f.folder);
  const shown = useMemo(() => current.files.filter(keep), [current, query]);
  const countOf = (l: FileList) => (query ? l.files.filter(keep).length : l.files.length);

  useEffect(() => { setLimit(PAGE); }, [listId, query]);

  // Save saves what the screen shows (the list open, the search); Save all every file, Recently Deleted too
  const narrowed = shown.length < files.length;

  function save(scope: SaveScope) {
    setSavingScope(scope);
    run(() => saveFiles(udid, scope === 'shown' && narrowed ? { fileIds: shown.map(f => f.id), inFolder: true } : {}));
  }

  function saveOne(file: PhoneFile) {
    setSavingScope('shown');
    run(() => saveFiles(udid, { fileIds: [file.id], name: file.name }));
  }

  /** Copy the file out under its own name and open it, or show it in its folder when it's a kind that could run. */
  async function open(file: PhoneFile) {
    setOpening(prev => ({ ...prev, [file.id]: 'Opening…' }));
    let said: string | null;
    try {
      const res = await window.openextract.call('get_file', { udid, file_id: file.id });
      said = await handOver(res.success ? (res.data as CopiedFile) : { error: res.error || "The file couldn't be copied." }, window.openextract);
    } catch (err: any) {
      said = err?.message || String(err);
    }
    if (alive.current) setOpening(prev => ({ ...prev, [file.id]: said }));
  }

  const button = (l: FileList) => (
    <button
      key={l.id}
      type="button"
      onClick={() => setListId(l.id)}
      aria-current={l.id === current.id ? 'true' : undefined}
      title={l.label}
      style={{ paddingLeft: 12 + Math.min(l.depth, 6) * 14 }}
      className={`w-full py-2 pr-3 rounded-lg text-left text-sm flex justify-between ${
        l.id === current.id ? 'bg-accent-wash font-medium' : 'hover:bg-surface'
      } ${l.id === RECENTLY_DELETED ? 'text-text-secondary' : 'text-text-primary'}`}
    >
      <span className="truncate">{l.label}</span>
      {countOf(l) > 0 && <span className="text-xs text-text-tertiary flex-shrink-0 ml-1 tabular-nums">{countOf(l).toLocaleString()}</span>}
    </button>
  );

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Files"
        count={files.length > 0
          ? (query ? `${shown.length} of ${plural(current.files.length, 'file')}` : plural(current.files.length, 'file'))
          : undefined}
        actions={<SaveButtons onSave={save} narrowed={narrowed} busy={busy} busyScope={savingScope} disabled={shown.length === 0} />}
      />
      {progress && (
        <SaveProgress
          className="px-6 py-3 border-b border-rule"
          text={filesSaveProgress(progress.done, progress.total)}
          failures={progress.failed > 0 ? `${progress.failed.toLocaleString()} couldn't be saved` : ''}
          percent={percentDone(progress)}
        />
      )}
      {loading && (
        <div className="flex justify-center py-12 text-accent">
          <OrganicLoader size={72} />
        </div>
      )}
      {!loading && files.length === 0 && (
        <div className="flex-1 overflow-y-auto">
          <EmptyState
            icon={FileIcon}
            title={error ? "The files couldn't be read" : 'No files in this backup'}
            detail={error
              ? <>{error}<div><ReportProblemButton error={error} area="files" className="mt-2" /></div></>
              : `Nothing was kept in the Files app under On My iPhone. ${NOT_HERE_NOTE}`}
          />
        </div>
      )}
      {!loading && files.length > 0 && (
        <div className="flex-1 flex min-h-0">
          <nav aria-label="Folders" className="w-[240px] flex-shrink-0 border-r border-rule overflow-y-auto py-2 px-2">
            {button(lists.all)}
            {lists.folders.length > 0 && <h3 className="hearth-eyebrow px-3 pt-4 pb-1">Folders</h3>}
            {lists.folders.map(button)}
            {lists.deleted && <div className="mt-3 pt-2 border-t border-rule">{button(lists.deleted)}</div>}
          </nav>
          <section aria-label={current.label} className="flex-1 min-w-0 overflow-y-auto">
            <div className="px-6 pt-5 pb-3 border-b border-rule">
              <h2 className="text-2xl text-text-primary">{current.label}</h2>
              <div className="text-sm text-text-secondary mt-0.5">
                {[plural(current.files.length, 'file'), totalSize(current.files)].filter(Boolean).join(' · ')}
              </div>
            </div>
            <p className="px-6 py-3 text-xs text-text-tertiary border-b border-rule">
              {current.id === RECENTLY_DELETED ? DELETED_NOTE : NOT_HERE_NOTE}
            </p>
            {shown.length === 0 && (
              <div className="px-6 py-8 text-sm text-text-secondary">
                {query ? `No files here match “${query}”.` : 'Nothing here.'}
              </div>
            )}
            <ul>
              {shown.slice(0, limit).map(f => (
                <li key={f.id} className="border-b border-rule px-6 py-3.5 flex items-center gap-4">
                  <span className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${
                    f.is_deleted ? 'bg-sand text-text-secondary' : 'bg-accent-wash text-accent'
                  }`}>
                    <FileIcon size={20} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[16px] font-medium text-text-primary truncate" title={f.name}><Highlight text={f.name} query={query} /></div>
                    <div className="text-sm text-text-secondary truncate">{fileLine(f)}</div>
                    {opening[f.id] && <div role="status" className="text-sm text-text-secondary mt-1">{opening[f.id]}</div>}
                  </div>
                  <button type="button" className="hearth-ghost-btn !px-3 !py-1.5 flex-shrink-0" aria-label={`Open "${f.name}"`} onClick={() => open(f)}>
                    Open
                  </button>
                  <button type="button" className="hearth-ghost-btn !px-3 !py-1.5 flex-shrink-0" aria-label={`Save "${f.name}"`} disabled={!!busy} onClick={() => saveOne(f)}>
                    Save
                  </button>
                </li>
              ))}
            </ul>
            {shown.length > limit && (
              <div className="px-6 py-4">
                <button type="button" className="hearth-ghost-btn" onClick={() => setLimit(n => n + PAGE)}>
                  Show {Math.min(PAGE, shown.length - limit).toLocaleString()} more of {plural(shown.length, 'file')}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
