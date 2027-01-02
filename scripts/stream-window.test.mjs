// Tests for which cards of the Timeline's and People's stream are drawn (src/lib/streamWindow.ts), and
// for EventStream's first render: a handful of cards however long the stream is, with the space for the
// rest and their places told to screen readers. How it scrolls is tested in the real app
// (scripts/e2e/suites/stream.mjs).
// Run with: node --test scripts/stream-window.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hooksRuntime } from './test-helpers/hooks-runtime.mjs';
import { loadTs } from './test-helpers/load-ts.mjs';

const { streamDays } = loadTs('src/lib/eventStream.ts');
const {
  CARD_GAP, EVENTS, MESSAGES, TALLEST, FIRST_HEIGHTS, cardShape, cardStarts, cardAt, cardsAround, runsWith, drawnDays, spaceScale,
} = loadTs('src/lib/streamWindow.ts');

const HEADING = 44, CARD = 88;
const heights = { heading: HEADING, cards: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [i, CARD])) };
const at = (day, h = 12) => new Date(2026, 0, 400 - day, h).toISOString();
/** Calls, `perDay[0]` on the newest day and so on. */
const calls = perDay => perDay.flatMap((n, day) => Array.from({ length: n }, (_, i) => (
  { id: `call:${day}-${i}`, type: 'call', timestamp: at(day, 23 - (i % 20)), contactName: 'Ana', contactIdentifier: '+15035550123', call: { direction: 'incoming', status: 'answered', duration: 60, app: 'Phone' } })));
const stream = perDay => { const entries = calls(perDay); const days = streamDays(entries); return { entries, days, starts: cardStarts(entries, days, heights, EVENTS) }; };

/** What the page would be: every drawn thing one under the other, as EventStream lays it out. */
function page({ days, after }) {
  const cards = new Map(), headings = new Map();
  let y = 0;
  for (const d of days) {
    y += d.before;
    headings.set(d.day.key, y);
    y += HEADING;
    for (const run of d.runs) {
      y += run.before;
      for (let i = run.from; i < run.to; i++) { cards.set(i, y); y += CARD + CARD_GAP; }
    }
    y += d.after - CARD_GAP; // the section's own overlap
  }
  return { cards, headings, tall: y + after };
}

test('what is drawn is where it would be with every card drawn, whichever cards those are', () => {
  const s = stream([3, 1, 40, 1, 1, 12, 200, 2, 5]);
  const n = s.entries.length;
  const whole = page(drawnDays(s.days, s.starts, [[0, n]], HEADING));
  assert.equal(whole.cards.size, n);
  for (const runs of [[[0, 5]], [[2, 3]], [[3, 4]], [[4, 44]], [[60, 100]], [[250, n]], [[n - 1, n]], [[1, 2], [100, 140]], [[100, 140], [260, 261]], [[60, 70], [90, 91]], [[0, 1], [n - 1, n]]]) {
    const part = page(drawnDays(s.days, s.starts, runs, HEADING));
    assert.deepEqual([...part.cards.keys()], runs.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i)), JSON.stringify(runs));
    for (const [i, y] of part.cards) assert.equal(y, whole.cards.get(i), `card ${i} with ${JSON.stringify(runs)}`);
    for (const [key, y] of part.headings) assert.equal(y, whole.headings.get(key));
    assert.equal(part.tall, whole.tall, JSON.stringify(runs));
  }
});

test('the cards around one are those in the pane and as far again each way as asked', () => {
  const { starts, entries } = stream(Array(100).fill(10));
  const n = entries.length;
  for (const top of [0, 1, 37, 500, n - 1]) {
    const [from, to] = cardsAround(starts, top, 600, 1500);
    assert.ok(from <= top && to > top);
    assert.ok(from === 0 || starts[from] <= starts[top] - 1500 + CARD + HEADING, `above ${top}`);
    assert.ok(to === n || starts[to] >= starts[top] + 600 + 1500, `below ${top}`);
    assert.ok(to - from < 50, `${to - from} cards around ${top}`);
  }
  assert.deepEqual(cardsAround(new Float64Array(1), 0, 600, 1500), [0, 0]);
  assert.deepEqual(cardsAround(starts, n + 50, 600, 1500)[1], n, 'a shorter list than before');
});

test('cardAt finds the card at a height, and the first or last beyond the ends', () => {
  const { starts, entries } = stream([2, 3]);
  assert.equal(cardAt(starts, -100), 0);
  for (let i = 0; i < entries.length; i++) {
    assert.equal(cardAt(starts, starts[i]), i);
    assert.equal(cardAt(starts, starts[i + 1] - 1), i);
  }
  assert.equal(cardAt(starts, 1e9), entries.length - 1);
});

