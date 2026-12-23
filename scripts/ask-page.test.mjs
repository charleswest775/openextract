// The Ask edition's page (/ask), its card on the home page, and js/ask-places.js: the count shown is the
// server's or none at all, and the home and download pages mention Ask nowhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../website/static');
const read = rel => fs.readFileSync(path.join(site, rel), 'utf8');
const { viewOf, countWords, placeOf, goodUrl, newCode } = createRequire(import.meta.url)(path.join(site, 'js/ask-places.js'));

test('the count is the server\'s number, in words', () => {
  assert.equal(countWords(viewOf({ state: 'open', of: 50, left: 33 })), '33 of the first 50 places left');
  assert.equal(countWords(viewOf({ state: 'full', of: 50, left: 0 })), 'All 50 places are taken');
  assert.equal(countWords(viewOf({ state: 'open', of: 50, left: 0 })), 'All 50 places are taken');
  assert.equal(countWords(viewOf({ state: 'soon', of: 50, left: 50 })), 'Opens soon');
});

test('an answer it can\'t read shows no number', () => {
  for (const body of [null, {}, { state: 'open' }, { state: 'open', of: 50 }, { state: 'open', of: 50, left: '33' },
    { state: 'open', of: 50, left: 51 }, { state: 'open', of: 50, left: -1 }, { state: 'full' }, { state: 'other', of: 50, left: 3 }]) {
    assert.deepEqual(viewOf(body), { view: 'down' }, JSON.stringify(body));
  }
  assert.doesNotMatch(countWords({ view: 'down' }), /\d/);
});

test('a place needs its code and numbers, and a download address must be https or this site', () => {
  assert.deepEqual(placeOf({ place: 'abc', number: 18, of: 50 }, 'mac'), { place: 'abc', number: 18, of: 50, platform: 'mac' });
  for (const body of [null, {}, { place: '', number: 1, of: 50 }, { place: 'abc', number: '1', of: 50 }]) assert.equal(placeOf(body, 'mac'), null);
  assert.ok(goodUrl('https://github.com/x.dmg') && goodUrl('/download/x'));
  for (const url of [undefined, '', '//evil.example', 'http://x', 'javascript:alert(1)']) assert.ok(!goodUrl(url), String(url));
});

test('no count or place number is written into the pages', () => {
  const words = (read('ask.html') + read('index.html')).replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(words, /\d+ of (the first )?\d+/);
  assert.match(read('sitemap.xml'), /<loc>https:\/\/www\.openextract\.app\/ask<\/loc>/);
});

test('the home page mentions Ask and AI only in its chip, panel and card; the Mac and Windows download pages only in the choice and what follows it; Linux not at all', () => {
  const home = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  const card = home.match(/<a class="ask-card" href="\/ask">[\s\S]*?<\/a>/);
  assert.ok(card, 'the card links to /ask');
  assert.ok(home.indexOf('class="ask-card"') > home.indexOf('data-dl="linux"><span class="os__name"'), 'after the regular downloads');
  const panel = home.match(/<section class="askbeta" id="ask-beta"[\s\S]*?<\/section>/);
  assert.ok(panel, 'the panel under the opening');
  assert.match(panel[0], /href="\/ask"/);
  assert.match(panel[0], /sent to Anthropic/, 'the panel says where questions go');
  assert.match(panel[0], /\$29 for 30 more/, 'and what it costs');
  assert.match(panel[0], /Everything in the free version is included/, 'and that the free app is all in it');
  assert.match(panel[0], /<video controls muted playsinline preload="none"/, 'the film loads only when played');
  const chip = home.match(/<a class="chip chip--beta" href="#ask-beta"[\s\S]*?<\/a>/);
  assert.ok(chip, 'the chip leads to the panel');
  const pages = { 'index.html': [card, panel, chip].reduce((html, part) => html.replace(part[0], ''), home) };
  for (const f of fs.readdirSync(path.join(site, 'download'))) {
    let html = read(`download/${f}`).replace(/<!--[\s\S]*?-->/g, '');
    if (!f.startsWith('linux')) {
      const choice = html.match(/<section class="dl-choice" data-dl-choice="(\w+)" data-dl-view="choose"[^>]* hidden>[\s\S]*?<\/section>/);
      assert.equal(choice?.[1], f.replace('.html', ''), `${f} offers its own platform`);
      for (const words of [/no part of it uses AI/i, /three questions are free/, /\$29 for 30/, /Claude, by Anthropic, gets your question/, /The whole free version/, /data-dl-regular>Download without AI/]) assert.match(choice[0], words, f);
      html = html.replace(choice[0], '').replace(/<(header|li|p)[^>]* data-dl-view="beta" hidden>[\s\S]*?<\/\1>|<(li|p) data-dl-view="beta" hidden>[\s\S]*?<\/\2>/g, '');
    }
    pages[`download/${f}`] = html;
  }
  for (const [name, html] of Object.entries(pages)) assert.doesNotMatch(html, /\bAI\b|Claude|Ask edition|href="\/ask"/, name);
});

test('the page says what goes where, what it costs, and the refund', () => {
  const html = read('ask.html');
  for (const words of [/go to Anthropic through openextract\.app/, /Nothing is sent until you use Ask/, /3 questions are free on each computer/,
    /\$29 key/, /can get things wrong/, /full \$29 back/]) assert.match(html, words);
  assert.match(read('ai/buy.html'), /all \$29 back/);
  assert.match(read('privacy.html'), /only in <a href="\/ask">the Ask edition<\/a>/);
});

test('the code the browser asks with is one the server takes', () => {
  const codes = Array.from({ length: 50 }, newCode);
  for (const c of codes) assert.match(c, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Set(codes).size, 50);
});
