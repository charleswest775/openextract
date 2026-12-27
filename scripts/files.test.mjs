// Tests for the Files section: its lists and wording (src/lib/files.ts), its save
// (saveFiles), and the screen (src/components/explore/FilesExplorer.tsx) on a fake
// engine, rendered for real with react-dom/server. Data is fictional.
// Run with: node --test scripts/files.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const lib = loadTs('src/lib/files.ts');
const { DATA_SECTIONS, NEVER_MISSING, missingKinds } = loadTs('src/components/explore/sections.ts');

const file = (folder, name, over = {}) => ({
  id: `${folder}/${name}`, name, folder, extension: name.split('.')[1] ?? null, size: 2048,
  modified: '2025-06-20T16:45:00+00:00', created: null, is_deleted: false, ...over,
});
const LEASE = file('', 'Lease.pdf', { size: 5 * 1024 * 1024 });
const BUDGET = file('Trips', 'Budget.csv');
const DAY1 = file('Trips/Lisbon', 'Day 1.txt', { size: 0 });
const PLAN = file('Trips 2', 'Plan.txt', { size: null, modified: null });
const OLD = file('Old drafts', 'Draft.txt', { is_deleted: true });
const FILES = [LEASE, BUDGET, DAY1, PLAN, OLD];

test('the lists: every file, each folder with what is inside it, and Recently Deleted apart', () => {
  const l = lib.fileLists(FILES);
  assert.deepEqual(l.all.files, [LEASE, BUDGET, DAY1, PLAN]);
  assert.deepEqual(l.folders.map(f => [f.id, f.label, f.depth, f.files.length]), [
    ['folder:Trips', 'Trips', 0, 2], ['folder:Trips/Lisbon', 'Lisbon', 1, 1], ['folder:Trips 2', 'Trips 2', 0, 1],
  ], 'Lisbon stays under Trips, not after Trips 2');
  assert.deepEqual(l.deleted.files, [OLD]);
  assert.equal(lib.fileLists([LEASE]).deleted, null);
  assert.deepEqual(lib.fileLists([]).folders, []);
});

test("a file's line has only what the backup says", () => {
  assert.match(lib.fileLine(LEASE), /^5\.0 MB · Changed [^·]*2025$/);
  assert.match(lib.fileLine(DAY1), /^Empty · Changed .+ · Trips \/ Lisbon$/);
  assert.equal(lib.fileLine(PLAN), 'Trips 2');
  assert.equal(lib.totalSize([PLAN]), '');
  assert.equal(lib.totalSize(FILES), '5.0 MB');
});

test('what a save says', () => {
  assert.equal(lib.filesSaveDetail({ count: 3 }, false), 'In the same folders as on the iPhone');
  assert.equal(lib.filesSaveDetail({ count: 1 }, true), '');
  assert.equal(lib.filesSaveDetail({ count: 9, recently_deleted: 2, missing_from_folder: 1, unreadable: 2, failed: 1 }, false),
    "In the same folders as on the iPhone. 2 of them from Recently Deleted. 1 file was missing from the backup's folder. "
    + "2 files couldn't be read from the backup. 1 file couldn't be copied");
  assert.equal(lib.filesSaveDetail({ count: 2, recently_deleted: 2 }, true), '', 'not said when all of them are');
  assert.equal(lib.filesSaveProgress(0, 1), 'Saving 1 of 1 file…');
  assert.equal(lib.filesSaveProgress(1200, 1200), 'Saving 1,200 of 1,200 files…');
});

