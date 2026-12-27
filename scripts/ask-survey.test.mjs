// Tests for "Was Ask useful?", the one card Ask shows after the third answer on a computer
// (src/components/ask/SurveyCard.tsx, AskPanel.tsx, src/lib/ask.ts, electron/feedbackReports.ts): what a
// sent one holds, that openextract.app's own code takes it as it is, that nothing goes before Send, that
// it ends for good, and where it stands beside the "Buy a key" part. Counting the answers is tested in
// ask.test.mjs. No network: every send goes to a stand-in.
// Run with: node --test scripts/ask-survey.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs, root } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const site = createRequire(import.meta.url)(path.join(root, 'website/static/api/_lib/feedback.js'));
const FAIR = 'Does $29 for 30 more questions seem fair?';
const standingOf = (extra = {}) => ({
  free: { left: 0, of: 3 }, keys: [], next: null, why: 'free_used',
  message: 'The 3 free questions on this computer have been used. A key for this iPhone ($29) gives 30 questions.',
  buy: 'https://www.openextract.app/ai/buy?phone=JN35-Q4HN', price: '$29', key_questions: 30, ...extra,
});
// One copy of the components for every test: loading the panel brings in the Timeline cards, which is slow
const { R, mount } = hooksRuntime();
const loaded = new Map();
const component = file => {
  if (!loaded.has(file)) loaded.set(file, loadTs(file, { stubs: { react: R, 'benz-amr-recorder': {} } }).default);
  return loaded.get(file);
};
const html = el => renderToStaticMarkup(el).replaceAll('&#x27;', "'").replaceAll('&quot;', '"');

describe('what a sent card holds', () => {
  const { surveyReport, fairQuestion } = loadTs('src/lib/ask.ts');

  test('the answers and the email, and the words shown first are the same ones', () => {
    const { report, shown } = surveyReport({ useful: 'Somewhat', fair: 'Not sure', better: '  Quicker answers.\nFewer dates.  ', email: ' pat@example.com ' }, FAIR);
    assert.deepEqual(report, {
      kind: 'other', area: 'general', email: 'pat@example.com', followUp: false, diagnostics: 'None',
      details: `Was Ask useful? Somewhat\n${FAIR} Not sure\nWhat would make it better? Quicker answers.\nFewer dates.`,
    });
    assert.equal(shown, `${report.details}\nYour email: pat@example.com\nAbout your computer or backup: nothing`);
  });

  test('what was skipped is left out', () => {
    const { report, shown } = surveyReport({ useful: 'Yes', fair: null, better: ' ', email: '' }, FAIR);
    assert.equal(report.details, 'Was Ask useful? Yes');
    assert.equal(shown, 'Was Ask useful? Yes\nYour email: none\nAbout your computer or backup: nothing');
  });

  test("the price is openextract.app's, or today's when it hasn't said", () => {
    assert.equal(fairQuestion(null), FAIR);
    assert.equal(fairQuestion(standingOf({ price: '$19', key_questions: 20 })), 'Does $19 for 20 more questions seem fair?');
  });

  test('openextract.app takes it as it is, under a title that says Ask', () => {
    const { report } = surveyReport({ useful: 'No', fair: 'No', better: 'It missed my voicemails.', email: 'pat@example.com' }, FAIR);
    const { followUp, ...sent } = report;
    const checked = site.validateReport({ ...sent, token: 'a'.repeat(48) });
    assert.equal(checked.error, undefined);
    assert.equal(site.issueTitle(checked.report), '[Feedback] The app in general: Was Ask useful? No');
    assert.deepEqual(site.issueLabels(checked.report), ['feedback', 'ui', 'has-email']);
    assert.match(site.issueBody(checked.report), /### Diagnostics\n\nNone\n/);
  });
});

describe('sending it (electron/feedbackReports.ts)', () => {
  const input = { kind: 'other', area: 'general', details: 'Was Ask useful? Yes', diagnostics: 'None', email: '', token: 'a'.repeat(48), followUp: false };
  function reportsWith(answer) {
    const data = {};
    const sent = [];
    const store = { get: (k, d) => data[k] ?? d, set: (k, v) => { data[k] = v; } };
    const { FeedbackReports } = loadTs('electron/feedbackReports.ts');
    const reports = new FeedbackReports(store, async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return answer();
    }, '0.28.0', 'http://127.0.0.1:1');
    return { reports, data, sent };
  }

  test("goes the feedback form's way with only what it was given, and is never checked on afterwards", async () => {
    const { reports, data, sent } = reportsWith(() => ({ ok: true, status: 200, json: async () => ({ number: 12, reference: 'OE-12', knownFixes: [] }) }));
    assert.deepEqual(await reports.send(input), { ok: true, reference: 'OE-12', knownFixes: [] });
    const { followUp, email, ...rest } = input;
    assert.deepEqual(sent, [{ url: 'http://127.0.0.1:1/api/feedback', body: rest }]);
    assert.equal(data.feedbackReports, undefined);
    assert.equal(await reports.checkIfDue(Date.now() + 90 * 24 * 3600_000), false);
    assert.equal(sent.length, 1, 'nothing more is ever sent about it');
    // A report from the form still is
    await reports.send({ ...input, followUp: undefined });
    assert.equal(data.feedbackReports.length, 1);
  });

  test("what it says when it can't go fits the card, which has no Copy or GitHub button", async () => {
    const offline = await reportsWith(() => { throw new TypeError('fetch failed'); }).reports.send(input);
    const down = await reportsWith(() => ({ ok: false, status: 502, json: async () => ({}) })).reports.send(input);
    for (const said of [offline.error, down.error]) {
      assert.match(said, /try again/);
      assert.doesNotMatch(said, /copy|GitHub|thanks|report/i);
    }
  });
});

