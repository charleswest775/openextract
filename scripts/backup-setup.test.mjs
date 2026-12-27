// Tests for Back up my iPhone before it starts: the three cards (src/components/backup/SetupCards.tsx),
// what they say about the folder and the room there (src/lib/backupSetup.ts), and the iPhones
// showing up by themselves, with no Refresh (src/hooks/useIphones.ts). Before, an iPhone that was
// plugged in and unlocked with the screen open didn't show until Refresh was clicked.
// Run with: node --test scripts/backup-setup.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const { awayNote, folderName, gigabytes, nextStep, roomWarning } = loadTs('src/lib/backupSetup.ts');

const iphone = (extra = {}) => ({
  udid: 'U1', name: 'iPhone 14 Pro', ios_version: '18.1', connection_type: 'usb', trusted: true,
  encrypts_backups: false, used_bytes: 64e9, answering: true, ...extra,
});

// ── The folder and the room there ────────────────────────────────────────────

test('sizes read as Finder and the iPhone show them', () => {
  assert.deepEqual([4.26e9, 9.96e9, 64.4e9, 999e9, 1.5e12, 2e12].map(gigabytes), ['4.3 GB', '10 GB', '64 GB', '999 GB', '1.5 TB', '2 TB']);
});

test("a folder is called by its own name, and a whole drive by its letter", () => {
  assert.equal(folderName('/Users/ana/iPhone Backups'), 'iPhone Backups');
  assert.equal(folderName('C:\\Users\\Ana\\iPhone Backups\\'), 'iPhone Backups');
  assert.equal(folderName('E:\\'), 'E:\\');
  assert.equal(folderName('/'), '/');
});

test('less room than the iPhone holds is a warning with both sizes, and only then', () => {
  assert.match(roomWarning(20e9, 64e9), /holds about 64 GB, and this drive has 20 GB free, so the backup may not fit\. .*external drive/);
  for (const [free, used] of [[64e9, 64e9], [null, 64e9], [20e9, null], [20e9, undefined], [undefined, undefined]]) assert.equal(roomWarning(free, used), null);
  assert.ok(roomWarning(0, 64e9), 'a full drive is a drive with 0 GB free, not one that can\'t be told');
});

