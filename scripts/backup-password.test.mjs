// Tests for what's said when a backup's password is wrong or forgotten (src/lib/backupPassword.ts,
// src/components/shared/PasswordDialog.tsx). Run with: node --test scripts/backup-password.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, textOf } from './test-helpers/hooks-runtime.mjs';

globalThis.window = { openextract: {} };
const { FORGOT_LEAD, FORGOT_STEPS, passwordErrorMessage, PASSWORD_HINT, RESET_KEEPS, WRONG_PASSWORD } = loadTs('src/lib/backupPassword.ts');

test("a refused password is said in plain words, without the engine's", () => {
  assert.equal(passwordErrorMessage('Failed to decrypt backup: Failed to decrypt keys: incorrect passphrase?'), WRONG_PASSWORD);
  assert.equal(passwordErrorMessage('Incorrect password'), WRONG_PASSWORD);
  assert.doesNotMatch(WRONG_PASSWORD, /decrypt|passphrase|keys/i);
});

test('any other error is left as it is', () => {
  const gone = "OpenExtract can't reach this backup now. Is its drive plugged in?";
  assert.equal(passwordErrorMessage(gone), gone);
});

test("nobody is told they set it themselves, and it's told apart from the passcode", () => {
  assert.doesNotMatch(PASSWORD_HINT, /you set/i);
  assert.match(PASSWORD_HINT, /isn't the iPhone's passcode or your Apple Account password/);
});

test('forgotten: nothing is erased, the reset comes before the new backup, and what it costs', () => {
  assert.match(FORGOT_LEAD, /photos, messages and apps won't be erased/);
  assert.equal(FORGOT_STEPS.length, 2);
  assert.match(FORGOT_STEPS[0], /Reset All Settings/);
  for (const lost of ['Wi-Fi', 'Bluetooth', 'Apple Pay', 'Home Screen']) {
    assert.ok(FORGOT_STEPS[0].includes(lost), lost);
    assert.ok(RESET_KEEPS.includes(lost), lost);
  }
  assert.match(FORGOT_STEPS[0], /Not Erase All Content and Settings: that one wipes the iPhone/);
  // A new backup without the reset is what people try by themselves, and it doesn't work.
  assert.match(FORGOT_STEPS[1], /Without step 1 first, it gets the same password again/);
});

test('the window: help on asking for it, and a way to Back up my iPhone', () => {
  const { R, mount } = hooksRuntime();
  const PasswordDialog = loadTs('src/components/shared/PasswordDialog.tsx', { stubs: { react: R } }).default;
  let went = 0;
  const render = mount(PasswordDialog, { onSubmit() {}, onCancel() {}, onBackUp() { went += 1; }, error: WRONG_PASSWORD });
  const words = () => renderToStaticMarkup(render()).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'");
  const button = label => find(render(), e => e.type === 'button' && textOf(e) === label);

  assert.match(words(), /didn't open this backup/);
  assert.doesNotMatch(words(), /Reset All Settings/, 'only when asked for');
  button("Can't remember it?").props.onClick();
  assert.match(words(), /Reset All Settings/);
  button('Back up my iPhone').props.onClick();
  assert.equal(went, 1);
});
