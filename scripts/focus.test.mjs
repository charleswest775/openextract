// Tests for where the app puts the keyboard's focus (src/lib/focus.ts, used by components/shared/Dialog.tsx
// and hooks/useScreenHeading.ts): inside a window on top of the screen and back again, and on a new screen's
// heading. On a stand-in page (test-helpers/fake-page.mjs); the real one is scripts/e2e/suites/keyboard.mjs.
// Run with: node --test scripts/focus.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakePage } from './test-helpers/fake-page.mjs';
import { hooksRuntime } from './test-helpers/hooks-runtime.mjs';
import { loadTs, root } from './test-helpers/load-ts.mjs';

const moment = () => new Promise(r => setTimeout(r, 0));

/** A screen with a button, and a window over it. */
function screen(t) {
  const page = fakePage(t), { el } = page;
  const focus = loadTs('src/lib/focus.ts');
  const opener = page.body.add(el('button'));
  const at = () => page.document.activeElement;
  /** Opens a window, as Dialog does: what had the focus is read first, then it's on the page. */
  const openWindow = (box, first) => {
    const back = focus.whatHasFocus();
    page.body.add(box);
    const closed = focus.openOnTop(box, back, first);
    return async () => { box.remove(); closed(); await moment(); };
  };
  return { page, el, focus, opener, at, openWindow };
}

test('Tab stops at what can be used, and at one of a set of radio buttons', (t) => {
  const { page, el, focus } = screen(t);
  const radio = (name, checked) => el('input', { type: 'radio', name, checked });
  const [pdf, web, one, many] = [radio('format'), radio('format', true), radio('files'), radio('files')];
  const [off, gone, unseen, text, link, skipped, day] = [el('button', { disabled: true }), el('button'), el('button', { invisible: true }),
    el('textarea'), el('a', { href: '#' }), el('button', { tabindex: -1 }), el('div', { tabindex: 0 })];
  gone.hidden = true;
  const box = page.body.add(el('div', {}, pdf, web, off, gone, unseen, text, el('p', {}, link), skipped, day, one, many));
  assert.deepEqual(focus.tabStops(box), [web, text, link, day, one], 'the radio button that is picked, or the first');
});

test('Tab goes round a window and never out to the screen behind it', (t) => {
  const { page, el, opener, at, openWindow } = screen(t);
  const after = el('button');
  const [close, other, save] = [el('button'), el('button'), el('button')];
  const box = el('div', { tabindex: -1 }, close, el('p', {}, other), save);
  opener.focus();
  openWindow(box);
  page.body.add(after);
  assert.equal(at(), box, 'the window has the focus as it opens');
  assert.equal(page.press('Tab'), false, 'its first button is the browser\'s own next stop');
  assert.equal(page.press('Tab', { shiftKey: true }), true);
  assert.equal(at(), save, 'back from the window itself is its last button, not the screen\'s');
  assert.equal(page.press('Tab'), true);
  assert.equal(at(), close, 'after the last, the first');
  assert.equal(page.press('Tab', { shiftKey: true }), true);
  assert.equal(at(), save, 'before the first, the last');
  other.focus();
  assert.equal(page.press('Tab'), false, 'between them, the browser does it');
  assert.equal(page.press('Tab', { shiftKey: true }), false);
  after.focus();
  page.press('Tab');
  assert.equal(at(), save, 'from behind it, it goes on where it was');
  assert.equal(page.press('a'), false, 'other keys are left alone');
});

test('a button that goes off once it is pressed: Tab goes on from there', (t) => {
  const { page, el, at, openWindow } = screen(t);
  const [close, clear, website] = [el('button'), el('button'), el('button')];
  openWindow(el('div', { tabindex: -1 }, close, clear, website));
  clear.focus();
  clear.attrs.disabled = true;
  page.document.activeElement = page.body;
  page.press('Tab');
  assert.equal(at(), website);
});

test('a window: the focus goes into it and back to what had it', async (t) => {
  const { el, opener, at, openWindow } = screen(t);
  const save = el('button');
  opener.focus();
  let close = openWindow(el('div', { tabindex: -1 }, save), save);
  assert.equal(at(), save, 'on what it starts on');
  await close();
  assert.equal(at(), opener);

  // A button that took it by itself (autoFocus) keeps it
  const { whatHasFocus, openOnTop } = loadTs('src/lib/focus.ts');
  const back = whatHasFocus(), own = el('button'), box = opener.parent.add(el('div', { tabindex: -1 }, own));
  own.focus();
  const closed = openOnTop(box, back);
  assert.equal(at(), own);
  box.remove();
  closed();
  // Something else has the focus by then: it's left there
  const next = opener.parent.add(el('button'));
  next.focus();
  await moment();
  assert.equal(at(), next);
});

