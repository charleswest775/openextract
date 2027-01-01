// Tests for which photos of the Photos grid are drawn (src/lib/photoGrid.ts), for which pictures are
// fetched and kept (src/lib/photoThumbs.ts), and for PhotoGrid's first render: a few photos however long
// the list is, with the space for the rest. How it scrolls is tested in the real app
// (scripts/e2e/suites/photo-grid.mjs).
// Run with: node --test scripts/photo-grid.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';

const {
  GAP, NARROWEST, shapeFor, rowsOf, rowsInView, rowsToDraw, runsWithRow, drawnPhotos, firstInView, heldAt, intoFor, loadOrder, photoFrom,
} = loadTs('src/lib/photoGrid.ts');

const count = ([from, to]) => to - from;
const numbers = (from, to) => Array.from({ length: to - from }, (_, n) => from + n);

/** Where the browser would put each drawn photo, and how tall the grid is: blocks across the whole row, photos in turn. */
function page({ runs, after }, { columns, pitch }) {
  const tiles = new Map();
  let y = 0;
  const block = height => { if (height > 0) y += height + GAP; };
  for (const run of runs) {
    block(run.before);
    for (let i = run.from; i < run.to; i++) tiles.set(i, [Math.floor((i - run.from) / columns) * pitch + y, (i - run.from) % columns]);
    y += Math.ceil((run.to - run.from) / columns) * pitch;
  }
  block(after);
  return { tiles, tall: y - GAP };
}

test('the columns are as many as fit at 150 pixels, and share the width', () => {
  assert.deepEqual(shapeFor(1002), { columns: 6, pitch: (1002 - 5 * GAP) / 6 + GAP });
  for (let width = 150; width < 4000; width += 3.7) {
    const { columns, pitch } = shapeFor(width);
    const tile = pitch - GAP;
    assert.ok(tile >= NARROWEST, `${tile} wide at ${width}`);
    assert.ok((columns + 1) * (NARROWEST + GAP) - GAP > width - 0.01, `room for another at ${width}`);
    assert.ok(Math.abs(columns * tile + (columns - 1) * GAP - width) < 0.001, `fills ${width}`);
  }
  // Exactly room for four, as the page says it (a hair less, in its numbers)
  for (const width of [612, 611.99998, 612.00002]) assert.equal(shapeFor(width).columns, 4);
  assert.equal(shapeFor(611.9).columns, 3);
  assert.deepEqual(shapeFor(90), { columns: 1, pitch: NARROWEST + GAP }, 'narrower than one photo');
});

test('what is drawn is where it would be with every photo drawn, whichever rows those are', () => {
  for (const width of [528, 729.5, 1002]) {
    const shape = shapeFor(width);
    for (const photos of [1, 5, 6, 7, 205, 3205]) {
      const rows = rowsOf(photos, shape);
      const whole = page(drawnPhotos([[0, rows]], photos, shape), shape);
      assert.equal(whole.tiles.size, photos);
      for (const runs of [[[0, 1]], [[0, 9]], [[3, 9]], [[rows - 1, rows]], [[1, 3], [20, 30]], [[10, 20], [rows - 2, rows]], [[0, rows + 40]]]) {
        const inside = runs.filter(([from]) => from >= 0 && from < rows);
        if (inside.length < runs.length || (runs[1] && runs[1][0] <= runs[0][1])) continue;
        const part = page(drawnPhotos(runs, photos, shape), shape);
        const what = `${photos} photos ${width} wide, rows ${JSON.stringify(runs)}`;
        for (const [i, at] of part.tiles) {
          assert.ok(Math.abs(at[0] - whole.tiles.get(i)[0]) < 1e-6 && at[1] === whole.tiles.get(i)[1], `photo ${i}: ${what}`);
        }
        assert.ok(Math.abs(part.tall - whole.tall) < 1e-6, `as tall: ${what}`);
      }
    }
  }
  assert.deepEqual(drawnPhotos([[0, 0]], 0, shapeFor(1002)), { runs: [], after: 0 }, 'no photos');
  assert.deepEqual(drawnPhotos([[40, 50]], 30, shapeFor(1002)).runs, [], 'a shorter list than before: nothing that is not there');
});

