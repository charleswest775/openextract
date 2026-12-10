// Tests for the note after a thank-you is sent (ThanksNote in src/components/shared/Feedback.tsx).
// It states the open value exchange in the creed's words, as the pay bar does, and offers the
// site's amounts, but not after the price step's "Can't pay? Say thanks" and not once the person
// has said they paid (Charles, 2026-12-09: it used to say "if you can afford it… your thank-you
// is plenty" with a fixed $5). FeedbackProvider runs in a small stand-in for React's hooks, so its
// output can be read without rendering the form; the note renders with react-dom/server.
// Run with: node --test scripts/thanks-note.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs, root } from './test-helpers/load-ts.mjs';

/** Just enough of React's hooks to run FeedbackProvider: state, callbacks and effects. */
function hooksRuntime() {
  let current = null;
  const R = {
    createContext: React.createContext,
    useContext: () => ({}),
    useCallback: fn => fn,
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

/** Feedback.tsx on a fake preload bridge, with window events so payItForward's reach it. */
function load(t) {
  const bridge = fakeBridge({ openExternal: () => {} });
  bridge.api.support = { snooze: async reason => { bridge.calls.push(['support.snooze', reason]); } };
  const events = new EventTarget();
  Object.assign(globalThis.window, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  });
  const { R, mount } = hooksRuntime();
  const payItForward = loadTs('src/lib/payItForward.ts');
  const stubs = {
    react: R,
    '../../lib/payItForward': payItForward,
    './ReportPreview': { ActivityList: () => null, DetailCards: () => null, PartCard: () => null, SentText: () => null },
  };
  const Feedback = loadTs('src/components/shared/Feedback.tsx', { stubs });
  t.after(() => bridge.restore());
  return { bridge, payItForward, mount, ...Feedback };
}

const html = el => renderToStaticMarkup(el).replaceAll('&#x27;', "'");
const buttons = page => [...page.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').trim());

test('after a thank-you, the note states the exchange in the creed\'s words and offers the amounts', t => {
  const f = load(t);
  let closed = 0;
  const el = React.createElement(f.ThanksNote, { askToPay: true, copied: false, onCopyLink: () => {}, onClose: () => closed++ });
  const page = html(el);
  assert.match(page, /Thank you\. Charles will read every word\./);
  assert.match(page, /If it gives you value, pay what it's worth to you\. <span[^>]*>— Charles<\/span>/);
  // The pay bar says the same thing (PayBar.tsx), word for word.
  const bar = fs.readFileSync(path.join(root, 'src/components/shared/PayBar.tsx'), 'utf8');
  assert.ok(bar.includes("If it gives you value, pay what it's worth to you."), 'the pay bar has the same words');
  assert.deepEqual(buttons(page), ['Copy link', 'Done', "Pay what it's worth"]);
  // Neither the old wording nor its fixed amount, and nothing the creed rules out.
  assert.doesNotMatch(page, /afford|is plenty|\$5|no strings|only if you can|no hard feelings/i);

  const pay = findAll(f.ThanksNote({ askToPay: true, copied: false, onCopyLink: () => {}, onClose: () => closed++ }),
    e => e.type === 'button' && e.props.className === 'hearth-primary-btn')[0];
  pay.props.onClick();
  assert.equal(closed, 1, 'the note closes');
  assert.deepEqual(f.bridge.calls.filter(([m]) => m === 'openExternal'), [['openExternal', f.payItForward.SUPPORT_AMOUNTS_URL]], 'the site\'s amounts, not a fixed $5');
  assert.equal(f.bridge.calls.filter(([m]) => m === 'support.snooze').length, 1, 'it counts as opening the payment page, as everywhere else');
});

test('without the ask (after "Can\'t pay?", or once paid): just the thanks, signed, and Done', t => {
  const f = load(t);
  const page = html(React.createElement(f.ThanksNote, { askToPay: false, copied: false, onCopyLink: () => {}, onClose: () => {} }));
  assert.match(page, /passing on the link helps them find it\. <span[^>]*>— Charles<\/span>/);
  assert.doesNotMatch(page, /pay what it's worth|Pay what it's worth|\$/);
  assert.deepEqual(buttons(page), ['Copy link', 'Done']);
  assert.match(page, /<button class="hearth-primary-btn">Done<\/button>/, 'Done is the main button');
});

test('"Can\'t pay? Say thanks" opens the thank-you form marked so its note doesn\'t ask', t => {
  const f = load(t);
  const probe = f.mount(f.FeedbackProvider, { children: null });
  const dialog = out => findAll(out, e => typeof e.type === 'function' && e.type.name === 'FeedbackDialog')[0];
  assert.equal(dialog(probe.rerender()), undefined, 'closed at first');

  f.payItForward.openThanks('whatsapp');
  assert.deepEqual(dialog(probe.rerender()).props.request, { kind: 'thanks', area: 'whatsapp', cantPay: true });
  // Before the bridge (and its window) goes away after the test.
  probe.unmount();
});
