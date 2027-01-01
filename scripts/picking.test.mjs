// Tests for the circles that pick single things to save (src/hooks/usePicks.ts, components/shared/PickCircle.tsx)
// and for the keyboard in the lists that have them (src/hooks/useItemKeys.ts and focus.ts): one stop for Tab, at one
// item's circle and buttons, and the arrows go along the circles. On a stand-in page (test-helpers/fake-page.mjs);
// the real one is scripts/e2e/suites/keyboard.mjs. What each screen does with its picks is in that screen's tests.
// Run with: node --test scripts/picking.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakePage } from './test-helpers/fake-page.mjs';
import { hooksRuntime } from './test-helpers/hooks-runtime.mjs';
import { loadTs } from './test-helpers/load-ts.mjs';

// ── What's picked ────────────────────────────────────────────────────────────

/** usePicks for a list that can change. */
function picks(t, order = ['a', 'b', 'c', 'd', 'e']) {
  const page = fakePage(t), { R, mount } = hooksRuntime();
  const focus = loadTs('src/lib/focus.ts');
  const { usePicks } = loadTs('src/hooks/usePicks.ts', { stubs: { react: R, '../lib/focus': focus } });
  const s = { page, focus, list: 'one', order };
  const render = mount(() => usePicks(s.list, () => s.order), {});
  s.now = () => { render(); return render(); };
  s.is = () => [...s.now().picked].join('');
  s.pick = (id, shift = false) => s.now().pick(id, shift);
  return s;
}

test('a circle picks one and lets go of it again; with Shift, every one from the last one clicked', t => {
  const s = picks(t);
  s.pick('b');
  s.pick('d', true);
  assert.equal(s.is(), 'bcd');
  s.pick('c');
  assert.equal(s.is(), 'bd');
  s.pick('a', true);
  assert.equal(s.is().split('').sort().join(''), 'abcd', 'from c, clicked last');
  const { pick } = s.now();
  assert.equal(s.now().pick, pick, 'the same function, so that a list of thousands is not drawn again for one tick');
});

test('what a search hides stays picked, and another list has none', t => {
  const s = picks(t);
  s.pick('a');
  s.order = ['d', 'e'];
  s.pick('e');
  assert.equal(s.is(), 'ae');
  s.list = 'two';
  const { picked, selecting } = s.now();
  assert.deepEqual([picked.size, selecting], [0, false]);
  s.list = 'one';
  assert.equal(s.is(), '', 'nor does the first one again');
  s.pick('e', true);
  assert.equal(s.is(), 'e', 'and Shift starts from nowhere');
});

test('Escape lets go of them, but not in the search box, nor in a window on top', t => {
  const s = picks(t), escape = target => s.page.tell('keydown', { key: 'Escape', target });
  s.pick('a');
  escape(s.page.el('input'));
  assert.equal(s.is(), 'a', 'there it empties the box');
  const close = s.focus.openOnTop(s.page.body.add(s.page.el('div', { tabindex: -1 })), []);
  escape(s.page.body);
  assert.equal(s.is(), 'a');
  close();
  escape(s.page.body);
  assert.equal(s.is(), '');
});

test('the circle says what it picks and whether it is picked, and its click is not the item\'s', () => {
  const { default: PickCircle } = loadTs('src/components/shared/PickCircle.tsx');
  const picked = [], circle = on => ({ name: 'Ana Prado', on, onPick: shift => picked.push(shift) });
  assert.match(renderToStaticMarkup(createElement(PickCircle, circle(false))), /aria-label="Select Ana Prado" aria-pressed="false"/);
  assert.match(renderToStaticMarkup(createElement(PickCircle, circle(true))), /aria-pressed="true"/);
  let stopped = 0;
  PickCircle(circle(false)).props.onClick({ shiftKey: true, stopPropagation() { stopped++; } });
  assert.deepEqual([picked, stopped], [[true], 1]);
});

// ── The keyboard ─────────────────────────────────────────────────────────────

/** A list of items 50 high with a circle and a name each, `columns` beside each other, ten rows of which are in sight, between two buttons. */
function screen(t, { count = 100, columns = 1, without = [], open } = {}) {
  const page = fakePage(t), { el } = page, { R, mount } = hooksRuntime();
  const focus = loadTs('src/lib/focus.ts');
  const { useItemKeys } = loadTs('src/hooks/useItemKeys.ts', { stubs: { react: R, '../lib/focus': focus } });
  focus.watchFocus();
  const list = el('div', { height: 500, tabindex: 0 }), before = el('button', { n: 'before' }), after = el('button', { n: 'after' });
  page.body.add(el('div', {}, before, list, after));
  let down = 0;
  const box = (top, left, high) => ({ top, left, bottom: top + high });
  list.getBoundingClientRect = () => box(0, 0, 500);
  const items = Array.from({ length: count }, (_, i) => {
    const name = el('button', { n: i }), parts = without.includes(i) ? [name] : [el('button', { 'data-pick': '', n: `o${i}` }), name];
    const item = list.add(el('div', { 'data-list-item': '', height: 50 }, ...parts));
    item.dataset.listItem = i === open ? 'open' : '';
    item.getBoundingClientRect = () => box(Math.floor(i / columns) * 50 - down, (i % columns) * 200, 50);
    return item;
  });
  let keys;
  const render = mount(() => { keys = useItemKeys({ current: list }, columns > 1); }, {});
  render();
  const at = () => page.document.activeElement;
  const move = to => { page.document.activeElement = page.body; to?.focus(); if (to && list.contains(to)) keys.onFocus(); };
  const s = {
    page, list, items, before, after, render, move, n: () => at().attrs.n,
    scroll(to) { down = to; },
    tab(back) {
      const e = { key: 'Tab', shiftKey: !!back, target: at() };
      page.press('Tab', { shiftKey: !!back });
      if (list.contains(at())) keys.onKeyDown(e);
      const stops = focus.tabStops(page.body), all = page.body.within(), from = all.indexOf(at());
      move(back ? stops.filter(x => all.indexOf(x) < from).at(-1) : stops.find(x => all.indexOf(x) > from));
      return s.n();
    },
    key(key, more = {}) {
      const e = { key, target: at(), shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...more, prevented: false, preventDefault() { e.prevented = true; } };
      keys.onKeyDown(e);
      keys.onFocus();
      return e.prevented && s.n();
    },
    stops: () => focus.tabStops(list).map(x => x.attrs.n),
  };
  return s;
}