/** The card on its own, with `results` as what each send answers in turn (then success). */
async function openCard(t, { saved = '', results = [] } = {}) {
  const sent = [];
  const ended = [];
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  bridge.api.feedback = {
    savedEmail: async () => saved,
    send: async report => {
      sent.push(report);
      return results.shift() ?? { ok: true, reference: 'OE-1', knownFixes: [] };
    },
  };
  const render = mount(component('src/components/ask/SurveyCard.tsx'), { fairWords: FAIR, onEnd: how => ended.push(how) });
  render();
  await settle();
  const c = {
    sent, ended, out: render(),
    get html() { return html(c.out); },
    choice: name => find(c.out, el => el.props?.name === name && el.props.onPick),
    pick(name, v) { c.choice(name).props.onPick(v); render(); c.out = render(); },
    type(id, value) { find(c.out, el => el.props?.id === id).props.onChange({ target: { value } }); c.out = render(); },
    button: label => find(c.out, el => el.type === 'button' && (textOf(el) === label || el.props['aria-label'] === label)),
    async click(label) {
      const b = c.button(label);
      assert.ok(b, `no "${label}" button`);
      assert.ok(!b.props.disabled, `"${label}" is disabled`);
      b.props.onClick();
      await settle();
      c.out = render();
    },
  };
  return c;
}

