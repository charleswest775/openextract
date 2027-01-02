// The first screen (src/components/HomeScreen.tsx) while OpenExtract looks for backups on this computer, which
// takes as long as the engine does to start: the welcome page waits for the answer, so it never looks as if
// there were no backup, and nothing in it moves when there is one. Data is fictional.
// Run with: node --test scripts/first-look.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';

const BACKUP = {
  udid: '00008140-71766CB0FCFEEA02', device_name: "Maren's iPhone", product_type: 'iPhone17,1', product_version: '26.5',
  last_backup: '2026-06-28T12:00:00+00:00', encrypted: true, backup_dir: '/Users/maren/MobileSync/Backup/00008140-71766CB0FCFEEA02',
};
const PAGE = /Back up my iPhone[\s\S]*Open a backup folder/;

/** The first screen with `state` remembered, and the engine's answer to the search still to come. */
async function firstScreen(t, state = 'first_visit', sessions = []) {
  let answer;
  const bridge = fakeBridge({
    getAppState: async () => ({ state, sessions, totalDevices: 0, totalSizeGB: 0, totalMessages: 0, totalExports: 0, stats: { totalExports: 0 } }),
    call: () => new Promise(done => { answer = done; }),
  });
  window.openextract.platform = 'darwin';
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const HomeScreen = loadTs('src/components/HomeScreen.tsx', { stubs: { react: R } }).default;
  const render = mount(HomeScreen, { onOpenBackup() {}, onOpenFoundBackup() {}, onCreateBackup() {}, onBrowseForBackup() {} });
  const words = () => renderToStaticMarkup(render()).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&#x27;/g, "'");
  words();
  await settle();
  return { words, answer: async result => { answer(result); await settle(); return words(); } };
}

for (const state of ['first_visit', 'returned_no_data']) {
  test(`${state}: the page waits for the search, then has the backup in it from the start`, async t => {
    const { words, answer } = await firstScreen(t, state);
    assert.doesNotMatch(words(), PAGE);
    const page = await answer({ success: true, data: { backups: [BACKUP] } });
    assert.match(page, PAGE);
    assert.match(page, /Found on this computer[\s\S]*Maren's iPhone/);
  });
}

test('with no backup on this computer the page comes as it is, without a list', async t => {
  const { answer } = await firstScreen(t);
  const page = await answer({ success: true, data: { backups: [] } });
  assert.match(page, PAGE);
  assert.doesNotMatch(page, /Found on this computer/);
});

test("a search that fails doesn't keep the page away: it says so, with Look again", async t => {
  const { answer } = await firstScreen(t);
  const page = await answer({ success: false, error: 'Sidecar exited with code 1' });
  assert.match(page, PAGE);
  assert.match(page, /couldn't look for other backups[\s\S]*Look again/);
});

test('someone who has opened a backup gets their list at once', async t => {
  const session = { id: BACKUP.udid, backupDir: BACKUP.backup_dir, type: 'device', name: "Maren's iPhone", subtitle: '', exportCount: 0, lastOpened: '2026-12-30T10:00:00Z' };
  const { words } = await firstScreen(t, 'has_data', [session]);
  assert.match(words(), /Your backups[\s\S]*Maren's iPhone/);
});