test('a window over a window: Tab stays in the top one, and each gives the focus back', async (t) => {
  const { page, el, opener, at, openWindow } = screen(t);
  const [photo, close] = [el('button'), el('button')];
  opener.focus();
  const closeMessage = openWindow(el('div', { tabindex: -1 }, photo));
  photo.focus();
  const closeViewer = openWindow(el('div', { tabindex: -1 }, close), close);
  page.press('Tab');
  assert.equal(at(), close, 'the only button there is');
  await closeViewer();
  assert.equal(at(), photo);
  await closeMessage();
  assert.equal(at(), opener);
});

test('a window opened from one that closes gives the focus back to what opened the first', async (t) => {
  const { el, opener, at, openWindow, focus, page } = screen(t);
  const thanks = el('button'), settings = el('div', { tabindex: -1 }, thanks);
  opener.focus();
  const closeSettings = openWindow(settings);
  thanks.focus();
  // Both in one go, as React draws them: the new one is asked what has the focus while the old is still there
  const back = focus.whatHasFocus();
  const form = page.body.add(el('div', { tabindex: -1 }, el('button')));
  const closing = closeSettings();
  const closed = focus.openOnTop(form, back);
  await closing;
  assert.equal(at(), form, 'not taken from the new window');
  form.remove();
  closed();
  await moment();
  assert.equal(at(), opener);
});

test('what opened it is off while the save runs: it gets the focus once it is on again', async (t) => {
  const { page, el, opener, at, openWindow } = screen(t);
  opener.focus();
  const close = openWindow(el('div', { tabindex: -1 }));
  opener.attrs.disabled = true;
  await close();
  assert.equal(at(), page.body);
  page.changed();
  assert.equal(at(), page.body, 'still saving');
  opener.attrs.disabled = false;
  page.changed();
  assert.equal(at(), opener);
  page.body.add(el('button')).focus();
  page.changed();
  assert.notEqual(at(), opener, 'once');
});

test('what opened it went off, and lost the focus, before the window came up: it gets it back all the same', async (t) => {
  const { page, el, focus, opener, at, openWindow } = screen(t);
  focus.watchFocus();
  opener.focus();
  opener.attrs.disabled = true;
  page.document.activeElement = page.body;
  const close = openWindow(el('div', { tabindex: -1 }));
  opener.attrs.disabled = false;
  await close();
  assert.equal(at(), opener);
});

test('Escape is for the window on top: the screen behind can tell there is one', async (t) => {
  const { el, focus, openWindow } = screen(t);
  assert.equal(focus.windowOnTop(), false);
  const close = openWindow(el('div', { tabindex: -1 }));
  assert.equal(focus.windowOnTop(), true);
  await close();
  assert.equal(focus.windowOnTop(), false);
});

test('nothing left to give the focus back to: the screen\'s heading has it', async (t) => {
  const { page, el, opener, at, openWindow } = screen(t);
  const heading = page.body.add(el('h1'));
  opener.focus();
  const close = openWindow(el('div', { tabindex: -1 }));
  opener.remove();
  await close();
  assert.equal(at(), heading);
});

test('the button that had the focus gives way to another step: the window itself has it', (t) => {
  const { page, el, focus, at, openWindow } = screen(t);
  const save = el('button'), box = el('div', { tabindex: -1 }, save);
  openWindow(box, save);
  focus.keepOnTop(box);
  assert.equal(at(), save, 'not while there is nothing wrong');
  save.remove();
  box.add(el('button'));
  focus.keepOnTop(box);
  assert.equal(at(), box);
  // Not the window under another
  const top = el('div', { tabindex: -1 });
  openWindow(top);
  page.document.activeElement = page.body;
  focus.keepOnTop(box);
  assert.equal(at(), page.body);
  focus.keepOnTop(top);
  assert.equal(at(), top);
});

