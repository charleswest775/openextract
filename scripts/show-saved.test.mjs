// "Show in folder" after a save (electron/showSaved.ts), and the folder under each backup in
// Your backups (OE-404). Run with: node --test scripts/show-saved.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const { showSaved } = loadTs('electron/showSaved.ts');

async function show(target, { runs = () => false, problem = '' } = {}) {
  const calls = [];
  await showSaved(target, {
    openPath: async p => { calls.push(['open', p]); return problem; },
    showItemInFolder: p => { calls.push(['pick out', p]); },
  }, runs);
  return calls;
}

test('a saved folder is opened, and a saved file is picked out in its folder', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-show-saved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Voicemails.html');
  fs.writeFileSync(file, '');
  assert.deepEqual(await show(dir), [['open', dir]]);
  assert.deepEqual(await show(file), [['pick out', file]]);
  // A folder that would run, or that the system won't open, is picked out instead
  assert.deepEqual(await show(dir, { runs: () => true }), [['pick out', dir]]);
  assert.deepEqual(await show(dir, { problem: 'no' }), [['open', dir], ['pick out', dir]]);
  // Gone since the save
  assert.deepEqual(await show(path.join(dir, 'gone')), [['pick out', path.join(dir, 'gone')]]);
  assert.deepEqual(await show(undefined), []);
});

test('each backup in Your backups says which folder it is in', t => {
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  const { default: Recent } = loadTs('src/components/home/RecentSessionList.tsx');
  const { default: Found } = loadTs('src/components/home/FoundBackupList.tsx');
  const recent = renderToStaticMarkup(createElement(Recent, {
    sessions: [{ id: 'a', type: 'device', name: 'iPhone', subtitle: '', exportCount: 0, lastOpened: '', backupDir: 'E:\\Backups\\iPhone' },
      { id: 'b', type: 'device', name: 'iPhone', subtitle: '', exportCount: 0, lastOpened: '' }],
    onOpenSession() {},
  }));
  assert.match(recent, />E:\\Backups\\iPhone</);
  assert.equal(recent.match(/break-words/g).length, 1); // one whose folder isn't known says nothing
  const one = dir => ({ udid: 'a', device_name: 'iPhone', product_version: '27.3', last_backup: '', backup_dir: dir });
  const found = renderToStaticMarkup(createElement(Found, {
    title: 'Found', backups: [one('/Volumes/One/a'), one('/Volumes/Two/a')], onOpen() {}, onAllowAccess() {}, onLookAgain() {},
  }));
  assert.match(found, />\/Volumes\/One\/a<.*>\/Volumes\/Two\/a</s);
});
