// The end of Back up my iPhone (src/components/backup/BackupFlow.tsx, src/App.tsx): a password typed for
// this backup isn't asked for again, and no window comes up over "Backup saved in iPhone Backups" before it's been read.
// Run with: node --test scripts/after-a-backup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';
import { loadTs } from './test-helpers/load-ts.mjs';

const nothing = () => null, page = (component, more) => ({ __esModule: true, default: component, ...more });
const PASSWORD = 'correct horse';
const REFUSED = 'Failed to decrypt backup: Failed to decrypt keys: incorrect passphrase?';

/**
 * The app on Back up my iPhone, with an iPhone that answers `made` when it's backed up. `opensWith` is the
 * password that opens the backup (null: it has none).
 */
async function app(t, { opensWith = null, made = {}, hasPassword = false, fails = 0 }) {
  const calls = [], logged = [];
  const had = globalThis.window;
  // addEventListener: App listens for the Ask AI button (src/lib/askAi.ts)
  globalThis.window = { addEventListener() {}, removeEventListener() {}, openextract: { platform: 'darwin', addSession: s => logged.push(s), onNotification: () => () => {}, activity: { screen() {} } } };
  t.after(() => { globalThis.window = had; });

  const phone = { udid: 'U1', name: 'iPhone', ios_version: '26.1', trusted: true, answering: true, encrypts_backups: hasPassword };
  const sidecarCall = async (method, params) => {
    calls.push([method, params]);
    if (method === 'backup.start') {
      if (fails-- > 0) { phone.encrypts_backups = true; throw new Error('The iPhone stopped'); }
      return { success: true, backup_path: '/backups/U1', existing_password: false, ...made };
    }
    if (opensWith && !params.password) return { status: 'password_required', info: {} };
    if (opensWith && params.password !== opensWith) throw new Error(REFUSED);
    return { status: 'open', info: { udid: 'U1', device_name: 'iPhone', product_version: '26.1', backup_dir: params.backup_dir } };
  };
  const ipc = { sidecarCall, backupPlace: async () => ({ folder: '/Users/jane/iPhone Backups', freeBytes: 500e9 }), syncedFolder: async () => null, saveFolder: async () => null };
  const cards = { DEVICE_SERVICE_PREFIX: 'DEVICE_SERVICE_REQUIRED: ', DeviceServiceCard: nothing, PasswordCard: () => null, PhoneCard: nothing, PlaceCard: nothing, StartBar: () => null };
  const Home = () => null, Explore = () => null, Dialog = () => null, screens = {};
  for (const name of ['shared/BackupChooserDialog', 'shared/UpdateNotice', 'shared/PayItForwardPrompt', 'shared/PriceStepHost', 'shared/BusinessUsePrompt', 'shared/ExportCheckPrompt', 'shared/FixedReportNotice']) screens[`./components/${name}`] = page(nothing);

  const { R, mount } = hooksRuntime();
  const App = loadTs('src/App.tsx', {
    stubs: {
      react: R, ...screens,
      './components/HomeScreen': page(Home),
      './components/explore/ExploreLayout': page(Explore),
      './components/shared/PasswordDialog': page(Dialog),
      './components/shared/FullDiskAccessDialog': page(nothing, { FULL_DISK_ACCESS_PREFIX: 'FULL_DISK_ACCESS: ' }),
      './components/shared/CrashNotice': page(nothing, { CrashCatcher: nothing }),
      './components/shared/Feedback': { FeedbackProvider: nothing, ReportProblemButton: nothing },
      './components/shared/Notices': { NoticeProvider: nothing },
      '../lib/ipc': ipc, '../../lib/ipc': ipc,
      '../../hooks/useIphones': { useIphones: () => ({ devices: [{ ...phone }], error: null, looked: true, needsHelp: false, search() {}, untrusted: null, pairState: null }) },
      './BackupStory': page(nothing), './GettingReady': page(nothing), './SetupCards': cards,
      '../shared/Feedback': { ReportProblemButton: nothing },
    },
  }).default;

  const draw = mount(App, {});
  const see = type => find(draw(), el => el.type === type);
  see(Home).props.onCreateBackup();
  const flow = find(draw(), el => el.props?.onBackupComplete), drawFlow = mount(flow.type, flow.props);
  const screen = () => { drawFlow(); drawFlow(); return drawFlow(); }; // state set by an effect shows on the next one
  const card = type => find(screen(), el => el.type === type).props;
  const button = label => find(screen(), el => el.type === 'button' && textOf(el) === label);
  screen(); await settle();
  return {
    encrypt: password => { card(cards.PasswordCard).onEncrypt(true); card(cards.PasswordCard).onPassword(password); },
    start: async () => { card(cards.StartBar).onStart(); await settle(); },
    press: async label => { button(label).props.onClick(); await settle(); },
    button, words: () => textOf(screen()),
    asks: () => see(Dialog)?.props ?? null,
    opened: () => !!see(Explore),
    openedWith: () => calls.filter(([m]) => m === 'open_backup').map(([, p]) => p.password),
    logged,
  };
}

test("a password typed for the backup opens it, and isn't asked for again", async t => {
  const a = await app(t, { opensWith: PASSWORD });
  a.encrypt(PASSWORD);
  await a.start();
  assert.equal(a.asks(), null);
  assert.ok(a.opened());
  assert.deepEqual(a.openedWith(), [PASSWORD]);
  assert.doesNotMatch(JSON.stringify(a.logged), /correct horse/, "the list of backups doesn't get it");
});

test('without a password the backup opens by itself, as before', async t => {
  const a = await app(t, {});
  await a.start();
  assert.ok(a.opened());
  assert.deepEqual(a.openedWith(), [undefined]);
});

test('a password the iPhone had already: first the news, then the question', async t => {
  const a = await app(t, { opensWith: PASSWORD, hasPassword: true, made: { existing_password: true } });
  await a.start();
  assert.equal(a.asks(), null, 'nothing comes up over the news');
  assert.match(a.words(), /Backup saved in ?iPhone Backups ?Open the new backup/, 'by the name of the folder it is in');
  assert.deepEqual(a.openedWith(), []);
  await a.press('Open the new backup');
  assert.match(a.asks().hint, /already had a backup password/);
  assert.match(a.words(), /Open the new backup/, 'still there after Cancel');
});

test('a second backup in the folder, with the password typed this time', async t => {
  const a = await app(t, { opensWith: PASSWORD, made: { earlier_backup: '/backups/U1-old' } });
  a.encrypt(PASSWORD);
  await a.start();
  assert.ok(!a.opened() && !a.asks());
  await a.press('Open the new backup');
  assert.equal(a.asks(), null);
  assert.ok(a.opened());
});

test('a try that failed after the iPhone took the password: the next one still knows it', async t => {
  const a = await app(t, { opensWith: PASSWORD, made: { existing_password: true }, fails: 1 });
  a.encrypt(PASSWORD);
  await a.start();
  assert.match(a.words(), /Backup failed/);
  await a.start();
  await a.press('Open the new backup');
  assert.equal(a.asks(), null);
  assert.ok(a.opened());
});

test("a typed password that isn't the iPhone's own: it asks, without an error", async t => {
  const a = await app(t, { opensWith: PASSWORD, made: { existing_password: true } });
  a.encrypt('not this one');
  await a.start();
  assert.equal(a.asks(), null);
  await a.press('Open the new backup');
  assert.match(a.asks().hint, /already had a backup password/);
  assert.equal(a.asks().error, null);
  assert.ok(!a.opened());
});
