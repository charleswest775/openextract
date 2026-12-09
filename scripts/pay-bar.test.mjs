// Tests for the "Pay what it's worth" bar along the bottom of the window
// (src/components/shared/PayBar.tsx), which replaced the card that popped up after saves
// (Charles, 2026-12-09). It states the open value exchange, it's there until the person says
// they paid, and each of its actions counts as the run's ask. The component runs in a small
// stand-in for React's hooks (as in podcasts-screen.test.mjs) on the real payItForward module,
// and renders with react-dom/server.
// Run with: node --test scripts/pay-bar.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

// ── A stand-in for React's hooks ─────────────────────────────────────────────
// State kept between renders, effects run after a render when their deps change.
// setState doesn't render: tests call rerender() after awaiting.

function hooksRuntime() {
  let current = null;
  const R = {
    useState(init) {
      const c = current, k = c.i++;
      if (!(k in c.slots)) c.slots[k] = { value: typeof init === 'function' ? init() : init };
      const s = c.slots[k];
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useRef(init) {
      const c = current, k = c.i++;
      if (!(k in c.slots)) c.slots[k] = { current: init };
      return c.slots[k];
    },
    useEffect(fn, deps) {
      const c = current, k = c.i++;
      const prev = c.slots[k];
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))) return;
      c.queue.push({ k, fn, deps });
    },
  };

  function mount(Component, props) {
    const c = { slots: [], i: 0, queue: [], props, out: null, effects: new Set() };
    const render = () => {
      current = c;
      c.i = 0;
      try { c.out = Component(c.props); } finally { current = null; }
      const queue = c.queue;
      c.queue = [];
      for (const { k, fn, deps } of queue) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
        c.effects.add(k);
      }
    };
    render();
    return {
      get out() { return c.out; },
      rerender() { render(); return c.out; },
      unmount() { for (const k of c.effects) c.slots[k]?.cleanup?.(); },
    };
  }
  return { R, mount };
}

/** Every element in a tree that passes `test`. */
function findAll(tree, test, out = []) {
  if (tree == null || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) { tree.forEach(x => findAll(x, test, out)); return out; }
  if (test(tree)) out.push(tree);
  findAll(tree.props?.children, test, out);
  return out;
}

/** An element's own text, without its icons. */
const text = el => (el == null || typeof el === 'boolean' ? ''
  : typeof el !== 'object' ? String(el)
  : Array.isArray(el) ? el.map(text).join('')
  : text(el.props?.children)).trim();

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };

/** The bar on a fake preload bridge. `status` is what support.status() answers. */
async function bar(t, status = { paid: false, thanksSent: false, snoozed: false }) {
  const bridge = fakeBridge({ openExternal: () => {} });
  bridge.api.support = {
    status: async () => { bridge.calls.push(['support.status']); return status; },
    snooze: async reason => { bridge.calls.push(['support.snooze', reason]); },
    notYet: async () => { bridge.calls.push(['support.notYet']); },
    markPaid: async () => { bridge.calls.push(['support.markPaid']); },
  };
  // Window events, so the real payItForward module's events reach the bar.
  const events = new EventTarget();
  Object.assign(globalThis.window, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  });

  const { R, mount } = hooksRuntime();
  const feedback = [];
  const payItForward = loadTs('src/lib/payItForward.ts');
  const stubs = {
    react: R,
    './Feedback': { useFeedback: () => ({ openFeedback: req => feedback.push(req) }) },
    '../../lib/payItForward': payItForward,
  };
  const PayBar = loadTs('src/components/shared/PayBar.tsx', { stubs }).default;
  const probe = mount(PayBar, {});
  t.after(() => { probe.unmount(); bridge.restore(); });
  const first = probe.out;
  await settle();
  return { bridge, feedback, payItForward, probe, first, out: probe.rerender() };
}

/** Its buttons and links, by their text, in order. */
const buttons = out => findAll(out, el => el.type === 'button').map(text);
const button = (out, label) => findAll(out, el => el.type === 'button' && text(el) === label)[0];
const html = out => renderToStaticMarkup(out).replaceAll('&#x27;', "'");
const calls = (b, name) => b.bridge.calls.filter(([m]) => m === name).length;

