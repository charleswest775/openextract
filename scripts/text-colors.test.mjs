// A guard for the words' colours in src/. Tailwind's text-base is a size, and here it's a colour too: tailwind.config.js
// has a colour named "base", the page's background. Beside text-accent or text-apple-error it wins, and the words
// are all but invisible (the initials on the address book's cards were). text-[16px] is the same size and no colour.
// Run with: node --test scripts/text-colors.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { root } from './test-helpers/load-ts.mjs';

const require = createRequire(path.join(root, 'package.json'));
const postcss = require('postcss'), tailwind = require('tailwindcss');
const config = require('tailwindcss/loadConfig')(path.join(root, 'tailwind.config.js'));
const { theme } = require('tailwindcss/resolveConfig')(config);

// The sizes that are a colour as well
const both = Object.keys(theme.fontSize).filter(name => typeof theme.textColor[name] === 'string');
const isBoth = c => both.some(name => c.replace(/^!/, '') === `text-${name}`);

/** Every list of classes in src/ with one of them in it, as [where, its text- classes]. */
function lists() {
  const found = [];
  for (const file of fs.readdirSync(path.join(root, 'src'), { recursive: true }).map(String).filter(f => /\.tsx?$/.test(f))) {
    fs.readFileSync(path.join(root, 'src', file), 'utf-8').split('\n').forEach((line, i) => {
      for (const [, , text] of line.matchAll(/(["'`])((?:(?!\1).)*)\1/g)) {
        const classes = text.split(/\s+/).filter(c => /^!?text-/.test(c));
        if (classes.some(isBoth)) found.push([`${file.replace(/\\/g, '/')}:${i + 1}`, classes]);
      }
    });
  }
  return found;
}

test('words are in the colour they are given, not the background\'s', async () => {
  const found = lists();
  assert.ok(found.length >= 10, `only found ${found.length} lists of classes: has the guard gone blind?`);
  const { root: css } = await postcss([tailwind({ ...config, content: [{ raw: found.flatMap(f => f[1]).join(' ') }] })]).process('@tailwind utilities', { from: undefined });
  // The classes that set a colour, in the order the browser meets them: the last one wins, and an important one over the rest
  const order = [];
  css.walkDecls('color', d => { order.push(d.parent.selector.replace(/^\./, '').replace(/\\/g, '')); });
  const wins = classes => classes.filter(c => order.includes(c)).sort((a, b) => (a[0] === '!') - (b[0] === '!') || order.indexOf(a) - order.indexOf(b)).at(-1);
  assert.equal(wins(['text-base', 'text-accent']), 'text-base', 'the trap itself');
  assert.equal(wins(['text-base', 'text-text-primary']), 'text-text-primary');
  // On its own, text-base is meant as the colour (light words on a dark button)
  const lost = found.filter(([, classes]) => isBoth(wins(classes)) && classes.filter(c => order.includes(c)).length > 1);
  assert.deepEqual(lost.map(([where, classes]) => `${where} ${classes.join(' ')}`), []);
});