test('a new screen\'s heading gets the focus, as soon as there is one', (t) => {
  const { page, el, focus, opener, at } = screen(t);
  const place = page.body.add(el('div'));
  focus.focusHeading(place);
  const heading = place.add(el('h1'));
  page.changed();
  assert.equal(at(), heading);
  assert.equal(heading.attrs.tabindex, -1, 'Tab doesn\'t stop at it');

  // Someone who has gone on meanwhile isn't called back, nor to a screen that has been left
  heading.remove();
  focus.focusHeading(place);
  opener.focus();
  const late = place.add(el('h1'));
  page.changed();
  assert.equal(at(), opener);
  late.remove();
  page.document.activeElement = page.body;
  focus.focusHeading(place)();
  place.add(el('h1'));
  page.changed();
  assert.equal(at(), page.body);
});

/** A screen with the focus on its heading. `press` says whether the browser was kept from doing something with the key. */
function onHeading(t, parts) {
  const { page, el, focus } = screen(t), h1 = el('h1');
  const list = (height, holds, attrs = {}) => el('div', { class: 'flex-1 overflow-y-auto', height, holds, ...attrs });
  const place = page.body.add(parts({ el, h1, list }));
  focus.focusHeading(place);
  return { page, h1, el, press: (key, more = {}) => { const e = new KeyboardEvent('keydown', { key, ...more }); h1.dispatchEvent(e); return e.defaultPrevented; } };
}

test('Page Down, Page Up, Home and End on a screen\'s heading scroll its list', (t) => {
  // When the address book opens its heading has the focus, and its cards were twenty presses of Tab away
  let cards;
  const { page, h1, press } = onHeading(t, ({ el, h1, list }) => el('div', {}, el('header', {}, h1), cards = list(400, 2000)));
  const goes = [['PageDown', 350], ['PageDown', 700], ['PageUp', 350], ['End', 1600], ['PageDown', 1600], ['Home', 0], ['PageUp', 0]];
  for (const [key, to] of goes) assert.deepEqual([press(key), cards.scrollTop], [true, to], key);
  assert.equal(page.document.activeElement, h1, 'the focus stays where it was');
  for (const [key, more] of [['ArrowDown'], [' '], ['Tab'], ['End', { shiftKey: true }], ['Home', { ctrlKey: true }], ['PageDown', { altKey: true }]]) assert.equal(press(key, more), false, key);
  assert.equal(cards.scrollTop, 0);
});

test('of several parts that scroll, it is the list nearest to the heading', (t) => {
  let people, page;
  const { press } = onHeading(t, ({ el, h1, list }) => el('div', {}, el('div', {}, h1, people = list(400, 900)), page = list(400, 9000)));
  press('PageDown');
  assert.deepEqual([people.scrollTop, page.scrollTop], [350, 0]);
});

test('not the menu of lists beside it, nor one that is all in sight', (t) => {
  let menu, notes, note;
  const { press } = onHeading(t, ({ el, h1, list }) => el('div', {}, h1, menu = el('nav', { class: 'overflow-y-auto', height: 400, holds: 900 }), notes = list(400, 300), note = list(400, 900)));
  press('End');
  assert.deepEqual([menu, notes, note].map(x => x.scrollTop), [0, 0, 500]);
});

test('a list with its own way to its ends goes that way', (t) => {
  let stream;
  const { press } = onHeading(t, ({ el, h1, list }) => el('div', {}, h1, stream = list(400, 9000)));
  const heard = [];
  stream.addEventListener('keydown', e => { heard.push(e.key); if (e.key === 'End') { e.preventDefault(); stream.scrollTop = 777; } });
  press('End');
  assert.equal(stream.scrollTop, 777);
  press('Home');
  assert.deepEqual([stream.scrollTop, heard], [0, ['End', 'Home']]);
});

test('a heading in what scrolls is left to the browser', (t) => {
  const { press } = onHeading(t, ({ el, h1, list }) => { const page = list(400, 2000); page.add(h1); page.add(list(100, 300)); return el('div', {}, page); });
  assert.equal(press('PageDown'), false);
});

test('with nothing to scroll, nothing outside the screen does', (t) => {
  const { page, el, press } = onHeading(t, ({ el, h1 }) => el('div', {}, h1));
  const ask = page.body.add(el('div', { class: 'overflow-y-auto', height: 100, holds: 500 }));
  assert.equal(press('PageDown'), false);
  assert.equal(ask.scrollTop, 0);
});

