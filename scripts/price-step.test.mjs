// Tests for the price step ("Did it get you what you came for?", then "What was it worth to
// you?", src/components/shared/PriceStep.tsx) and the window it opens in after a save
// (PriceStepHost.tsx). Charles moved it from before the save to after it on 2026-12-09: the main
// process sends it after the first save of a run (scripts/main-ipc.test.mjs covers when), the
// save is already done, and every answer closes it. The components run in a small stand-in for
// React's hooks (as in pay-bar.test.mjs) and render with react-dom/server.
// Run with: node --test scripts/price-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

// ── A stand-in for React's hooks ─────────────────────────────────────────────
function hooksRuntime() {
  let current = null;
  const R = {
    useState(init) {
      const c = current, k = c.i++;
      if (!(k in c.slots)) c.slots[k] = { value: typeof init === 'function' ? init() : init };
      const s = c.slots[k];
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useEffect(fn, deps) {
      const c = current, k = c.i++;
      const prev = c.slots[k];
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))) return;
      c.queue.push({ k, fn, deps });
    },
  };
  function mount(Component, props) {
    const c = { slots: [], i: 0, queue: [], props, out: null };
    const render = () => {
      current = c;
      c.i = 0;
      try { c.out = Component(c.props); } finally { current = null; }
      const queue = c.queue;
      c.queue = [];
      for (const { k, fn, deps } of queue) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
      }
    };
    render();
    return { get out() { return c.out; }, rerender() { render(); return c.out; } };
  }
  return { R, mount };
}

function findAll(tree, test, out = []) {
  if (tree == null || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) { tree.forEach(x => findAll(x, test, out)); return out; }
  if (test(tree)) out.push(tree);
  findAll(tree.props?.children, test, out);
  return out;
}
const text = el => (el == null || typeof el === 'boolean' ? ''
  : typeof el !== 'object' ? String(el)
  : Array.isArray(el) ? el.map(text).join('')
  : text(el.props?.children)).trim();
const button = (out, label) => findAll(out, el => el.type === 'button' && text(el) === label)[0];
const html = out => renderToStaticMarkup(out).replaceAll('&#x27;', "'");
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };

const pay = loadTs('src/lib/payItForward.ts');

// ── The amounts ──────────────────────────────────────────────────────────────

test('amounts: $5, $25 suggested and picked first, $100, or any amount, each through the site\'s app redirect', () => {
  assert.deepEqual(pay.PRICE_STEP_AMOUNTS.map(a => a.label), ['$5', '$25', '$100', 'Other']);
  assert.equal(pay.PRICE_STEP_SUGGESTED, '25');
  assert.equal(pay.PRICE_STEP_AMOUNTS.find(a => a.id === '25').note, 'Suggested');
  assert.deepEqual(pay.PRICE_STEP_AMOUNTS.map(a => pay.priceStepUrl(a.id)), [
    'https://www.openextract.app/support/pay/app/5',
    'https://www.openextract.app/support/pay/app/25',
    'https://www.openextract.app/support/pay/app/100',
    'https://www.openextract.app/support/pay/app/any',
  ]);
});

// ── PriceStep ────────────────────────────────────────────────────────────────

function step(t, props = {}) {
  const bridge = fakeBridge({ openExternal: () => {} });
  bridge.api.support = {
    markPaid: async () => { bridge.calls.push(['support.markPaid']); },
    snooze: async () => { bridge.calls.push(['support.snooze']); },
  };
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const feedback = [];
  const events = [];
  const closed = [];
  // "Can't pay? Say thanks" (openThanks) and "Not really" (openFeedbackForm) open their forms,
  // and paying and "Already paid?" tell the pay bar, through window events.
  globalThis.window.dispatchEvent = e => {
    if (e.type === 'openextract:say-thanks') feedback.push({ kind: 'thanks', area: e.detail });
    else if (e.type === 'openextract:what-was-missing') feedback.push({ kind: 'any', area: e.detail });
    else events.push(e.type);
    return true;
  };
  const PriceStep = loadTs('src/components/shared/PriceStep.tsx', { stubs: { react: R } }).default;
  const probe = mount(PriceStep, { onClose: () => closed.push(true), ...props });
  return { bridge, feedback, events, closed, probe, opened: () => bridge.calls.filter(([m]) => m === 'openExternal').map(([, u]) => u) };
}
/** Answers the first question and returns the next screen. */
const answer = (s, label) => { button(s.probe.out, label).props.onClick(); return s.probe.rerender(); };
// "Free" is allowed: here it means free to decide (Charles, 2026-12-08). These say nothing is expected.
const NEVER = /only if you can|it's yours|no strings|fewer than|how few|amount due|balance|invoice|No thanks/i;