test('the card pressed last stays drawn, on its own or with the selection down to it', () => {
  assert.deepEqual(runsWith([10, 20], -1), [[10, 20]]);
  assert.deepEqual(runsWith([10, 20], 12), [[10, 20]]);
  assert.deepEqual(runsWith([10, 20], 3), [[3, 4], [10, 20]]);
  assert.deepEqual(runsWith([10, 20], 40), [[10, 20], [40, 41]]);
  assert.deepEqual(runsWith([10, 20], 9), [[9, 20]]);
  assert.deepEqual(runsWith([10, 20], 20), [[10, 21]]);
  assert.deepEqual(runsWith([10, 20], 3, true), [[3, 20]]);
  assert.deepEqual(runsWith([10, 20], 40, true), [[10, 41]]);
});

test('a stream too tall for a page has its empty space shortened to fit, and nothing else', () => {
  const s = stream(Array(9000).fill(12)); // 108,000 events
  const n = s.entries.length;
  const scale = spaceScale(s.starts);
  assert.ok(s.starts[n] > TALLEST && scale < 1);
  assert.equal(spaceScale(stream([5, 5]).starts), 1);
  for (const top of [0, 50_000, n - 1]) {
    const run = cardsAround(s.starts, top, 600, 1500);
    const drawn = page(drawnDays(s.days, s.starts, [run], HEADING, scale));
    assert.ok(drawn.tall <= TALLEST + 5000, `${drawn.tall} tall`);
    const ys = [...drawn.cards.values()];
    assert.ok(ys.slice(1).every((y, i) => y - ys[i] >= CARD), 'cards are full size');
  }
});

test('100,000 events are laid out in no time', () => {
  const entries = calls(Array(9000).fill(12));
  const once = () => {
    const t0 = performance.now();
    const days = streamDays(entries);
    const starts = cardStarts(entries, days, FIRST_HEIGHTS, EVENTS);
    drawnDays(days, starts, [cardsAround(starts, 90_000, 600, 1500)], HEADING, spaceScale(starts));
    return performance.now() - t0;
  };
  const ms = Math.min(once(), once(), once()); // the quickest: a computer busy with other tests is slow at anything
  // About 200 on a laptop and 1,600 on GitHub's Windows. Gone through once for each event, it would be minutes
  assert.ok(ms < 6000, `${Math.round(ms)} ms`);
});

test('cards with files, a transcript or a preview are a shape of their own', () => {
  const [call] = calls([1]);
  assert.notEqual(cardShape(call), cardShape({ ...call, contactIdentifier: null }));
  const text = { id: 'message:1', type: 'message', message: { text: 'hi' } };
  assert.notEqual(cardShape(text), cardShape({ ...text, message: { text: 'hi', attachments: [{}] } }));
  assert.equal(cardShape(text), cardShape({ ...text, message: { text: 'something longer', attachments: [] } }));
  assert.notEqual(cardShape(text), cardShape({ id: 'whatsapp:1', type: 'whatsapp', whatsapp: { text: 'hi' } }));
});