test('the rows on screen and a screen and a half each way are drawn, and no more than two screens', () => {
  const shape = shapeFor(1002), photos = 50_000, rows = rowsOf(photos, shape), height = 678;
  for (let into = -16; into < rows * shape.pitch; into += 977) {
    const view = rowsInView(shape, rows, into, height);
    assert.ok(view[0] * shape.pitch <= Math.max(0, into) && view[1] * shape.pitch >= Math.min(rows * shape.pitch, into + height), `on screen at ${into}`);
    const [from, to] = rowsToDraw(shape, rows, into, height);
    assert.ok(from === 0 || from * shape.pitch <= into - 1.5 * height, `above ${into}`);
    assert.ok(to === rows || to * shape.pitch >= into + 2.5 * height, `below ${into}`);
    assert.ok((to - from) * shape.pitch <= 4.5 * height + 2 * shape.pitch, `${to - from} rows at ${into}`);
  }
  // They change every half a screen, not with every pixel
  const different = new Set(numbers(20_000, 20_000 + height).map(into => rowsToDraw(shape, rows, into, height).join()));
  assert.ok(different.size <= 3, `${different.size} changes in a screen`);
  // Scrolled further than there is (the list got shorter): the last rows, never none
  assert.ok(count(rowsToDraw(shape, 10, 90_000, height)) >= 1);
  assert.deepEqual(rowsToDraw(shape, 0, 0, height), [0, 0]);
  assert.ok(count(rowsToDraw(shape, rows, 0, 0)) >= 1, 'a pane with no height yet');
});

test('the row of the photo pressed last stays drawn, with the rows beside it', () => {
  assert.deepEqual(runsWithRow([10, 20], -1, 100), [[10, 20]]);
  assert.deepEqual(runsWithRow([10, 20], 14, 100), [[10, 20]]);
  assert.deepEqual(runsWithRow([10, 20], 3, 100), [[2, 5], [10, 20]]);
  assert.deepEqual(runsWithRow([10, 20], 60, 100), [[10, 20], [59, 62]]);
  assert.deepEqual(runsWithRow([10, 20], 0, 100), [[0, 2], [10, 20]]);
  assert.deepEqual(runsWithRow([10, 20], 99, 100), [[10, 20], [98, 100]]);
  assert.deepEqual(runsWithRow([10, 20], 8, 100), [[7, 20]], 'next to the rows drawn: no space between');
  assert.deepEqual(runsWithRow([10, 20], 21, 100), [[10, 23]]);
  assert.deepEqual(runsWithRow([10, 20], 19, 100), [[10, 21]]);
  assert.deepEqual(runsWithRow([10, 20], 400, 100), [[10, 20]], 'not in this list');
});

test('the first photo on screen stays there when the window gets wider or narrower', () => {
  const photos = 3205, wide = shapeFor(1002), narrow = shapeFor(528);
  for (const into of [1, 163, 168, 20_000.5, 88_000]) {
    const held = firstInView(wide, photos, into);
    assert.equal(held.index % wide.columns, 0);
    assert.ok(Math.abs(intoFor(wide, held.index, held.above) - into) < 1e-6);
    const there = intoFor(narrow, held.index, held.above);
    const row = Math.floor(held.index / narrow.columns);
    assert.ok(rowsInView(narrow, rowsOf(photos, narrow), there, 400)[0] === row, `photo ${held.index} is in the first row on screen`);
  }
  assert.equal(firstInView(wide, photos, 0), null, 'at the very top, the top is what stays');
  assert.equal(firstInView(wide, photos, -16), null);
  assert.equal(firstInView(wide, 0, 50), null);
});