test('Tab stops at one circle and its name, and goes on past a hundred others', t => {
  const s = screen(t);
  s.move(s.list);
  assert.deepEqual([s.tab(), s.tab(), s.tab()], ['o0', 0, 'after']);
  assert.deepEqual([s.tab(true), s.tab(true)], [0, 'o0']);
});

test('the arrows, the page keys, Home and End go from circle to circle, so that every one can be reached', t => {
  const s = screen(t);
  s.move(s.items[3].children[0]);
  const goes = [['ArrowDown', 'o4'], ['ArrowUp', 'o3'], ['PageDown', 'o11'], ['PageUp', 'o3'], ['End', 'o99'], ['ArrowDown', 'o99'], ['Home', 'o0'], ['ArrowUp', 'o0']];
  for (const [key, to] of goes) {
    assert.equal(s.key(key), to, key);
    assert.ok(s.page.inView.contains(s.page.document.activeElement), `${key}: it can be seen`);
  }
  for (let i = 1; i < 100; i++) assert.equal(s.key('ArrowDown'), `o${i}`);
  assert.deepEqual(s.stops(), ['o99', 99], 'and Tab goes on from there');
  // From a name to a name. Left and Right are for a player in a list, and for the browser
  s.move(s.items[3].children[1]);
  assert.equal(s.key('ArrowDown'), 4);
  assert.equal(s.key('ArrowDown', { metaKey: true }), 99);
  for (const [key, more] of [['ArrowLeft'], ['ArrowRight'], ['Enter'], [' '], ['ArrowUp', { altKey: true }], ['ArrowUp', { shiftKey: true }]]) assert.equal(s.key(key, more), false, key);
});

test('past a recording that has no circle the arrows are back on the circles', t => {
  const s = screen(t, { count: 6, without: [2, 3] });
  s.move(s.items[1].children[0]);
  assert.deepEqual([s.key('ArrowDown'), s.key('ArrowDown'), s.key('ArrowDown'), s.key('ArrowUp')], [2, 3, 'o4', 3]);
  s.move(s.items[2].children[0]);
  s.key('ArrowUp');
  s.move(s.items[1].children[1]);
  assert.equal(s.key('ArrowUp'), 0, 'from a name, to a name');
});

test('in a grid they go beside each other too, and up and down in the same column', t => {
  const s = screen(t, { count: 29, columns: 3 });
  s.move(s.items[1].children[0]);
  assert.deepEqual(['ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowUp', 'ArrowLeft'].map(k => s.key(k)), ['o4', 'o5', 'o6', 'o3', 'o0', 'o0']);
  s.move(s.items[2].children[0]);
  assert.equal(s.key('PageDown'), 'o26');
  assert.equal(s.key('ArrowDown'), 'o28', 'the last row has no third: the one nearest');
  assert.equal(s.key('ArrowDown'), 'o28');
});

test('Tab gets into the list at the one that is open, where the person was, or what they scrolled to', t => {
  const s = screen(t, { open: 40 });
  assert.deepEqual(s.stops(), ['o40', 40]);
  s.move(s.items[7].children[0]);
  s.move(s.before);
  s.render();
  assert.deepEqual(s.stops(), ['o7', 7]);
  s.move(s.list);
  s.scroll(1020);
  assert.equal(s.tab(), 'o21', 'Page Down on the list itself: the first that is whole');
  s.move(s.list);
  assert.equal(s.tab(), 'o21');
  s.items[21].remove();
  s.move(s.before);
  s.render();
  assert.deepEqual(s.stops(), ['o40', 40], 'gone: as at first');
});

test('with a mouse nothing is different: after a click the arrows scroll the list', t => {
  const s = screen(t);
  s.page.tell('pointerdown', {});
  s.move(s.items[3].children[0]);
  for (const key of ['ArrowDown', 'PageDown', 'End']) assert.equal(s.key(key), false, key);
  s.tab(true);
  s.tab();
  assert.equal(s.key('ArrowDown'), 'o4', 'until they use Tab');
});

test('ten thousand recordings: a tick among them, and a stretch from end to end, take no time to work out', t => {
  const order = Array.from({ length: 10_000 }, (_, i) => String(i)), s = picks(t, order);
  const from = performance.now();
  s.pick('0');
  s.pick('9999', true);
  for (let i = 0; i < 50; i++) s.pick(String(i * 7));
  assert.equal(s.now().picked.size, 9_950);
  const ms = performance.now() - from;
  assert.ok(ms < 1_000, `52 ticks took ${Math.round(ms)} ms`);
});