test("the last backup's drive being away is said, with what to do", () => {
  assert.equal(awayNote(undefined), null);
  assert.match(awayNote('E:\\Backups'), /went to E:\\Backups, which isn't there now\. .*connect that drive/);
});

test('one thing to do next, the first that is left, and nothing once it can start', () => {
  const ready = { phoneReady: true, choosePhone: false, waitingForTrust: false, folder: '/b', needsPassword: false };
  assert.equal(nextStep(ready), null);
  assert.match(nextStep({ ...ready, phoneReady: false }), /^Connect your iPhone/);
  assert.match(nextStep({ ...ready, phoneReady: false, waitingForTrust: true }), /^Tap Trust/);
  assert.match(nextStep({ ...ready, phoneReady: false, choosePhone: true, waitingForTrust: true }), /^Choose which iPhone/);
  assert.match(nextStep({ ...ready, folder: '' }), /where to save/);
  assert.match(nextStep({ ...ready, needsPassword: true }), /^Type a password/);
});

// ── The cards ────────────────────────────────────────────────────────────────

function cards(platform = 'darwin') {
  globalThis.window = { openextract: { platform } };
  return loadTs('src/components/backup/SetupCards.tsx', {
    stubs: { '../shared/Feedback': { ReportProblemButton: () => createElement('button', null, 'Report this problem') } },
  });
}
const words = html => html.replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&gt;', '>').replace(/\s+/g, ' ').trim();
const phoneCard = (props, platform) => renderToStaticMarkup(createElement(cards(platform).PhoneCard, {
  devices: [], selected: null, onSelect() {}, looked: true, needsHelp: false, error: null, untrusted: undefined, pairState: 'waiting', nickname: () => undefined, ...props,
}));

test('with nothing plugged in it says what to do and that it is waiting, with nothing to click', () => {
  const html = phoneCard({});
  assert.match(words(html), /Connect your iPhone Plug it into this computer with its cable, then unlock it\. Waiting for your iPhone\. It shows up here by itself\./);
  assert.doesNotMatch(html, /<button/);
  assert.match(words(phoneCard({ looked: false })), /Looking for your iPhone…/); // not known yet
});

test('when none shows up for a while, numbered steps to try come under the waiting line, for this system', () => {
  assert.doesNotMatch(phoneCard({}), /<ol|<li/);
  for (const [platform, app] of [['win32', /Apple Devices/], ['darwin', /Finder/]]) {
    const html = phoneCard({ needsHelp: true }, platform);
    assert.match(words(html), /Waiting for your iPhone\. It shows up here by itself\. Not showing up\? .*Unlock your iPhone.*only charge.*hub.*Restart/);
    assert.equal([...html.matchAll(/<li>/g)].length, 5);
    assert.match(html, app);
  }
});

test('an iPhone that is ready has a tick; one waiting for Trust says what to tap, and has none', () => {
  const ready = phoneCard({ devices: [iphone()], selected: iphone(), nickname: () => "Ana's" });
  assert.match(ready, /data-done="true"/);
  assert.match(words(ready), /Ana's iPhone 14 Pro · iOS 18\.1 · USB · 64 GB used/);

  const untrusted = iphone({ trusted: false });
  for (const [pairState, says] of [['waiting', /tap Trust , then enter your passcode/], ['locked', /Unlock your iPhone\. When it asks Trust This Computer\?/],
    ['denied', /Unplug it, plug it back in, and tap Trust/]]) {
    const html = phoneCard({ devices: [untrusted], selected: untrusted, untrusted, pairState });
    assert.doesNotMatch(html, /data-done/);
    assert.match(words(html), says);
    assert.doesNotMatch(words(html), /Refresh/);
  }
});

test('several iPhones are a choice, and one that can\'t be backed up can\'t be picked', () => {
  const html = phoneCard({ devices: [iphone(), iphone({ udid: 'U2', name: 'iPhone SE', answering: false, message: 'Unplug it.' })], selected: null });
  assert.match(words(html), /Which iPhone\?/);
  assert.equal([...html.matchAll(/role="radio"/g)].length, 2);
  assert.equal([...html.matchAll(/role="radio"[^>]*disabled=""/g)].length, 1);
  assert.match(words(html), /Unplug it\./);
});

test('the folder is filled in with the room there, and a problem with it takes the tick away', () => {
  const { PlaceCard } = cards();
  const place = { folder: '/Users/ana/iPhone Backups', freeBytes: 248e9 };
  const card = props => renderToStaticMarkup(createElement(PlaceCard, { place, synced: null, usedBytes: 64e9, onChange() {}, ...props }));
  assert.match(words(card()), /Save it in iPhone Backups Change… \/Users\/ana\/iPhone Backups · 248 GB free$/);
  assert.match(card(), /data-done/);
  for (const [props, says] of [[{ usedBytes: 300e9 }, /may not fit/], [{ synced: 'OneDrive' }, /This folder is in OneDrive/]]) {
    assert.match(words(card(props)), says);
    assert.doesNotMatch(card(props), /data-done/);
  }
});

test('encryption is two large choices, off to start with; the iPhone\'s own password leaves none', () => {
  const { PasswordCard } = cards();
  const card = props => renderToStaticMarkup(createElement(PasswordCard, { existing: false, encrypt: false, onEncrypt() {}, password: '', onPassword() {}, ...props }));
  assert.match(card(), /aria-checked="true"[^>]*>(?:(?!<\/button>).)*No password/);
  assert.match(card(), /data-done/);
  assert.doesNotMatch(card(), /<input/);
  const encrypting = card({ encrypt: true });
  assert.match(encrypting, /<input type="password"/);
  assert.doesNotMatch(encrypting, /data-done/); // until a password is typed
  assert.match(words(encrypting), /call history, web history, Health and saved passwords.*Write it down.*uses it for every backup/);
  const existing = card({ existing: true });
  assert.doesNotMatch(existing, /role="radio"|<input/);
  assert.match(words(existing), /you'll need it to open the backup.*Reset All Settings/);
});

test('Windows without Apple Devices offers to install it; elsewhere it says what is wrong', () => {
  const props = { message: 'DEVICE_SERVICE_REQUIRED: Restart your Mac.', installing: false, onInstalling() {}, onInstalled() {} };
  const windows = renderToStaticMarkup(createElement(cards('win32').DeviceServiceCard, props));
  assert.match(words(windows), /Install Apple Devices .*accept the Microsoft Store and Apple terms/);
  const busy = renderToStaticMarkup(createElement(cards('win32').DeviceServiceCard, { ...props, installing: true }));
  assert.match(words(busy), /Installing Apple Devices…/);
  assert.doesNotMatch(busy, /<button/); // nothing to click twice
  assert.match(words(renderToStaticMarkup(createElement(cards('darwin').DeviceServiceCard, props))), /Can't reach your iPhone Restart your Mac\.$/);
});

// ── The iPhones, kept up to date by themselves ───────────────────────────────

/** The hook on a pretend engine and clock. `engine` is what's plugged in; `pass(ms)` lets time go by. */
function watching(t, engine, { paused = false } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const calls = [];
  globalThis.window = { openextract: {
    call: async (method, params) => {
      calls.push(params?.quiet ? `${method} quiet` : method);
      const answer = engine[method];
      try { return { success: true, data: await (typeof answer === 'function' ? answer(params) : answer) }; } catch (e) { return { success: false, error: e.message }; }
    },
  } };
  const { R, mount } = hooksRuntime();
  const { useIphones } = loadTs('src/hooks/useIphones.ts', { stubs: { react: R } });
  let state;
  const props = { paused };
  const render = mount(p => { state = useIphones(p.paused); return null; }, props);
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setImmediate(r)); render(); } };
  return {
    calls, props, get state() { return state; },
    searches: () => calls.filter(c => c.startsWith('backup.list_devices')),
    async pass(ms) { for (let left = ms; left > 0; left -= 500) { mock.timers.tick(Math.min(500, left)); await settle(); } },
    start: async () => { render(); await settle(); },
  };
}
const look = (...attached) => ({ service: true, connected: attached.map(attach => ({ udid: 'U1', attach })) });

test('an iPhone shows up within about a second of being plugged in, and goes when unplugged', async t => {
  const engine = { 'backup.connected_devices': look(), 'backup.list_devices': { devices: [] } };
  const w = watching(t, engine);
  assert.equal(w.state, undefined);
  await w.start();
  assert.deepEqual([w.state.looked, w.state.devices], [true, []]);

  // Nothing changes: it only looks at what's plugged in, and searches no more.
  await w.pass(20_000);
  assert.equal(w.searches().length, 1);

  Object.assign(engine, { 'backup.connected_devices': look(7), 'backup.list_devices': { devices: [iphone()] } });
  await w.pass(1000);
  assert.deepEqual(w.state.devices.map(d => d.udid), ['U1']);
  await w.pass(20_000);
  assert.equal(w.searches().length, 2);

  Object.assign(engine, { 'backup.connected_devices': look(), 'backup.list_devices': { devices: [] } });
  await w.pass(1000);
  assert.deepEqual(w.state.devices, []);
});

test('with no iPhone for a while it offers help, which goes as soon as one shows up and waits again after', async t => {
  const none = { 'backup.connected_devices': look(), 'backup.list_devices': { devices: [] } };
  const engine = { ...none };
  const w = watching(t, engine);
  await w.start();
  await w.pass(20_000);
  assert.equal(w.state.needsHelp, false); // still finding the cable
  await w.pass(10_000);
  assert.equal(w.state.needsHelp, true);

  Object.assign(engine, { 'backup.connected_devices': look(7), 'backup.list_devices': { devices: [iphone()] } });
  await w.pass(1000);
  assert.equal(w.state.devices.length, 1);
  assert.equal(w.state.needsHelp, false);

  // Unplugged: a new wait, not the steps at once.
  Object.assign(engine, none);
  await w.pass(5000);
  assert.deepEqual([w.state.devices, w.state.needsHelp], [[], false]);
  await w.pass(25_000);
  assert.equal(w.state.needsHelp, true);
});

test('searching again and finding none does not put the help off; a search that fails gives none', async t => {
  // Listed on the cable but not by the search, so it searches every couple of seconds.
  const engine = { 'backup.connected_devices': look(1), 'backup.list_devices': { devices: [] } };
  const w = watching(t, engine);
  await w.start();
  await w.pass(30_000);
  assert.ok(w.searches().length > 5);
  assert.equal(w.state.needsHelp, true);
  engine['backup.list_devices'] = () => { throw new Error('DEVICE_SERVICE_REQUIRED: Install Apple Devices'); };
  await w.pass(3000);
  assert.match(w.state.error, /^DEVICE_SERVICE_REQUIRED/);
  assert.equal(w.state.needsHelp, false);
  await w.pass(40_000);
  assert.equal(w.state.needsHelp, false);
});

test('one unplugged and plugged back in between two looks is searched for again', async t => {
  const engine = { 'backup.connected_devices': look(1), 'backup.list_devices': { devices: [iphone({ answering: false, trusted: null })] } };
  const w = watching(t, engine);
  await w.start();
  Object.assign(engine, { 'backup.connected_devices': look(2), 'backup.list_devices': { devices: [iphone()] } });
  await w.pass(1000);
  assert.equal(w.state.devices[0].answering, true);
});

test('it is asked to trust this computer until it does, then searched for again', async t => {
  let trust = 'waiting';
  const engine = {
    'backup.connected_devices': look(1), 'backup.pair_device': () => ({ state: trust }),
    'backup.list_devices': () => ({ devices: [iphone(trust === 'trusted' ? {} : { trusted: false, encrypts_backups: null })] }),
  };
  const w = watching(t, engine);
  await w.start();
  assert.equal(w.state.pairState, 'waiting');
  trust = 'locked';
  await w.pass(2000);
  assert.equal(w.state.pairState, 'locked');
  trust = 'trusted';
  await w.pass(2500);
  assert.equal(w.state.devices[0].trusted, true);
  assert.equal(w.state.untrusted, undefined);
});

test('Apple Devices installed by hand is noticed, and those searches stay out of the activity log', async t => {
  let installed = false;
  const engine = {
    'backup.connected_devices': () => (installed ? look(1) : { service: false, connected: [] }),
    'backup.list_devices': () => { if (!installed) throw new Error('DEVICE_SERVICE_REQUIRED: Install Apple Devices'); return { devices: [iphone()] }; },
  };
  const w = watching(t, engine);
  await w.start();
  assert.match(w.state.error, /^DEVICE_SERVICE_REQUIRED/);
  await w.pass(30_000);
  const again = w.searches().slice(1);
  assert.ok(again.length >= 2 && again.length <= 4, `${again.length} searches in 30 seconds`);
  assert.ok(again.every(c => c.endsWith('quiet')), again.join());
  installed = true;
  await w.pass(4000);
  assert.equal(w.state.error, null);
  assert.equal(w.state.devices.length, 1);
});

test('while a backup or an install has the engine, nothing else is asked of it', async t => {
  const w = watching(t, { 'backup.connected_devices': look(1), 'backup.list_devices': { devices: [iphone()] } }, { paused: true });
  await w.start();
  await w.pass(10_000);
  assert.deepEqual(w.calls, []);
  w.props.paused = false;
  await w.pass(500);
  assert.equal(w.state.devices.length, 1);
});