test('lines that come and go above the photos scroll them by as much, and at the top leave room instead', () => {
  /** Where the first photo is, from where it was with nothing above and nothing scrolled. */
  const line = { top: 0, scroll: 0, room: 0 };
  const go = (moved, picking = true, pressed = false) => {
    const held = heldAt(line.scroll - line.room, moved, picking, pressed);
    Object.assign(line, { top: line.top + moved, ...held });
    return line.top + held.room - held.scroll;
  };
  for (const start of [0, 30, 5000]) {
    Object.assign(line, { top: 0, scroll: start, room: 0 });
    assert.deepEqual([go(83), go(-44), go(44), go(-83, false)], Array(4).fill(0 - start), `scrolled ${start}: Select, a tick, unticked, Cancel`);
    assert.deepEqual(line, { top: 0, scroll: start, room: 0 });
  }
  // Scrolled up to see the first row, then ticked: they stay, lower than they'd be, until picking is over
  Object.assign(line, { top: 83, scroll: 0, room: 0 });
  assert.equal(go(-44), 83);
  assert.equal(line.room, 44);
  line.scroll = 30; // a little way down since
  assert.equal(go(44), 83 - 30);
  assert.deepEqual([line.room, line.scroll], [0, 30]);
  assert.equal(go(-83, false), 0);
  assert.deepEqual(line, { top: 0, scroll: 0, room: 0 }, 'no empty space is left above them');
});

test("pressing Select at the top moves the photos down with its lines, so they don't cover the first row", () => {
  assert.deepEqual(heldAt(0, 83, true, true), { scroll: 0, room: 0 });
  assert.deepEqual(heldAt(30, 83, true, true), { scroll: 30, room: 0 }, 'a little way down: what showed of the first row still does');
  // Further down the lines cover photos there's more of above anyway, and those on screen stay for the next click
  assert.deepEqual(heldAt(900, 83, true, true), { scroll: 983, room: 0 });
  // A photo ticked on its circle, with no Select: the next one is being aimed at, so none of them move
  assert.deepEqual(heldAt(0, 44, true, false), { scroll: 44, room: 0 });
  // Picking over again
  assert.deepEqual(heldAt(0, -83, false, false), { scroll: 0, room: 0 });
});

test('the keys go from photo to photo, along rows and between them, and stop at the ends', () => {
  const shape = { columns: 5, pitch: 170 }, photos = 23; // four rows and three more
  const to = (at, key) => photoFrom(at, key, shape, photos, 600);
  assert.deepEqual([to(7, 'ArrowLeft'), to(7, 'ArrowRight'), to(9, 'ArrowRight'), to(10, 'ArrowLeft')], [6, 8, 10, 9]);
  assert.deepEqual([to(7, 'ArrowUp'), to(7, 'ArrowDown'), to(16, 'ArrowDown')], [2, 12, 21]);
  assert.equal(to(19, 'ArrowDown'), 22, 'nothing right below: the last one of that row');
  assert.deepEqual([to(0, 'ArrowLeft'), to(3, 'ArrowUp'), to(22, 'ArrowRight'), to(21, 'ArrowDown')], [0, 3, 22, 21]);
  assert.deepEqual([to(13, 'Home'), to(13, 'End')], [0, 22]);
  assert.deepEqual([to(1, 'PageDown'), to(11, 'PageUp'), to(6, 'PageUp'), to(14, 'PageDown')], [11, 1, 1, 22]);
  assert.equal(photoFrom(1, 'PageDown', shape, photos, 100), 6, 'a row at least, however small the window');
  assert.deepEqual([to(7, 'Enter'), to(7, 'Tab'), to(7, '')], [null, null, null]);
  assert.deepEqual(['ArrowLeft', 'ArrowDown', 'PageDown', 'End'].map(key => photoFrom(0, key, shape, 1, 600)), [0, 0, 0, 0]);
});

test('the pictures on screen come first, then the nearest, and each once', () => {
  const shape = { columns: 3, pitch: 154 };
  const order = loadOrder([[0, 2], [10, 20]], [14, 16], 58, shape);
  assert.deepEqual(order.slice(0, 6), numbers(42, 48), 'the two rows on screen, from the first');
  assert.deepEqual(order.slice(6, 12), [...numbers(48, 51), ...numbers(39, 42)], 'the row below, then the one above');
  assert.deepEqual(order.slice(-6), [...numbers(3, 6), ...numbers(0, 3)], 'the one kept far away last');
  assert.deepEqual([...order].sort((a, b) => a - b), [...numbers(0, 6), ...numbers(30, 58)], 'the last row is short');
});

// ── The pictures ──