test('which screen changes take the focus: not the first, not from someone typing, but from the title bar', (t) => {
  const { page, el, at } = screen(t);
  const { R, mount } = hooksRuntime();
  const { useScreenHeading } = loadTs('src/hooks/useScreenHeading.ts', { stubs: { react: R } });
  const search = el('input'), home = el('button');
  page.body.add(el('div', { class: 'titlebar' }, home, search));
  const heading = el('h1'), play = el('button'), place = { current: page.body.add(el('div', {}, heading, play)) };
  let tab = 'home';
  const draw = mount(() => useScreenHeading(place, [tab]), {});
  const go = (to, from) => { page.document.activeElement = from ?? page.body; tab = to; draw(); return at(); };
  draw();
  assert.equal(at(), page.body, 'nothing was pressed yet');
  assert.equal(go('messages'), heading, 'the tile that was pressed is gone');
  assert.equal(go('home', home), heading, 'the logo stays, and goes to another screen');
  assert.equal(go('messages', search), search, 'typing goes on');
  assert.equal(go('notes', play), play, 'the new screen put the focus somewhere itself');
  page.document.activeElement = page.body;
  draw();
  assert.equal(at(), page.body, 'the same screen drawn again');
});

test('what was only for a mouse: Enter and Space press it, but after a click Space still scrolls', (t) => {
  const { page, focus } = screen(t);
  focus.watchFocus();
  let pressed = 0;
  const { onKeyDown, ...as } = focus.pressable(() => { pressed++; });
  assert.deepEqual(as, { role: 'button', tabIndex: 0, 'data-pressable': '' });
  const key = k => { const e = { key: k, prevented: false, preventDefault() { this.prevented = true; } }; onKeyDown(e); return e.prevented; };
  const marked = () => 'byMouse' in page.document.documentElement.dataset;
  assert.deepEqual([key('Enter'), key(' '), key('a'), pressed], [true, true, false, 2]);
  page.tell('pointerdown', {});
  assert.equal(marked(), true, 'index.css leaves out the outline');
  assert.deepEqual([key('Enter'), key(' '), pressed], [true, false, 3]);
  page.press('ArrowDown');
  assert.equal(marked(), true, 'Escape, or a password typed and Enter: still someone with a mouse');
  page.press('Tab');
  assert.equal(marked(), false);
  assert.deepEqual([key(' '), pressed], [true, 4]);
});

test('what the app gives the focus is marked for as long as it has it', (t) => {
  const { page, el, focus, opener } = screen(t);
  assert.equal(focus.giveFocus(opener), true);
  assert.ok('givenFocus' in opener.dataset);
  // Another program in front: it's still the one
  for (const fn of opener.listeners.blur) fn();
  assert.ok('givenFocus' in opener.dataset);
  page.body.add(el('button')).focus();
  assert.ok(!('givenFocus' in opener.dataset));
  const off = page.body.add(el('button', { disabled: true }));
  assert.equal(focus.giveFocus(off), false);
  assert.ok(!('givenFocus' in off.dataset));
});

test('every window on top of the screen is made with Dialog, which does all this', () => {
  const files = fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter(f => f.endsWith('.tsx'))
    .map(f => [f.split(path.sep).join('/'), fs.readFileSync(path.join(root, 'src', f), 'utf-8')]);
  assert.ok(files.length > 50);
  // The photo and video viewer's box is its own, as its tests look inside it, and uses the same hook
  const own = ['components/shared/Dialog.tsx', 'components/explore/MediaAttachment.tsx'];
  assert.deepEqual(files.filter(([, s]) => /role=["']dialog["']/.test(s)).map(([f]) => f).sort(), [...own].sort());
  assert.match(files.find(([f]) => f === own[1])[1], /useOnTop\(dialogRef, closeRef\)/);
  // What covers the whole window, but for the note that a video is being copied, which has nothing to press
  for (const [file, s] of files) {
    if (own.includes(file)) continue;
    const covers = [...s.matchAll(/fixed inset-0[^"'`]*|position: 'fixed', inset: 0/g)].filter(m => !m[0].includes('pointer-events-none')).length;
    const windows = [...s.matchAll(/<Dialog[\s>]/g)].length;
    assert.equal(windows, covers, `${file}: ${covers} things cover the window and ${windows} are made with <Dialog>`);
  }
});
