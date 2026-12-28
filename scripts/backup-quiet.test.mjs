// Back up my iPhone when a backup goes quiet while copying (src/components/backup/BackupFlow.tsx):
// it sat at the same number of GB for 20 minutes with nothing to explain it (OE-386). The engine
// only sends progress when something arrives, so the screen has to notice by its own clock.
// The rule itself is tested in backup-progress.test.mjs.
// Run with: node --test scripts/backup-quiet.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { find, hooksRuntime, textOf } from './test-helpers/hooks-runtime.mjs';
import { loadTs } from './test-helpers/load-ts.mjs';

const MIN = 60_000;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** The screen with a backup under way, on a clock the test moves. */
async function backingUp(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_700_000_000_000 });
  const calls = [];
  let notify, finish;
  const had = globalThis.window;
  globalThis.window = {
    openextract: {
      platform: 'darwin',
      onNotification: (fn) => { notify = fn; return () => { notify = null; }; },
      addSession: () => {},
    },
  };
  t.after(() => { globalThis.window = had; });

  const { R, mount } = hooksRuntime();
  const nothing = () => null;
  const phone = { udid: 'U1', name: 'iPhone', ios_version: '17.6.1', trusted: true, answering: true, encrypts_backups: false };
  const iphones = { devices: [phone], error: null, looked: true, needsHelp: false, search: () => {}, untrusted: null, pairState: null };
  const cards = { DEVICE_SERVICE_PREFIX: 'DEVICE_SERVICE_REQUIRED: ', DeviceServiceCard: nothing, PasswordCard: nothing, PhoneCard: nothing, PlaceCard: nothing, StartBar: () => null };
  const BackupFlow = loadTs('src/components/backup/BackupFlow.tsx', {
    stubs: {
      react: R,
      '../../hooks/useIphones': { useIphones: () => iphones },
      '../../hooks/useNicknames': { useNicknames: () => () => undefined },
      '../../lib/ipc': {
        backupPlace: async () => ({ folder: '/backups', freeBytes: 500e9 }),
        syncedFolder: async () => null,
        saveFolder: async () => null,
        sidecarCall: (method) => { calls.push(method); return new Promise((resolve) => { finish = resolve; }); },
      },
      './BackupStory': { default: nothing, __esModule: true },
      './SetupCards': cards,
      '../shared/Feedback': { ReportProblemButton: nothing },
    },
  }).default;

  const render = mount(BackupFlow, { onBack: () => {} });
  const screen = () => { render(); render(); return render(); }; // state set by an effect shows on the next one
  screen();
  await settle();
  find(screen(), (el) => el.type === cards.StartBar).props.onStart();
  await settle();
  screen();
  return {
    calls,
    progress: (params) => { notify({ method: 'backup.progress', params: { files_done: 0, files_total: 0, ...params } }); screen(); },
    wait: (ms) => { t.mock.timers.tick(ms); screen(); },
    line: () => { const el = find(screen(), (e) => e.props?.['data-backup-quiet'] !== undefined); return el ? renderToStaticMarkup(el).replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'") : null; },
    text: () => textOf(screen()),
    finish: async (result) => { finish(result); await settle(); screen(); },
  };
}

const COPYING = { phase: 'backing_up', percent: 50, bytes_done: 10.88e9 };

test('after 5 minutes with nothing new it says how long, and what to check', async (t) => {
  const s = await backingUp(t);
  s.progress(COPYING);
  s.wait(5 * MIN - 5000);
  assert.equal(s.line(), null);
  s.wait(5000);
  assert.match(s.line(), /^Nothing new has arrived from your iPhone for 5 minutes\./);
  assert.match(s.line(), /on, unlocked and still plugged in/);
  assert.match(s.line(), /Unplugging it ends this try/);
  s.wait(15 * MIN);
  assert.match(s.line(), /for 20 minutes\./, 'the time keeps up');
});

test("it doesn't claim the backup failed, and stops nothing", async (t) => {
  const s = await backingUp(t);
  s.progress(COPYING);
  s.wait(90 * MIN);
  assert.match(s.line(), /for 1 hour 30 minutes\. The backup may still carry on by itself\./);
  assert.doesNotMatch(s.line(), /fail|stopped|stuck|error|wrong/i);
  assert.match(s.text(), /Backing up files\.\.\./);
  assert.deepEqual(s.calls, ['backup.start']);
});

test('it takes the place of the usual hint, and goes as soon as bytes arrive', async (t) => {
  const s = await backingUp(t);
  s.progress(COPYING);
  assert.match(s.text(), /Keep your device connected and unlocked/);
  s.wait(6 * MIN);
  assert.doesNotMatch(s.text(), /Keep your device connected and unlocked/);
  s.progress({ ...COPYING, bytes_done: 10.89e9 });
  assert.equal(s.line(), null);
  assert.match(s.text(), /Keep your device connected and unlocked/);
  s.wait(4 * MIN);
  assert.equal(s.line(), null, 'the wait starts over');
  s.wait(1 * MIN);
  assert.match(s.line(), /for 5 minutes\./);
});

test('files being moved into place send no new bytes, but the iPhone is still at work', async (t) => {
  const s = await backingUp(t);
  for (let i = 0; i < 10; i++) {
    s.progress({ ...COPYING, percent: 90 });
    s.wait(2 * MIN);
    assert.equal(s.line(), null);
  }
});

test('nothing before copying, while finishing, or once it is done', async (t) => {
  const s = await backingUp(t);
  for (const p of [{ phase: 'waiting', percent: 0 }, { phase: 'passcode', percent: 0 }, { phase: 'finalizing', percent: 99, bytes_done: 64e9 }]) {
    s.progress(p);
    s.wait(10 * MIN);
    assert.equal(s.line(), null, p.phase);
  }
  s.progress(COPYING);
  s.wait(10 * MIN);
  assert.ok(s.line());
  await s.finish({ success: true, backup_path: '/backups/U1' });
  assert.equal(s.line(), null);
});