test('it states the open value exchange, with paying, thanks and "tell me why" on the screen all the time', async t => {
  const b = await bar(t);
  assert.equal(b.first, null, 'nothing until it knows whether they paid, so a paid user never sees it flash');
  const page = html(b.out);
  assert.match(page, /data-pay-bar="ask"/);
  assert.match(page, /OpenExtract is free\. If it gives you value, pay what it's worth to you\. If it doesn't, <button[^>]*>tell me why<\/button>\./);
  assert.deepEqual(buttons(b.out), ['tell me why', 'Already paid?', 'Say thanks', "Pay what it's worth"]);
  // "Free" means free to decide (Charles, 2026-12-08); these say nothing is expected.
  assert.doesNotMatch(page, /no strings|only if you can|it's yours|no hard feelings/i);
  assert.doesNotMatch(page, /aria-label="(Close|Dismiss)"/, 'nothing to close: it stays on the screen');
});

test('Pay what it\'s worth opens the amounts in the browser, then asks to hear back once paid', async t => {
  const b = await bar(t);
  button(b.out, "Pay what it's worth").props.onClick();
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'openExternal'), [['openExternal', b.payItForward.SUPPORT_AMOUNTS_URL]]);
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'support.snooze'), [['support.snooze', 'pay']], 'no price step while the page is open');
  let out = b.probe.rerender();
  assert.match(html(out), /The payment page is open in your browser\. Once you've paid, tell me here and I'll stop asking\./);
  assert.deepEqual(buttons(out), ['Not yet', "I've paid"]);

  button(out, 'Not yet').props.onClick();
  out = b.probe.rerender();
  assert.match(html(out), /data-pay-bar="ask"/, 'Not yet: back to the ask');
  assert.equal(calls(b, 'support.notYet'), 1, 'opening the page isn\'t paying: a save may bring the price step again');
  button(out, "Pay what it's worth").props.onClick();
  out = b.probe.rerender();
  button(out, "I've paid").props.onClick();
  out = b.probe.rerender();
  assert.equal(calls(b, 'support.markPaid'), 1);
  assert.match(html(out), /Thank you, truly\. That's the exchange working: what you paid goes into the next fix\./);
  assert.match(html(out), /— Charles/);
  // The thank-you has a ×, and closing it hides the bar.
  findAll(out, el => el.type === 'button' && el.props['aria-label'] === 'Close')[0].props.onClick();
  assert.equal(b.probe.rerender(), null);
});

test('paying from somewhere else (the price step after a save, Settings, the thank-you note) also asks to hear back', async t => {
  const b = await bar(t);
  b.payItForward.openPayment('https://www.openextract.app/support/pay/app/25');
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'openExternal').at(-1), ['openExternal', 'https://www.openextract.app/support/pay/app/25']);
  assert.match(html(b.probe.rerender()), /data-pay-bar="opened"/);
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'support.snooze'), [['support.snooze', 'pay']]);
});

test('"tell me why" opens the feedback form and counts as the run\'s ask; the bar stays', async t => {
  const b = await bar(t);
  button(b.out, 'tell me why').props.onClick();
  assert.deepEqual(b.feedback, [{}], 'no kind picked, as from the price step\'s "Not really"');
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'support.snooze'), [['support.snooze', undefined]], 'for the rest of the run');
  assert.equal(calls(b, 'openExternal'), 0, 'no payment page');
  assert.match(html(b.probe.rerender()), /data-pay-bar="ask"/);
});

test('Say thanks opens the thank-you note and counts as the run\'s ask', async t => {
  const b = await bar(t);
  button(b.out, 'Say thanks').props.onClick();
  assert.deepEqual(b.feedback, [{ kind: 'thanks' }]);
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'support.snooze'), [['support.snooze', undefined]], 'for the rest of the run');
});

test('"Already paid?" ends it for good, on trust', async t => {
  const b = await bar(t);
  button(b.out, 'Already paid?').props.onClick();
  assert.equal(calls(b, 'support.markPaid'), 1);
  assert.match(html(b.probe.rerender()), /Thank you, truly/);
});

test('"Already paid?" in the price step: the bar thanks them', async t => {
  const b = await bar(t);
  b.payItForward.markPaid();
  assert.equal(calls(b, 'support.markPaid'), 1);
  assert.match(html(b.probe.rerender()), /data-pay-bar="paid"/);
});

test('once they\'ve said they paid, there\'s no bar', async t => {
  const b = await bar(t, { paid: true, thanksSent: false, snoozed: false });
  assert.equal(b.out, null);
});

test('once a thank-you went out from this computer, it doesn\'t ask for another', async t => {
  const b = await bar(t, { paid: false, thanksSent: true, snoozed: false });
  assert.deepEqual(buttons(b.out), ['tell me why', 'Already paid?', "Pay what it's worth"]);
});

test('its button glows once after a save', async t => {
  const b = await bar(t);
  assert.doesNotMatch(button(b.out, "Pay what it's worth").props.className, /pay-glow/);
  b.payItForward.announceExport();
  assert.match(button(b.probe.rerender(), "Pay what it's worth").props.className, /pay-glow/);
});
