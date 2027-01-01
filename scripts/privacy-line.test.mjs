// The line on the first screens and at the end of Settings (src/components/shared/PrivacyFooter.tsx): that OpenExtract
// only reads the backup, and that nothing in it leaves the computer, which in a build with Ask holds until something is asked.
// That it's on those screens: the end-to-end suite first-run.
// Run with: node --test scripts/privacy-line.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';

async function line(t, available) {
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  window.openextract.ask = available && { available };
  const { R, mount } = hooksRuntime();
  const render = mount(loadTs('src/components/shared/PrivacyFooter.tsx', { stubs: { react: R } }).default, {});
  const before = render();
  await settle();
  const after = render();
  return { before: before.props.className, shown: !/invisible/.test(after.props.className), says: renderToStaticMarkup(after).replace(/<[^>]+>/g, '') };
}

const ONLY_READS = 'OpenExtract only reads your backup, and nothing in it leaves this computer.';

test('it only reads the backup, and nothing in it leaves this computer', async t => {
  const { before, ...now } = await line(t, async () => false);
  assert.match(before, /invisible/, 'nothing is said until the app knows whether it has Ask');
  assert.deepEqual(now, { shown: true, says: ONLY_READS });
  // An app that can't say, or is older than Ask, has none to send anything
  assert.deepEqual((await line(t, undefined)).says, ONLY_READS);
  assert.deepEqual((await line(t, async () => { throw new Error('no'); })).says, ONLY_READS);
});

test('a build with Ask says what a question changes', async t => {
  const { shown, says } = await line(t, async () => true);
  assert.deepEqual([shown, says], [true, 'OpenExtract only reads your backup, and nothing in it leaves this computer unless you ask a question.']);
});
