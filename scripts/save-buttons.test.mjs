// Tests for the Save buttons at the top of every list screen (SaveButtons in
// src/components/shared/SaveDialog.tsx). Save all used to take Save's place, and its look, as soon
// as something was ticked: people who had ticked one voicemail clicked there and saved all nine.
// Save always has the right end, and Save all is on its left. Beside what a search had found, people took
// "Save all" for all of that, so it's there only on the list a screen opens with.
// Run with: node --test scripts/save-buttons.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs, root } from './test-helpers/load-ts.mjs';

globalThis.window = globalThis;
const { SaveButtons } = loadTs('src/components/shared/SaveDialog.tsx');

/** The buttons in the order they're drawn, which is the order Tab goes through them. */
const drawn = props => [...renderToStaticMarkup(h(SaveButtons, { onSave() {}, narrowed: false, ...props }))
  .matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, inside]) => ({
  text: inside.replace(/<[^>]+>/g, '').trim(),
  solid: attributes.includes('hearth-primary-btn'),
  disabled: /\bdisabled\b/.test(attributes),
}));

test('one button is as it was: Save, plain', () => {
  assert.deepEqual(drawn({}), [{ text: 'Save', solid: false, disabled: false }]);
  assert.deepEqual(drawn({ label: 'Save contacts' }).map(b => b.text), ['Save contacts']);
});

test('with two, what was ticked or filtered is last and solid, and Save all before it is plain', () => {
  assert.deepEqual(drawn({ narrowed: true, label: 'Save 1 selected' }), [
    { text: 'Save all', solid: false, disabled: false },
    { text: 'Save 1 selected', solid: true, disabled: false },
  ]);
  assert.deepEqual(drawn({ narrowed: true, allLabel: 'Save all 205' }).map(b => b.text), ['Save all 205', 'Save']);
});

test('on the opening list, Save says how many beside Save all, and not when it stands alone', () => {
  assert.deepEqual(drawn({ narrowed: true, what: '9 voicemails' }).map(b => b.text), ['Save all', 'Save 9 voicemails']);
  assert.deepEqual(drawn({ what: '9 voicemails' }), [{ text: 'Save', solid: false, disabled: false }]);
});

test('with something searched, dated, ticked or another list picked: one solid button that says how many', () => {
  for (const narrowed of [true, false]) {
    assert.deepEqual(drawn({ opening: false, narrowed, what: '11 voicemails', label: 'Save contacts' }), [
      { text: 'Save 11 voicemails', solid: true, disabled: false },
    ]);
  }
  // None found, or not known yet: no number
  assert.deepEqual(drawn({ opening: false, narrowed: true, what: '0 voicemails', disabled: true }), [{ text: 'Save', solid: true, disabled: true }]);
  // A save under way keeps its words
  assert.deepEqual(drawn({ opening: false, what: '11 voicemails', busy: true, busyScope: null }).map(b => b.text), ['Save 11 voicemails']);
});

test('with nothing shown to save, only Save all can be clicked; while saving, neither can', () => {
  assert.deepEqual(drawn({ narrowed: true, disabled: true }).map(b => b.disabled), [false, true]);
  assert.deepEqual(drawn({ narrowed: true, busy: true }).map(b => b.disabled), [true, true]);
  // Another save, beside these (Save from all conversations, over a chat's Media)
  assert.deepEqual(drawn({ narrowed: true, busy: true, busyScope: null }), [
    { text: 'Save all', solid: false, disabled: true },
    { text: 'Save', solid: true, disabled: true },
  ]);
});

test('each does what it says', () => {
  const clicked = [];
  const [all, shown] = SaveButtons({ onSave: scope => clicked.push(scope), narrowed: true }).props.children;
  shown.props.onClick();
  all.props.children.props.onClick();
  assert.deepEqual(clicked, ['shown', 'all']);
});

test('the room kept for a bigger count is never read out, nor part of the words', () => {
  const markup = renderToStaticMarkup(h(SaveButtons, { onSave() {}, narrowed: true, label: 'Save 1 selected', room: ['Save 999 selected', 'Save 999 selected'] }));
  assert.equal(markup.match(/data-label="Save 999 selected"/g).length, 1);
  assert.match(markup, /<span aria-hidden="true" data-label="Save 999 selected"[^>]*><\/span>/);
  assert.equal(drawn({ narrowed: true, label: 'Save 1 selected', room: ['Save 999 selected'] })[1].text, 'Save 1 selected');
});

test('only Cancel and Escape close a Save window, not a click beside it', () => {
  for (const file of ['shared/SaveDialog', 'explore/SaveEverything']) {
    const covers = [...fs.readFileSync(path.join(root, `src/components/${file}.tsx`), 'utf-8').matchAll(/<div[^>]*fixed inset-0[^>]*>/g)].map(([tag]) => tag);
    assert.equal(covers.length, 1, file);
    assert.doesNotMatch(covers[0], /onClick|onMouse|onPointer/, file);
  }
});

test('no screen draws a Save all of its own: they all come from SaveButtons', () => {
  const files = fs.readdirSync(path.join(root, 'src/components'), { recursive: true }).map(String).filter(f => f.endsWith('.tsx'));
  const using = [];
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, 'src/components', file), 'utf-8');
    if (/<SaveButtons\b/.test(source)) using.push(path.basename(file, '.tsx'));
    if (path.basename(file) === 'SaveDialog.tsx') continue;
    for (const [button] of source.matchAll(/<SaveButton\s[^>]*?\/>/gs)) assert.doesNotMatch(button, /Save all/, file); // "Save from all conversations" in Media is a save of its own
  }
  assert.ok(using.includes('PhotoExplorer') && using.includes('MessageExplorer') && using.length >= 12, using.join());
});
