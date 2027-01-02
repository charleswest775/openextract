// Tests for how the iPhone search on Back up my iPhone reads on screen, including an iPhone
// that's connected but didn't answer (OE-37, OE-8, OE-31).
// Run with: node --test scripts/device-search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const {
  deviceDetail, canBackUp, markNotAnswering, noIphoneHelpAfter, noIphoneSteps, notAnsweringMessages, pluggedIn, searchAgainAfter,
  searchFailedMessage, SEARCH_STOPPED, SEARCH_TIMED_OUT,
} = loadTs('src/lib/deviceSearch.ts');

const iphone = (extra = {}) => ({
  udid: 'U1', name: "Sam's iPhone", ios_version: '18.1', connection_type: 'usb',
  trusted: true, encrypts_backups: false, used_bytes: 40e9, answering: true, ...extra,
});
// As python/device_backup.py _not_answering_device lists one that didn't answer its handshake.
const silent = (extra = {}) => ({
  udid: 'U2', name: 'iPhone', ios_version: '', connection_type: 'usb', trusted: null,
  encrypts_backups: null, answering: false,
  message: "Your iPhone is plugged in but isn't answering. Unplug it, unlock it, then plug it back in.",
  ...extra,
});

test('a device that answered shows its iOS version and connection', () => {
  assert.equal(deviceDetail(iphone()), 'iOS 18.1 · USB');
  assert.equal(deviceDetail(iphone({ trusted: false })), 'iOS 18.1 · USB · Waiting for you to trust this computer');
});

test("a device that didn't answer says so, without an iOS version it doesn't know", () => {
  assert.equal(deviceDetail(silent()), 'USB · Not answering');
  // One that stopped answering after its handshake: its iOS version is known.
  assert.equal(deviceDetail(silent({ ios_version: '18.1' })), 'iOS 18.1 · USB · Not answering');
});

test("only a device that answered and trusts this computer can be backed up", () => {
  assert.equal(canBackUp(iphone()), true);
  assert.equal(canBackUp(iphone({ trusted: false })), false);
  assert.equal(canBackUp(silent()), false);
  assert.equal(canBackUp(null), false);
  // Older engines sent neither answering nor (over RSD) a known trust state.
  assert.equal(canBackUp(iphone({ answering: undefined })), true);
});