test('the section shows only when there are files, and is never listed as missing', () => {
  const section = DATA_SECTIONS.find(s => s.id === 'files');
  assert.equal(section.shown({}), false, 'an older engine sends no numbers');
  assert.equal(section.shown({ total_files: 0, total_deleted_files: 2 }), true);
  assert.equal(section.count({ total_files: 4, total_deleted_files: 1 }), 4);
  assert.ok(NEVER_MISSING.includes('files') && !missingKinds({}, true).includes('files'));
  assert.equal(lib.filesHomeLine({ total_files: 2, total_files_bytes: 3 * 1024 * 1024 }), '3.0 MB from On My iPhone');
  assert.equal(lib.filesHomeLine({ total_files: 1, total_files_bytes: 0 }), 'From On My iPhone');
  assert.equal(lib.filesHomeLine({ total_files: 0, total_deleted_files: 2 }), 'In Recently Deleted');
});

const RESULT = { status: 'success', count: 1, path: '/out/Files', files: ['/out/Files/a'], missing_from_folder: 0, unreadable: 0, failed: 0, recently_deleted: 0 };

test('saveFiles: everything, what the screen shows, and one file', async t => {
  const bridge = fakeBridge({ saveFolder: async () => '/out', call: async () => ({ success: true, data: RESULT }) });
  t.after(bridge.restore);
  const { saveFiles } = loadTs('src/lib/saveData.ts');
  const sent = () => bridge.calls.filter(c => c[0] === 'call').at(-1).slice(1, 3);
  assert.equal((await saveFiles('u1')).title, 'Saved 1 file');
  assert.deepEqual(sent(), ['export_files', { udid: 'u1', output_dir: '/out' }]);
  await saveFiles('u1', { fileIds: ['a'], inFolder: true });
  assert.deepEqual(sent()[1], { udid: 'u1', output_dir: '/out', file_ids: ['a'], in_folder: true });
  assert.equal((await saveFiles('u1', { fileIds: ['a'], name: 'Lease.pdf' })).title, 'Saved "Lease.pdf"');
  assert.deepEqual(sent()[1], { udid: 'u1', output_dir: '/out', file_ids: ['a'] });
});

// ── The screen ───────────────────────────────────────────────────────────────

/** Just enough of React's hooks: state kept between renders, effects run once per change of deps. */
function hooks() {
  const slots = [];
  let i = 0, queue = [];
  const R = {
    useState(init) {
      const k = i++;
      slots[k] ??= { value: typeof init === 'function' ? init() : init };
      return [slots[k].value, v => { slots[k].value = typeof v === 'function' ? v(slots[k].value) : v; }];
    },
    useRef(init) { const k = i++; return (slots[k] ??= { current: init }); },
    useEffect(fn, deps) {
      const k = i++;
      if (slots[k]?.deps.every((d, j) => Object.is(d, deps[j]))) return;
      slots[k] = { deps };
      queue.push(fn);
    },
    useMemo: fn => fn(),
    useCallback: fn => fn,
  };
  const render = (C, props) => {
    i = 0;
    const out = C(props);
    const run = queue; queue = [];
    run.forEach(fn => fn());
    return out;
  };
  return { R, render };
}

function findAll(tree, want, out = []) {
  if (Array.isArray(tree)) tree.forEach(x => findAll(x, want, out));
  else if (tree && typeof tree === 'object') {
    if (want(tree)) out.push(tree);
    findAll(tree.props?.children, want, out);
    findAll(tree.props?.actions, want, out);
  }
  return out;
}
const settle = async () => { for (let n = 0; n < 6; n++) await new Promise(r => setTimeout(r, 0)); };