/** photoThumbs.ts with an engine that answers when told to. */
function thumbs() {
  const calls = [];
  let forget;
  const lib = loadTs('src/lib/photoThumbs.ts', { stubs: {
    './backupCaches': { clearWithBackup: clear => { forget = clear; } },
    './ipc': { sidecarCall: (method, params) => new Promise((resolve, reject) => calls.push({ method, ...params, resolve, reject })) },
  } });
  const answer = async (call, data = `picture of ${call.file_hash}`) => {
    if (data instanceof Error) call.reject(data); else call.resolve(typeof data === 'string' ? { data } : data);
    await new Promise(done => setImmediate(done));
  };
  return { ...lib, calls, answer, forget: () => forget(), asked: () => calls.map(c => c.file_hash) };
}
const named = (from, to) => numbers(from, to).map(n => `p${n}`);

test('pictures are asked for six at a time, in the order given, and never twice', async () => {
  const t = thumbs();
  t.wantThumbnails('phone', named(0, 20));
  assert.deepEqual(t.asked(), named(0, 6));
  assert.deepEqual([t.calls[0].method, t.calls[0].udid, t.calls[0].size], ['get_photo_thumbnail', 'phone', 200]);
  t.wantThumbnails('phone', named(0, 20));
  assert.equal(t.calls.length, 6, 'asked for already');
  await t.answer(t.calls[2]);
  assert.equal(t.thumbnailOf('p2'), 'picture of p2');
  assert.deepEqual(t.asked().slice(6), ['p6'], 'one came, one more is asked for');
  // Scrolled far away: what was asked for still comes, and the new ones are next, not those in between
  t.wantThumbnails('phone', named(500, 503));
  await t.answer(t.calls[0]);
  await t.answer(t.calls[1]);
  assert.deepEqual(t.asked().slice(7), ['p500', 'p501']);
  for (const call of t.calls.slice(3)) await t.answer(call);
  for (const call of t.calls.slice(9)) await t.answer(call);
  assert.equal(new Set(t.asked()).size, t.calls.length);
  assert.ok(!t.asked().includes('p7'), 'not drawn any more');
  t.wantThumbnails('phone', named(0, 7));
  assert.equal(t.calls.length, 10, 'back at the top: all here');
});

test('a picture that fails is remembered and not asked for again', async () => {
  const t = thumbs();
  let told = 0;
  const stop = t.watchThumbnails(() => told++);
  const before = t.thumbnailsVersion();
  t.wantThumbnails('phone', named(0, 3));
  await t.answer(t.calls[0], new Error('Sidecar call timed out'));
  await t.answer(t.calls[1], { data: '', error: 'No picture' });
  await t.answer(t.calls[2], { data: '' });
  assert.deepEqual(named(0, 4).map(t.thumbnailFailed), [true, true, true, false]);
  assert.ok(told === 3 && t.thumbnailsVersion() !== before, 'the grid hears of each');
  t.wantThumbnails('phone', named(0, 3));
  assert.equal(t.calls.length, 3);
  stop();
  t.wantThumbnails('phone', ['p9']);
  await t.answer(t.calls[3]);
  assert.equal(told, 3);
});

test('the pictures seen longest ago are let go of, never the ones drawn', async () => {
  const t = thumbs();
  let answered = 0;
  const load = async list => {
    t.wantThumbnails('phone', list);
    for (; answered < t.calls.length; answered++) await t.answer(t.calls[answered]);
  };
  for (let n = 0; n < t.KEEP; n += 100) await load(named(n, n + 100));
  assert.ok(named(0, t.KEEP).every(t.thumbnailOf), 'up to KEEP of them stay');
  await load(named(0, 50)); // seen again: now the newest
  await load(named(5000, 5100));
  assert.ok(named(0, 50).every(t.thumbnailOf) && named(5000, 5100).every(t.thumbnailOf));
  assert.ok(named(50, 150).every(p => t.thumbnailOf(p) === undefined), 'the oldest went');
  assert.ok(named(150, t.KEEP).every(t.thumbnailOf), 'and no more than that');
  // A very large screen draws more than KEEP
  const many = named(10_000, 10_000 + t.KEEP + 300);
  await load(many);
  assert.ok(many.every(t.thumbnailOf));
  const calls = t.calls.length;
  t.wantThumbnails('phone', many);
  assert.equal(t.calls.length, calls, 'nothing is asked for over and over');
});

