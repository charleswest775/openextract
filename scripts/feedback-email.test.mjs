// Tests for the question the feedback form asks before a report goes out without an email
// (src/components/shared/Feedback.tsx): it asks once, takes an address or sends without one,
// never loses what was written, and leaves thank-yous alone. The form runs in a small
// stand-in for React's hooks (as in price-step.test.mjs).
// Run with: node --test scripts/feedback-email.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs, root } from './test-helpers/load-ts.mjs';

const site = createRequire(import.meta.url)(path.join(root, 'website/static/api/_lib/feedback.js'));
const { usableEmail } = loadTs('src/lib/feedback.ts');

function hooksRuntime() {
  let current = null;
  const same = (a, b) => a && b && a.length === b.length && a.every((d, i) => Object.is(d, b[i]));
  const slot = init => {
    const c = current, k = c.i++;
    if (!(k in c.slots)) c.slots[k] = init();
    return c.slots[k];
  };
  const R = {
    createContext: value => ({ Provider: ({ children }) => children, value }),
    useContext: ctx => ctx.value,
    // A component inside the form is drawn by react-dom/server: its first state is all that shows.
    useRef: value => (current ? slot(() => ({ current: value })) : { current: value }),
    useState(init) {
      if (!current) return [typeof init === 'function' ? init() : init, () => {}];
      const s = slot(() => ({ value: typeof init === 'function' ? init() : init }));
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useCallback(fn, deps) {
      const s = slot(() => ({ fn, deps }));
      if (!same(s.deps, deps)) Object.assign(s, { fn, deps });
      return s.fn;
    },
    useEffect(fn, deps) {
      if (!current) return;
      const c = current, k = c.i++;
      if (!same(c.slots[k]?.deps, deps)) c.queue.push({ k, fn, deps });
    },
  };
  function mount(Component, props) {
    const c = { slots: [], i: 0, queue: [] };
    return function render() {
      current = c;
      c.i = 0;
      let out;
      try { out = Component(props); } finally { current = null; }
      for (const { k, fn, deps } of c.queue.splice(0)) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
      }
      return out;
    };
  }
  return { R, mount };
}

function find(tree, match) {
  if (tree == null || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) {
    for (const x of tree) { const hit = find(x, match); if (hit) return hit; }
    return undefined;
  }
  return match(tree) ? tree : find(tree.props?.children, match);
}
const text = el => (el == null || typeof el === 'boolean' ? ''
  : typeof el !== 'object' ? String(el)
  : Array.isArray(el) ? el.map(text).join('')
  : text(el.props?.children)).trim();
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };

const DIAGNOSTICS = {
  appVersion: '0.28.0', os: 'macOS 26.7.3 (arm64)', loaded: [], failed: [], failedAreas: [],
  recentErrors: [], logExcerpt: '', slowCalls: [],
};

/** The form, open, with `results` as what each send answers in turn (then success). */
async function open(t, { request = {}, saved = '', results = [] } = {}) {
  const sent = [];
  const keys = new Set();
  let closed = 0;
  const bridge = fakeBridge({ openExternal: () => {}, copyText: async () => {} });
  t.after(bridge.restore);
  bridge.api.feedback = {
    savedEmail: async () => saved,
    getDiagnostics: async () => DIAGNOSTICS,
    send: async report => {
      sent.push(report);
      return results.shift() ?? { ok: true, reference: 'OE-900', knownFixes: [] };
    },
  };
  window.addEventListener = (type, fn) => { if (type === 'keydown') keys.add(fn); };
  window.removeEventListener = (type, fn) => keys.delete(fn);
  const { R, mount } = hooksRuntime();
  const { FeedbackDialog } = loadTs('src/components/shared/Feedback.tsx', { stubs: { react: R }, expose: ['FeedbackDialog'] });
  const render = mount(FeedbackDialog, { request, onClose: () => { closed++; } });
  render();
  await settle();
  const form = {
    sent,
    out: render(),
    get closed() { return closed; },
    get title() { return form.out.props.title; },
    get html() { return renderToStaticMarkup(form.out).replaceAll('&#x27;', "'"); },
    field: type => find(form.out, el => (type === 'textarea' ? el.type === 'textarea' : el.type === 'input' && el.props.type === type)),
    button: label => find(form.out, el => el.type === 'button' && text(el) === label),
    async type(type, value) { form.field(type).props.onChange({ target: { value } }); form.out = render(); },
    async click(label) {
      const b = form.button(label);
      assert.ok(b, `no "${label}" button`);
      assert.ok(!b.props.disabled, `"${label}" is disabled`);
      if (b.props.type === 'submit') find(form.out, el => el.type === 'form').props.onSubmit({ preventDefault() {} });
      else b.props.onClick();
      await settle();
      form.out = render();
    },
    async escape() { for (const fn of [...keys]) fn({ key: 'Escape' }); await settle(); form.out = render(); },
  };
  return form;
}