test('it opens on "Did it get you what you came for?": no set price, worth differs, Yes or Not really, or Not now', t => {
  const s = step(t);
  const page = html(s.probe.out);
  assert.match(page, /Did it get you what you came for\?/);
  assert.match(page, /OpenExtract is free, and you're free to decide what it was worth\. It's worth more to some people than others, so there's no set price\./);
  assert.ok(button(s.probe.out, 'Yes, it did'));
  assert.match(button(s.probe.out, 'Not really').props.className, /hearth-ghost-btn/, '"Not really" is a real button');
  assert.doesNotMatch(page, NEVER, 'nothing that makes paying an optional extra, and no guilt-trip refusal');
  assert.doesNotMatch(page, /don't use it/i, '"please don\'t use it" belongs before people start, not here');
  assert.doesNotMatch(page, /autofocus/i, 'a stray Enter goes nowhere');
  assert.doesNotMatch(page, /Pay \$/, 'no amounts until they say it was worth something');
  assert.doesNotMatch(page, /\bsave\b/i, 'the save is already done: nothing here says "save"');
  button(s.probe.out, 'Not now').props.onClick();
  assert.equal(s.closed.length, 1, 'Not now closes it');
});

test('Yes: "What was it worth to you?", the deal and the reference price, signed; $25 is picked and "Not now" is a full button', t => {
  const s = step(t);
  const out = answer(s, 'Yes, it did');
  const page = html(out);
  assert.match(page, /What was it worth to you\?/);
  assert.match(page, /Then here's the expectation: if it gave you value, pay what it was worth to you\. Nobody will hold you to it\./);
  assert.match(page, /Apps like this cost \$30 to \$50\. I build and fix OpenExtract on my own time, and what you\s+pay is what keeps it going\./);
  assert.match(page, /— Charles/);
  assert.doesNotMatch(page, NEVER);
  assert.ok(button(out, 'Pay $25'), 'the suggested amount is picked when it opens');
  assert.match(button(out, 'Not now').props.className, /hearth-ghost-btn/, 'not paying is a real button, not a hidden link');
  assert.doesNotMatch(page, /autofocus/i, 'no button is focused, so a stray Enter opens no payment page');
  assert.match(page, /The payment page opens in your browser\./);
  assert.doesNotMatch(page, /\bsave\b/i);
});

test('picking an amount changes the Pay button; Pay opens that amount\'s page, tells the pay bar and closes', t => {
  const s = step(t);
  answer(s, 'Yes, it did');
  const radio = label => findAll(s.probe.out, el => el.props?.role === 'radio' && text(el).startsWith(label))[0];
  radio('$100').props.onClick();
  let out = s.probe.rerender();
  assert.ok(button(out, 'Pay $100'));
  radio('Other').props.onClick();
  out = s.probe.rerender();
  button(out, 'Pay what you want').props.onClick();
  assert.deepEqual(s.opened(), ['https://www.openextract.app/support/pay/app/any']);
  assert.deepEqual(s.events, ['openextract:pay-opened'], 'the pay bar asks to hear back once paid');
  assert.equal(s.closed.length, 1);
});

test('"Not now" closes it and opens nothing', t => {
  const s = step(t);
  button(answer(s, 'Yes, it did'), 'Not now').props.onClick();
  assert.equal(s.closed.length, 1);
  assert.deepEqual(s.opened(), []);
  assert.deepEqual(s.feedback, []);
});

test('"Can\'t pay? Say thanks" opens the thank-you note for what was saved; gone once thanks went out', t => {
  const s = step(t, { area: 'messages' });
  const out = answer(s, 'Yes, it did');
  button(out, "Can't pay? Say thanks").props.onClick();
  assert.equal(s.closed.length, 1);
  assert.deepEqual(s.feedback, [{ kind: 'thanks', area: 'messages' }]);

  const sent = step(t, { thanksSent: true });
  assert.equal(button(answer(sent, 'Yes, it did'), "Can't pay? Say thanks"), undefined);
});

test('Not really: they owe nothing, and are asked what was missing; neither button opens a payment page', t => {
  const s = step(t, { area: 'voicemail' });
  const out = answer(s, 'Not really');
  const page = html(out);
  assert.match(page, /Then you owe nothing\./);
  assert.match(page, /Tell me what was missing, so I can make it better for the next person\./);
  assert.doesNotMatch(page, /Pay \$|Say thanks/);
  button(out, 'Tell me what was missing').props.onClick();
  assert.equal(s.closed.length, 1);
  assert.deepEqual(s.feedback, [{ kind: 'any', area: 'voicemail' }], 'the feedback form, with the kind left to them');

  const quiet = step(t);
  button(answer(quiet, 'Not really'), 'Not now').props.onClick();
  assert.equal(quiet.closed.length, 1);
  assert.deepEqual(quiet.feedback, []);
  assert.deepEqual(quiet.opened(), []);
});

test('"Already paid?" (no "don\'t ask again") and the pay bar thanks them; Back goes back a question', t => {
  const s = step(t);
  assert.doesNotMatch(html(s.probe.out), /ask again|show this again/i, 'it comes back the next time OpenExtract is opened');
  button(s.probe.out, 'Already paid?').props.onClick();
  assert.ok(s.bridge.calls.some(([m]) => m === 'support.markPaid'));
  assert.deepEqual(s.events, ['openextract:paid']);
  assert.equal(s.closed.length, 1);

  const b = step(t);
  let out = answer(b, 'Yes, it did');
  assert.ok(button(out, 'Already paid?'), 'on the amounts too');
  button(out, '← Back').props.onClick();
  out = b.probe.rerender();
  assert.match(html(out), /Did it get you what you came for\?/);
  out = answer(b, 'Not really');
  button(out, '← Back').props.onClick();
  assert.match(html(b.probe.rerender()), /Did it get you what you came for\?/);
  assert.equal(b.closed.length, 0);
});

// ── The Save window and exportFolder: nothing before the save ─────────────────

test('the Save window saves straight away: no question before the save', async t => {
  const bridge = fakeBridge({});
  bridge.api.support = { status: async () => ({ paid: false, thanksSent: false, snoozed: false }) };
  // SaveDialog listens for Escape on the window.
  globalThis.window.addEventListener = () => {};
  globalThis.window.removeEventListener = () => {};
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const saved = [];
  const SaveDialog = loadTs('src/components/shared/SaveDialog.tsx', { stubs: { react: R } }).default;
  const probe = mount(SaveDialog, {
    title: 'Save your conversation', formats: [{ id: 'pdf', label: 'PDF', detail: '' }, { id: 'csv', label: 'CSV', detail: '' }],
    onSave: f => saved.push(f), onCancel: () => {},
  });
  await settle();
  button(probe.rerender(), 'Save').props.onClick();
  assert.deepEqual(saved, ['pdf']);
  assert.doesNotMatch(html(probe.rerender()), /Did it get you what you came for/);
});

test('exportFolder is the folder picker, with nothing before it', async t => {
  const bridge = fakeBridge({ saveFolder: async () => '/chosen' });
  bridge.api.support = { status: async () => ({ paid: false, thanksSent: false, snoozed: false }) };
  t.after(bridge.restore);
  const ipc = loadTs('src/lib/ipc.ts');
  assert.equal(await ipc.exportFolder(), '/chosen');
  assert.deepEqual(bridge.calls.map(([m]) => m), ['saveFolder']);
});

// ── PriceStepHost: the window after a save ───────────────────────────────────

test('PriceStepHost: the main process opens it after a save, for what was saved; any answer, Escape or a click outside closes it', async t => {
  let fromMain = null;
  const bridge = fakeBridge({ onPriceStep: cb => { fromMain = cb; return () => {}; } });
  let status = { paid: false, thanksSent: false, snoozed: true };
  bridge.api.support = { status: async () => status };
  const keys = [];
  globalThis.window.addEventListener = (type, fn) => { if (type === 'keydown') keys.push(fn); };
  globalThis.window.removeEventListener = (type, fn) => { const i = keys.indexOf(fn); if (i >= 0) keys.splice(i, 1); };
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const PriceStepStub = props => ({ type: 'price-step', props });
  const PriceStepHost = loadTs('src/components/shared/PriceStepHost.tsx', {
    stubs: { react: R, './PriceStep': { __esModule: true, default: PriceStepStub } },
  }).default;
  const probe = mount(PriceStepHost, {});
  assert.equal(probe.out, null, 'nothing until a save brings it');
  assert.equal(typeof fromMain, 'function', 'listening for the main process');

  const open = async area => { fromMain(area); await settle(); return findAll(probe.rerender(), el => el.type === PriceStepStub)[0]; };
  let stepEl = await open('photos');
  assert.ok(stepEl);
  assert.equal(stepEl.props.area, 'photos');
  assert.equal(stepEl.props.thanksSent, false);
  stepEl.props.onClose();
  assert.equal(probe.rerender(), null, 'an answer closes it');

  status = { paid: false, thanksSent: true, snoozed: true };
  stepEl = await open('not-an-area');
  assert.equal(stepEl.props.area, 'export', 'an unknown area is "export"');
  assert.equal(stepEl.props.thanksSent, true, 'no second thank-you asked for');
  keys.at(-1)({ key: 'Escape' });
  assert.equal(probe.rerender(), null, 'Escape closes it');

  await open('calls');
  probe.rerender().props.onClick();
  assert.equal(probe.rerender(), null, 'a click outside closes it');
});