test("what to do about devices that didn't answer is shown once per piece of advice", () => {
  assert.deepEqual(notAnsweringMessages([iphone()]), []);
  assert.deepEqual(notAnsweringMessages([silent(), silent({ udid: 'U3' })]), [silent().message]);
  const [fallback] = notAnsweringMessages([silent({ message: undefined })]);
  assert.match(fallback, /isn't answering\. Unplug it, unlock it, then plug it back in\.$/);
});

test('an iPhone that stops answering while asked to trust this computer is shown as not answering', () => {
  // backup.pair_device's "not_answering", with python/device_backup.py's message.
  const message = silent().message;
  const before = [iphone({ udid: 'U1', trusted: false, encrypts_backups: null }), iphone({ udid: 'U4' })];
  const after = markNotAnswering(before, 'U1', message);
  assert.deepEqual(after[0], { ...before[0], trusted: null, encrypts_backups: null, answering: false, message });
  assert.equal(after[1], before[1]);
  // No longer waiting for Trust (BackupFlow stops asking), and it says what to do.
  assert.equal(after.some(d => d.trusted === false), false);
  assert.equal(canBackUp(after[0]), false);
  assert.equal(deviceDetail(after[0]), 'iOS 18.1 · USB · Not answering');
  assert.deepEqual(notAnsweringMessages(after), [message]);
  // Without the engine's words, the app's own.
  assert.match(markNotAnswering(before, 'U1')[0].message, /isn't answering\. Unplug it/);
});

test('when the app stops waiting for the search, it says what to do in plain words', () => {
  const shown = searchFailedMessage('Sidecar call timed out: backup.list_devices');
  assert.equal(shown, SEARCH_TIMED_OUT);
  assert.doesNotMatch(shown, /sidecar|engine|timed out|usbmux|lockdown/i);
  assert.match(shown, /quit OpenExtract and open it again/);
  assert.doesNotMatch(shown, /Refresh/); // there's no such button any more
  // The engine's own messages are already plain, and pass through.
  const engine = 'The part of macOS that talks to iPhones (usbmuxd) isn\'t answering. Restart your Mac, then open OpenExtract again.';
  assert.equal(searchFailedMessage(engine), engine);
});

test('when the engine has stopped, it says to reopen the app, never "sidecar"', () => {
  // electron/sidecar.ts's words: the call that was running when it stopped, and every one after.
  for (const error of ['Python sidecar is not running', 'Sidecar exited with code 1']) {
    const shown = searchFailedMessage(error);
    assert.equal(shown, SEARCH_STOPPED);
    assert.doesNotMatch(shown, /sidecar|engine|python|code/i);
    assert.match(shown, /Quit OpenExtract and open it again/);
  }
});

// ── Without a Refresh button: when the screen searches again by itself ───────

const at = (...ids) => ({ service: true, connected: ids.map(([udid, attach]) => ({ udid, attach })) });

test('plugging in, unplugging and plugging back in each look different, and nothing else does', () => {
  assert.equal(pluggedIn(at(['A', 1], ['B', 2])), pluggedIn(at(['B', 2], ['A', 1])));
  const looks = [at(), at(['A', 1]), at(['A', 5]), at(['A', 1], ['B', 2]), { service: false, connected: [] }].map(pluggedIn);
  assert.equal(new Set(looks).size, looks.length);
});

test('a search that settled it is the last one until something changes', () => {
  assert.equal(searchAgainAfter({ devices: [], error: null, connected: at() }), null);
  assert.equal(searchAgainAfter({ devices: [iphone()], error: null, connected: at(['U1', 1]) }), null);
  // Waiting for Trust: asking the iPhone has its own checks (useIphones).
  assert.equal(searchAgainAfter({ devices: [iphone({ trusted: false, encrypts_backups: null })], error: null, connected: at(['U1', 1]) }), null);
});

test("one that didn't is made again after a while, sooner for an iPhone just plugged in", () => {
  const justPlugged = searchAgainAfter({ devices: [], error: null, connected: at(['U1', 1]) });
  const starting = searchAgainAfter({ devices: [iphone({ encrypts_backups: null })], error: null, connected: at(['U1', 1]) });
  const failed = searchAgainAfter({ devices: [], error: 'DEVICE_SERVICE_REQUIRED: Install Apple Devices', connected: { service: false, connected: [] } });
  const silentOne = searchAgainAfter({ devices: [silent()], error: null, connected: at(['U2', 1]) });
  assert.ok(justPlugged < starting && starting < failed && failed < silentOne, [justPlugged, starting, failed, silentOne].join());
  // One iPhone usbmuxd lists twice is one iPhone.
  assert.equal(searchAgainAfter({ devices: [iphone()], error: null, connected: at(['U1', 1], ['U1', 2]) }), null);
  // The engine may still be stuck: another search would only wait behind it.
  assert.equal(searchAgainAfter({ devices: [], error: SEARCH_TIMED_OUT, connected: at(['U1', 1]) }), null);
  // Nor when it has stopped: only reopening the app starts it again.
  assert.equal(searchAgainAfter({ devices: [], error: SEARCH_STOPPED, connected: at(['U1', 1]) }), null);
  // Nor when a part of OpenExtract is missing: only installing it again helps, as the message says (OE-378).
  const missing = searchFailedMessage("Part of OpenExtract is missing from this computer, so it can't read backups.");
  assert.match(missing, /^Part of OpenExtract is missing/);
  assert.equal(searchAgainAfter({ devices: [], error: missing, connected: at(['U1', 1]) }), null);
});

test("an iPhone that didn't say how much it holds is asked again, for the room warning", () => {
  // As one just plugged back in: it's listed and can be backed up meanwhile.
  const devices = [iphone({ used_bytes: null })];
  assert.equal(canBackUp(devices[0]), true);
  const again = searchAgainAfter({ devices, error: null, connected: at(['U1', 1]) });
  assert.ok(again >= 10_000, `${again}`); // each try can hold the engine for a couple of seconds
  // One that isn't trusted yet can't say, and isn't asked over and over.
  assert.equal(searchAgainAfter({ devices: [iphone({ trusted: false, encrypts_backups: null, used_bytes: null })], error: null, connected: at(['U1', 1]) }), null);
});

// ── No iPhone for a while: steps to try (OE-360) ─────────────────────────────

test('steps to try come only when the search worked and found no iPhone, after 20 to 30 seconds', () => {
  const after = noIphoneHelpAfter({ devices: [], error: null, looked: true });
  assert.ok(after >= 20_000 && after <= 30_000, `${after}`);
  assert.equal(noIphoneHelpAfter({ devices: [], error: null, looked: false }), null); // not known yet
  // A failed search has its own message, as does an iPhone that's there but can't be backed up yet.
  assert.equal(noIphoneHelpAfter({ devices: [], error: SEARCH_TIMED_OUT, looked: true }), null);
  for (const device of [iphone(), iphone({ trusted: false }), silent()]) {
    assert.equal(noIphoneHelpAfter({ devices: [device], error: null, looked: true }), null);
  }
});

test('the steps go from the cable to restarting, and check in Apple Devices on Windows or Finder on a Mac', () => {
  const inOrder = (steps, ...says) => {
    assert.equal(steps.length, says.length, steps.join(' | '));
    says.forEach((say, i) => assert.match(steps[i], say));
  };
  // Unlocking and Trust are in the line above them
  const first = [/another cable.*only charge/, /straight into the computer.*hub, dock or keyboard/];
  inOrder(noIphoneSteps('win32'), ...first, /Apple Devices/, /Restart your iPhone and this computer/);
  inOrder(noIphoneSteps('darwin'), ...first, /Finder/, /Restart your iPhone and this computer/);
  // Linux has neither to check in.
  inOrder(noIphoneSteps('linux'), ...first, /Restart your iPhone and this computer/);
  assert.doesNotMatch(noIphoneSteps('win32').join(' '), /Finder|Refresh/);
  assert.doesNotMatch(noIphoneSteps('darwin').join(' '), /Apple Devices|Refresh/);
});