test('EventStream draws a few cards of a long stream, and says where each is in its day', (t) => {
  // The first render, as text: what runs after it (measuring, scrolling) needs a page
  const EventStream = loadTs('src/components/timeline/EventStream.tsx', {
    stubs: { react: { ...React, useLayoutEffect: () => {} }, 'benz-amr-recorder': {} },
  }).default;
  const { window: had } = globalThis;
  globalThis.window = { innerHeight: 800 };
  t.after(() => { globalThis.window = had; });
  const entries = calls([3, 5000]);
  const draw = more => renderToStaticMarkup(React.createElement(EventStream, { entries, resetKey: '', udid: 'u', variant: 'timeline', ...more }));
  const html = draw();
  const drawn = [...html.matchAll(/data-entry-id="([^"]+)"/g)].map(m => m[1]);
  assert.ok(drawn.length > 10 && drawn.length < 50, `${drawn.length} cards drawn`);
  assert.deepEqual(drawn, entries.slice(0, drawn.length).map(e => e.id), 'the newest, in order');
  assert.deepEqual([...html.matchAll(/aria-posinset="(\d+)" aria-setsize="(\d+)"/g)].slice(0, 5).map(m => `${m[1]}/${m[2]}`), ['1/3', '2/3', '3/3', '1/5000', '2/5000']);
  assert.match(html, />5,000 events</, "a heading counts its whole day");
  assert.match(html, /That&#x27;s all 5,003 events/);
  assert.match(draw({ loading: true }), /Still reading the backup…/);
  // Blank space the browser mustn't hold on to, as tall as the cards it stands for
  const space = [...html.matchAll(/data-space="true" style="height:([\d.]+)px;overflow-anchor:none"/g)].map(m => Number(m[1]));
  assert.ok(space.length === 1 && space[0] > 4900 * CARD, String(space));
});

// ── A chat's messages (ChatThread.tsx) ──

const said = (id, day, text, attachments) => ({ message_id: id, date: at(-day), text, ...(attachments ? { attachments } : {}) });

test('a chat is in days as its date pills are: one each, in order, whatever a message is stamped with', () => {
  const messages = [said(1, 1, 'a'), said(2, 1, 'b'), said(3, 2, 'c'), said(4, 1, 'sent late'), said(5, 3, 'd')];
  const days = MESSAGES.days(messages);
  assert.deepEqual(days.map(d => [d.start, d.end]), [[0, 2], [2, 4], [4, 5]]);
  assert.equal(new Set(days.map(d => d.key)).size, 3);
});

test('until a message is measured, its words and files say about how tall it is', () => {
  const tall = (text, width = 800, files) => MESSAGES.guess(said(1, 1, text, files), width);
  assert.equal(tall('ok'), 62);
  assert.equal(tall('one\ntwo\nthree'), 102);
  assert.ok(tall('word '.repeat(100)) > tall('word '.repeat(20)));
  assert.ok(tall('word '.repeat(100), 400) > tall('word '.repeat(100), 1200), 'more lines in a narrower window');
  assert.ok(tall(null, 800, [{ mime_type: 'image/jpeg' }]) > 200);
  assert.ok(tall('x', 100) > 0); // no narrower than it takes
});

test('once measured, a message is as tall as it was, and the others are guessed', () => {
  const messages = [said(1, 1, 'a'), said(2, 1, 'b'), said(3, 1, 'c')];
  const starts = cardStarts(messages, MESSAGES.days(messages), { heading: 40, cards: { 2: 300 } }, MESSAGES);
  assert.deepEqual([...starts], [0, 102, 402, 464]);
});

test('a chat opens at its newest message: only the last ones are drawn, with the space for the rest above', t => {
  const { window: had } = globalThis;
  globalThis.window = { innerHeight: 800 };
  t.after(() => { globalThis.window = had; });
  const { default: ChatThread } = loadTs('src/components/explore/ChatThread.tsx');
  const messages = Array.from({ length: 5000 }, (_, i) => ({ ...said(i + 1, Math.floor(i / 50), `message ${i + 1}`), message_type: 'text', is_from_me: i % 2 === 0, sender: '', has_attachments: false, is_reaction: i % 10 === 0 }));
  const markup = renderToStaticMarkup(React.createElement(ChatThread, {
    messages, opened: { at: null }, label: 'Messages with Ana', hidden: false, current: null, hasOlder: true, hasNewer: false, onOlder() {}, onNewer() {}, stopped: false, onQuoteClick() {}, udid: 'u', query: '',
  }));
  const drawn = [...markup.matchAll(/data-row="(\d+)"/g)].map(m => Number(m[1]));
  assert.ok(drawn.length > 10 && drawn.length < 80, drawn.length);
  assert.equal(drawn.at(-1), 5000);
  assert.ok(drawn.every(id => (id - 1) % 10 !== 0), 'reactions take no room');
  assert.match(markup, /data-space="true" style="height:\d{5,}/);
  assert.match(markup, /data-more="older"/); // for the end-to-end tests: on screen, older ones just come
});

// Near the end it's among the messages drawn already, and the chat was still on its way to its end: it was
// shown, and then the end was. "12 of 12" stood over the last messages, with nothing marked.
test('a message a search asks for while the chat is still opening is where it stays, not the end', t => {
  const had = { window: globalThis.window, document: globalThis.document, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: { innerHeight: 800 }, document: { getSelection: () => null }, CSS: { escape: String } });
  t.after(() => Object.assign(globalThis, had));
  const { R, mount } = hooksRuntime();
  const { useStreamWindow, END } = loadTs('src/hooks/useStreamWindow.ts', { stubs: { react: R, 'react-dom': { flushSync: fn => fn() } } });
  const messages = Array.from({ length: 200 }, (_, i) => said(i + 1, 1, `message ${i + 1}`));
  const TALL = 60;
  const went = []; // every place the pane was sent to
  let hook;
  const card = id => ({ getBoundingClientRect: () => ({ top: id * TALL - pane.at, bottom: (id + 1) * TALL - pane.at, height: TALL }), getAttribute: () => String(id), scrollIntoView: () => { went.push(id); pane.at = id * TALL - 300; } });
  const pane = {
    at: 0, clientHeight: 600, clientWidth: 800, scrollHeight: 201 * TALL,
    get scrollTop() { return this.at; }, set scrollTop(y) { went.push(y === this.scrollHeight ? 'end' : y); this.at = Math.min(y, this.scrollHeight - 600); },
    getBoundingClientRect: () => ({ top: 0, bottom: 600 }), contains: () => true, addEventListener() {}, removeEventListener() {},
    drawn: () => hook.drawn.days.flatMap(d => d.runs.flatMap(r => messages.slice(r.from, r.to).map(m => m.message_id))),
    querySelector: of => (of === '[data-day-heading]' ? { getBoundingClientRect: () => ({ height: 40 }) } : pane.querySelectorAll().find(c => of.includes(`"${c.getAttribute()}"`)) ?? null),
    querySelectorAll: () => pane.drawn().map(card),
  };
  const render = mount(() => { hook = useStreamWindow(messages, 'chat', MESSAGES, END); hook.scrollRef.current = pane; });
  render(); // opens at its end; what was drawn has been measured, so it goes there once more
  assert.deepEqual(went, ['end']);
  assert.ok(hook.show('185'), 'a few messages up: drawn already');
  for (let i = 0; i < 4; i++) render();
  assert.equal(went.at(-1), 185, `went to ${went}`);
});