async function screen(t, answers, query = '') {
  const bridge = fakeBridge({
    call: async (method, params) => answers(method, params),
    openPath: async () => '', showInFolder: async () => {}, saveFolder: async () => '/out',
  });
  t.after(bridge.restore);
  const { R, render } = hooks();
  const saves = [];
  const Files = loadTs('src/components/explore/FilesExplorer.tsx', { stubs: {
    react: R,
    '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run: fn => saves.push(fn) }) },
    '../../hooks/useExportProgress': { useExportProgress: () => null },
    '../shared/Feedback': { ReportProblemButton: ({ area }) => createElement('button', { 'data-report': area }) },
    '../shared/OrganicLoader': () => createElement('span'),
  } }).default;
  const props = { udid: 'u1', query };
  const s = { bridge, saves, tree: null, html: '' };
  s.draw = async next => {
    Object.assign(props, next);
    render(Files, props);
    await settle();
    s.tree = render(Files, props);
    s.html = renderToStaticMarkup(s.tree);
    return s.html;
  };
  s.press = async label => {
    const b = findAll(s.tree, e => e.type === 'button' && (e.props['aria-label'] === label || e.props.title === label))[0];
    assert.ok(b, `no button ${label}`);
    b.props.onClick();
    await settle();
    return s.draw();
  };
  s.save = async scope => {
    findAll(s.tree, e => typeof e.props?.onSave === 'function')[0].props.onSave(scope);
    await saves.pop()();
    return bridge.calls.filter(c => c[0] === 'call').at(-1)[2];
  };
  await s.draw();
  return s;
}
const engine = (method) => ({ success: true, data: method === 'list_files' ? { files: FILES }
  : method === 'get_file' ? { path: '/tmp/x/Lease.pdf', openable: true } : RESULT });

test('Save saves the list and search on screen; Save all saves every file', async t => {
  const s = await screen(t, engine);
  assert.match(s.html, /4 files/);
  assert.doesNotMatch(s.html, /Draft\.txt/, 'deleted files are apart');
  assert.deepEqual((await s.save('shown')).file_ids, [LEASE, BUDGET, DAY1, PLAN].map(f => f.id));
  assert.equal('file_ids' in await s.save('all'), false);
  await s.press('Trips');
  assert.match(s.html, /Budget\.csv/);
  assert.match(s.html, /Day 1\.txt/, 'with the folders inside it');
  assert.doesNotMatch(s.html, /Lease\.pdf/);
  await s.draw({ query: 'budget' });
  assert.deepEqual((await s.save('shown')).file_ids, [BUDGET.id]);
  await s.draw({ query: '' });
  await s.press('Recently Deleted');
  assert.match(s.html, /Draft\.txt/);
  assert.match(s.html, /Deleted in the Files app/);
  const deleted = await s.save('shown');
  assert.deepEqual([deleted.file_ids, deleted.in_folder], [[OLD.id], true]);
});

test("one file's Save and Open", async t => {
  let openable = true;
  const s = await screen(t, (m, p) => (m === 'get_file' ? { success: true, data: { path: '/tmp/x', openable } } : engine(m, p)));
  await s.press('Save "Lease.pdf"');
  await s.saves.pop()();
  assert.deepEqual(s.bridge.calls.filter(c => c[0] === 'call').at(-1)[2], { udid: 'u1', output_dir: '/out', file_ids: [LEASE.id] });
  await s.press('Open "Lease.pdf"');
  assert.equal(s.bridge.calls.filter(c => c[0] === 'openPath').length, 1);
  openable = false; // a program, say: shown in its folder, never opened
  await s.press('Open "Budget.csv"');
  assert.equal(s.bridge.calls.filter(c => c[0] === 'openPath').length, 1);
  assert.equal(s.bridge.calls.filter(c => c[0] === 'showInFolder').length, 1);
  assert.match(s.html, /shown in its folder/);
});

test('nothing there, unreadable, and only deleted files', async t => {
  const none = await screen(t, () => ({ success: true, data: { files: [], empty_reason: 'no_files' } }));
  assert.match(none.html, /No files in this backup/);
  assert.match(none.html, /iCloud Drive/);
  assert.doesNotMatch(none.html, /data-report/);
  const broken = await screen(t, () => ({ success: false, error: 'The drive went away.' }));
  assert.match(broken.html, /The drive went away\./);
  assert.match(broken.html, /data-report="files"/);
  const deleted = await screen(t, () => ({ success: true, data: { files: [OLD] } }));
  assert.match(deleted.html, /Draft\.txt/, 'opens on Recently Deleted');
});