const ASK = 'How can Charles reach you?';

test('a report with no email asks for one before anything is sent, then sends with it', async t => {
  const f = await open(t);
  await f.type('textarea', 'The export stopped halfway');
  await f.click('Send to Charles');
  assert.equal(f.title, ASK);
  assert.equal(f.sent.length, 0, 'nothing is sent while asking');
  assert.match(f.html, /ask you a question if something isn't clear, and check with you that the fix really worked/);
  assert.equal(f.button('Send to Charles').props.disabled, true, 'no address yet');

  await f.type('email', 'pat@example');
  assert.equal(f.button('Send to Charles').props.disabled, true);
  assert.match(f.html, /needs to be a full address/);
  await f.type('email', ' pat@example.com ');
  await f.click('Send to Charles');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].email, 'pat@example.com');
  assert.equal(f.sent[0].details, 'The export stopped halfway');
  assert.match(f.html, /Charles may write to you with a question, or to check that the fix worked/);
  assert.match(f.html, /OE-900/);
});

test('it can still be sent without one, and a retry doesn\'t ask again', async t => {
  const f = await open(t, { results: [{ ok: false, error: 'No connection.' }] });
  await f.type('textarea', 'Photos are missing');
  await f.click('Send to Charles');
  await f.click('Send without an email');
  assert.equal(f.sent[0].email, '');
  assert.match(f.html, /No connection\./, 'a failure shows on the report');
  assert.equal(f.field('textarea').props.value, 'Photos are missing');
  await f.click('Try again');
  assert.equal(f.sent.length, 2, 'sent, not asked again');
  assert.equal(f.sent[0].token, f.sent[1].token, 'one code, so it can\'t be filed twice');
  assert.match(f.html, /OE-900/);
  assert.doesNotMatch(f.html, /may write to you/);
});

test('a typo on the form asks too, and sending without an email leaves the typo out', async t => {
  const f = await open(t);
  await f.type('textarea', 'It crashed');
  await f.type('email', 'pat@');
  await f.click('Send to Charles');
  assert.equal(f.title, ASK);
  assert.equal(f.field('email').props.value, 'pat@');
  await f.click('Send without an email');
  assert.equal(f.sent[0].email, '');
});

test('Escape, or Back, returns to the report with nothing lost; Escape there closes it', async t => {
  const f = await open(t);
  await f.type('textarea', 'It crashed');
  for (const back of [() => f.escape(), () => f.click('Back to the report')]) {
    await f.click('Send to Charles');
    assert.equal(f.title, ASK);
    await back();
    assert.equal(f.title, undefined);
    assert.equal(f.field('textarea').props.value, 'It crashed');
    assert.equal(f.closed, 0);
  }
  await f.escape();
  assert.equal(f.closed, 1);
  assert.equal(f.sent.length, 0);
});

test('with an email, typed or remembered from last time, it sends straight away', async t => {
  const f = await open(t, { saved: 'pat@example.com' });
  await f.type('textarea', 'It crashed');
  await f.click('Send to Charles');
  assert.equal(f.sent[0].email, 'pat@example.com');
});

test('an idea asks in its own words, and a thank-you never asks', async t => {
  const idea = await open(t, { request: { kind: 'idea' } });
  await idea.type('textarea', 'Save as EPUB');
  await idea.click('Send to Charles');
  assert.equal(idea.title, ASK);
  assert.match(idea.html, /Charles can write back to you/);
  assert.doesNotMatch(idea.html, /the fix/);

  const thanks = await open(t, { request: { kind: 'thanks' } });
  await thanks.click('Send thanks');
  assert.equal(thanks.sent.length, 1);
  assert.equal(thanks.sent[0].email, '');
});

test('the form accepts the same addresses as the site', () => {
  const siteTakes = email => !site.validateReport({
    kind: 'broken', area: 'general', details: 'x', diagnostics: '', email, token: 'a'.repeat(48),
  }).error;
  for (const email of ['pat@example.com', ' pat@example.com ', 'a.b+c@mail.example.co.uk', 'pat@example', 'pat@', 'pat',
    'pat smith@example.com', '<pat@example.com>', 'pat@@example.com', `${'x'.repeat(250)}@example.com`]) {
    assert.equal(usableEmail(email), siteTakes(email), email);
  }
  assert.equal(usableEmail(''), false);
});