test('another backup starts with none, and a picture still on its way from the last one is dropped', async () => {
  const t = thumbs();
  t.wantThumbnails('phone', named(0, 10));
  await t.answer(t.calls[0]);
  await t.answer(t.calls[1], new Error('broken'));
  t.forget();
  assert.equal(t.thumbnailOf('p0'), undefined);
  assert.equal(t.thumbnailFailed('p1'), false);
  const old = t.calls.slice(2);
  t.wantThumbnails('phone', named(2, 5)); // the same file numbers, in the new backup
  assert.equal(t.calls.length, 8, 'six are still at work');
  await t.answer(old[0], 'an old picture');
  assert.equal(t.thumbnailOf('p2'), undefined);
  assert.equal(t.calls.length, 9);
  await t.answer(t.calls[8], 'the new one');
  assert.equal(t.thumbnailOf('p2'), 'the new one');
});

test('PhotoGrid draws a few photos of a long list, and says where each is in it', (t) => {
  // The first render, as text: what runs after it (measuring, scrolling) needs a page
  const PhotoGrid = loadTs('src/components/explore/PhotoGrid.tsx', { stubs: { react: { ...React, useLayoutEffect: () => {} } } }).default;
  const { window: had } = globalThis;
  globalThis.window = { innerWidth: 1000, innerHeight: 700 };
  t.after(() => { globalThis.window = had; });
  const photos = numbers(0, 20_000).map(n => ({ uuid: `u${n}`, filename: `IMG_${n}.JPG`, file_hash: `h${n}`, kind: 'photo', date_created: null, width: 4, height: 3, duration: 0, favorite: n === 2 }));
  const draw = more => renderToStaticMarkup(React.createElement(PhotoGrid, {
    photos, total: 20_500, udid: 'u', picked: new Set(['h1', 'h19999']), selecting: true, onOpen() {}, onPick() {}, ...more,
  }));
  const html = draw();
  const drawn = [...html.matchAll(/data-photo="([^"]+)"/g)].map(m => m[1]);
  assert.ok(drawn.length > 30 && drawn.length < 150, `${drawn.length} drawn`);
  assert.deepEqual(drawn, photos.slice(0, drawn.length).map(p => p.file_hash), 'the first ones, in order');
  assert.match(html, /aria-posinset="1" aria-setsize="20500"/);
  const buttons = html => [...html.matchAll(/<(\w+)[^>]*? aria-label="((?:Select )?IMG_1\.JPG)"[^>]*>/g)].map(([all, tag, name]) => ({ tag, name, pressed: /aria-pressed="(\w+)"/.exec(all)?.[1], skipped: /tabindex="-1"/i.test(all) }));
  assert.deepEqual(buttons(html), [{ tag: 'div', name: 'IMG_1.JPG', pressed: 'true', skipped: true }, { tag: 'button', name: 'Select IMG_1.JPG', pressed: 'true', skipped: true }]);
  const stops = html => [...html.matchAll(/<(?:div|button)[^>]*? aria-label="([^"]*IMG_\d+\.JPG)"[^>]*>/g)].filter(([tag]) => !/tabindex="-1"/i.test(tag)).map(m => m[1]);
  assert.deepEqual(stops(html), ['IMG_0.JPG'], 'while picking, a photo and its tick do the same, and Tab stops once in the whole grid');
  assert.deepEqual(stops(draw({ selecting: false, picked: new Set() })), ['IMG_0.JPG', 'Select IMG_0.JPG'], 'else one photo is a button that opens it, with its tick after it');
  assert.equal([...html.matchAll(/aria-pressed="true"/g)].length, 2, 'the picked one of those drawn, and no other');
  assert.equal([...html.matchAll(/aria-label="Favorite"/g)].length, 1);
  const shape = shapeFor(1000);
  const space = [...html.matchAll(/data-space="true" style="height:([\d.]+)px;grid-column:1 \/ -1"/g)].map(m => Number(m[1]));
  assert.ok(space.length === 1 && Math.abs(space[0] - ((rowsOf(20_000, shape) - drawn.length / shape.columns) * shape.pitch - GAP)) < 0.01, String(space));
  assert.match(draw({ total: null }), /aria-setsize="-1"/, 'how many there are isn\'t known');
  assert.doesNotMatch(draw({ photos: [] }), /data-photo|data-space/);
});
