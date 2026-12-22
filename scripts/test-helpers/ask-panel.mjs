// Ask's panel (src/components/ask/AskPanel.tsx) in node:test, with a stand-in for electron/ask.ts and no browser:
// for ask-survey.test.mjs and ask-who.test.mjs.
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './load-ts.mjs';
import { find, hooksRuntime, settle } from './hooks-runtime.mjs';

/** Nothing left on this computer, as openextract.app says it; `extra` changes that. */
export const standingOf = (extra = {}) => ({
  free: { left: 0, of: 3 }, keys: [], next: null, why: 'free_used',
  message: 'The 3 free questions on this computer have been used. A key for this iPhone ($29) gives 30 questions.',
  buy: 'https://www.openextract.app/ai/buy?phone=JN35-Q4HN', price: '$29', key_questions: 30, ...extra,
});
// One copy of the components for every test: loading the panel brings in the Timeline cards, which is slow
export const { mount, R } = hooksRuntime();
const loaded = new Map();
export const component = file => {
  if (!loaded.has(file)) loaded.set(file, loadTs(file, { stubs: { react: R, 'benz-amr-recorder': {} } }).default);
  return loaded.get(file);
};
export const html = el => renderToStaticMarkup(el).replaceAll('&#x27;', "'").replaceAll('&quot;', '"');

/** The panel, with a stand-in for electron/ask.ts. */
export async function openPanel(t, { intro = {}, start = {}, api: extra = {}, quiet = true, standing = standingOf({ free: { left: 1, of: 3 }, next: 'free', why: null, message: null }), after = standing } = {}) {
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
    start: async () => ({ id: 'c1', model: 'claude-opus-5-5', suggestions: [], phone: 'JN35-Q4HN', standing, noticeRead: true, ...start }),
    send: async (id, text) => { calls.push(['send', text]); },
    standing: async () => after,
    endSurvey: async how => { calls.push(['endSurvey', how]); },
    cancel: async () => {}, stop: async () => {}, readNotice: async () => {},
    onEvent: cb => { emit = cb; return () => {}; },
    ...extra,
  };
  const render = mount(component('src/components/ask/AskPanel.tsx'), { api, udid: 'u', deviceName: "Maren's iPhone", quiet, onClose() {} });
  const p = {
    calls, out: null, render,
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