describe('the card', () => {
  test('starts as one question; answering it opens the rest and sends nothing', async t => {
    const c = await openCard(t);
    assert.match(c.html, /Was Ask useful\?/);
    assert.match(c.html, /Nothing is sent until you click Send/);
    assert.equal(c.button('Send to Charles'), undefined);
    assert.doesNotMatch(c.html, /textarea/);
    c.pick('ask-useful', 'Somewhat');
    assert.match(c.html, /What would make it better\?/);
    assert.match(c.html, /Does \$29 for 30 more questions seem fair\?/);
    assert.match(c.html, /Your questions, Claude's answers and what's in your backup are never sent with it/);
    assert.equal(c.sent.length, 0);
    assert.deepEqual(c.ended, []);
  });

  test('sends exactly what it shows, once, and ends for good', async t => {
    const c = await openCard(t);
    c.pick('ask-useful', 'Yes');
    c.pick('ask-fair', 'Not sure');
    c.type('ask-better', 'Show more photos');
    c.type('ask-email', 'pat@example.com');
    const shown = textOf(find(c.out, el => el.props?.['data-ask-survey-text']));
    await c.click('Send to Charles');
    assert.equal(c.sent.length, 1);
    const { token, ...report } = c.sent[0];
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.deepEqual(Object.keys(report).sort(), ['area', 'details', 'diagnostics', 'email', 'followUp', 'kind']);
    assert.equal(shown, `${report.details}\nYour email: ${report.email}\nAbout your computer or backup: nothing`);
    assert.deepEqual(c.ended, ['sent']);
    assert.match(c.html, /Thank you\. Charles has your answers, and may write back\./);
  });

  test('only the first question is needed; the email is filled in as the feedback form does', async t => {
    const plain = await openCard(t);
    plain.pick('ask-useful', 'No');
    await plain.click('Send to Charles');
    assert.equal(plain.sent[0].email, '');
    assert.doesNotMatch(plain.html, /write back/);
    const known = await openCard(t, { saved: 'pat@example.com' });
    known.pick('ask-useful', 'No');
    assert.match(known.html, /Your email: pat@example\.com/);
  });

  test("an address with a mistake in it can't be sent", async t => {
    const c = await openCard(t);
    c.pick('ask-useful', 'Yes');
    c.type('ask-email', 'pat@example');
    assert.equal(c.button('Send to Charles').props.disabled, true);
    assert.match(c.html, /needs to be a full address/);
    c.type('ask-email', '');
    assert.equal(c.button('Send to Charles').props.disabled, false);
  });

  test("a send that fails keeps what was written, says so, and can be tried again without sending twice", async t => {
    const c = await openCard(t, { results: [{ ok: false, error: "Couldn't reach openextract.app." }] });
    c.pick('ask-useful', 'Yes');
    c.type('ask-better', 'Quicker');
    await c.click('Send to Charles');
    assert.deepEqual(c.ended, [], "not over: it hasn't been sent");
    assert.match(c.html, /Couldn't reach openextract\.app\./);
    assert.match(c.html, /Quicker/);
    await c.click('Try again');
    assert.equal(c.sent[0].token, c.sent[1].token);
    assert.deepEqual(c.ended, ['sent']);
  });

  test('closing it ends it and sends nothing', async t => {
    const c = await openCard(t);
    await c.click("Close, and don't ask again");
    assert.deepEqual(c.ended, ['dismissed']);
    assert.equal(c.sent.length, 0);
  });
});

/** The panel, with a stand-in for electron/ask.ts. */
async function openPanel(t, { intro = {}, standing = standingOf({ free: { left: 1, of: 3 }, next: 'free', why: null, message: null }), after = standing } = {}) {
  const calls = [];
  let emit = null;
  const bridge = fakeBridge({ openExternal: () => {} });
  bridge.api.feedback = { savedEmail: async () => '', send: async () => ({ ok: true, reference: 'OE-1', knownFixes: [] }) };
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { body: { classList: { add() {}, remove() {} } } };
  t.after(() => {
    bridge.restore();
    if (hadDocument) Object.defineProperty(globalThis, 'document', hadDocument);
    else delete globalThis.document;
  });
  const api = {
    intro: async () => ({ model: 'claude-opus-5-5', suggestions: [{ id: 'nicest', text: 'Nicest things?', featured: true }, { id: 'most', text: 'Who most?', featured: true }], noticeRead: true, survey: false, ...intro }),
    start: async () => ({ id: 'c1', model: 'claude-opus-5-5', suggestions: [], phone: 'JN35-Q4HN', standing, noticeRead: true }),
    send: async (id, text) => { calls.push(['send', text]); },
    standing: async () => after,
    endSurvey: async how => { calls.push(['endSurvey', how]); },
    cancel: async () => {}, stop: async () => {}, readNotice: async () => {},
    onEvent: cb => { emit = cb; return () => {}; },
  };
  const render = mount(component('src/components/ask/AskPanel.tsx'), { api, udid: 'u', deviceName: "Maren's iPhone", quiet: true, onClose() {} });
  const p = {
    calls, out: null,
    async draw() { for (let i = 0; i < 3; i++) { render(); await settle(); } p.out = render(); },
    async event(e) { emit('c1', e); await p.draw(); },
    async ask(text) {
      find(p.out, el => el.type === 'textarea').props.onChange({ target: { value: text } });
      p.out = render();
      find(p.out, el => el.type === 'form').props.onSubmit({ preventDefault() {} });
      await p.draw();
    },
    survey: () => find(p.out, el => el.props?.onEnd),
    get html() { return html(p.out); },
  };
  await p.draw();
  return p;
}
const DONE = { type: 'done', seconds: 2, tools: 1, isError: false };

describe('the card in the panel', () => {
  test('after the third answer, when it was the last free one: the answer, then the key, then the card', async t => {
    const p = await openPanel(t, { after: standingOf() });
    await p.ask('Who came to the party?');
    assert.equal(p.survey(), undefined);
    await p.event({ type: 'standing', standing: standingOf({ next: 'free', why: null, message: null }) });
    await p.event({ type: 'text', text: 'Theo and Karin came.' });
    await p.event(DONE);
    await p.event({ type: 'survey' });
    const at = what => {
      const i = p.html.indexOf(what);
      assert.ok(i >= 0, `no ${what}`);
      return i;
    };
    const order = [at('Theo and Karin came.'), at('Buy a key: $29 for 30 questions'), at('I have a key'), at('data-ask-survey="asked"')];
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });

  test('with questions left, it stays out of the way of the next one, and closing it is for good', async t => {
    const p = await openPanel(t);
    await p.ask('One?');
    await p.event({ type: 'text', text: 'An answer.' });
    await p.event(DONE);
    await p.event({ type: 'survey' });
    assert.ok(p.survey());
    assert.ok(p.html.indexOf('Ask another') < p.html.indexOf('data-ask-survey'));
    await p.ask('Another?');
    assert.deepEqual(p.calls, [['send', 'One?'], ['send', 'Another?']], "the card doesn't stop a question");
    const wrapper = () => find(p.out, el => el.type === 'div' && el.props.children?.props?.onEnd);
    assert.equal(wrapper().props.hidden, true, 'hidden while the answer is written');
    await p.event(DONE);
    assert.equal(wrapper().props.hidden, false);
    p.survey().props.onEnd('dismissed');
    await p.draw();
    assert.equal(p.survey(), undefined);
    assert.deepEqual(p.calls.at(-1), ['endSurvey', 'dismissed']);
  });

  test('sent: the thanks stay until the next question', async t => {
    const p = await openPanel(t);
    await p.ask('One?');
    await p.event(DONE);
    await p.event({ type: 'survey' });
    p.survey().props.onEnd('sent');
    await p.draw();
    assert.ok(p.survey(), 'the card says thanks');
    assert.deepEqual(p.calls.at(-1), ['endSurvey', 'sent']);
    await p.ask('Two?');
    await p.event(DONE);
    assert.equal(p.survey(), undefined);
  });

  test('neither sent nor closed last time, it waits in the panel; otherwise it never shows', async t => {
    const waiting = await openPanel(t, { intro: { survey: true } });
    assert.ok(waiting.survey());
    assert.deepEqual(waiting.calls, [], 'showing it starts nothing');
    assert.equal((await openPanel(t)).survey(), undefined);
  });

  test("only Ask's panel has the card, and only a build with Ask shows the panel", () => {
    const users = [];
    const walk = dir => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name) && /import .*(SurveyCard|AskPanel)'/.test(fs.readFileSync(full, 'utf8'))) users.push(path.basename(full));
      }
    };
    walk(path.join(root, 'src'));
    assert.deepEqual(users.sort(), ['AskPanel.tsx', 'ExploreLayout.tsx']);
    assert.match(fs.readFileSync(path.join(root, 'src/components/explore/ExploreLayout.tsx'), 'utf8'),
      /\{askOpen && canAsk && ask && \(\s*<AskPanel/);
  });
});

describe('free questions closed for everyone (why "free_closed")', () => {
  const closed = standingOf({ free: { left: 3, of: 3 }, why: 'free_closed', message: 'The free questions for this first round have all been used. A key for this iPhone ($29) gives 30 questions.' });

  test("the panel opens to openextract.app's message with the key to buy or enter, and offers no question it can't ask", async t => {
    const p = await openPanel(t, { standing: closed });
    await p.ask('Who came to the party?');
    await p.event({ type: 'limit', message: closed.message, standing: closed });
    assert.match(p.html, /free questions for this first round have all been used/);
    assert.equal(p.html.match(/data-ask-limit/g).length, 1, 'said once');
    assert.match(p.html, /Buy a key: \$29 for 30 questions/);
    assert.match(p.html, /I have a key/);
    assert.doesNotMatch(p.html, /Ask another/);
    assert.match(p.html, /No free questions left/);
    assert.doesNotMatch(p.html, /3 of 3/, "this computer's own count isn't offered");
    assert.equal(find(p.out, el => el.type === 'textarea').props.value, 'Who came to the party?', 'the question waits in the box for a key');
  });

  test('a key still counts first', () => {
    const { leftWords } = loadTs('src/lib/ask.ts');
    assert.equal(leftWords(closed), 'No free questions left');
    assert.equal(leftWords({ ...closed, next: 'key', keys: [{ id: 'a', left: 12, of: 30 }] }), '12 questions left on your key');
  });
});
