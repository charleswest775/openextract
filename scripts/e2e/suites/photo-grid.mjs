// The Photos grid scrolled from end to end. Only the photos near the screen are in the page
// (src/hooks/usePhotoWindow.ts): with every one kept, a library of 3,200 took 1.6 GB by its end. So this
// looks through the whole grid as someone would, and checks that few photos are ever drawn, that each
// turns up once and in its place with its picture, and that keys, picking, the keyboard's focus and other
// window and text sizes work as with all drawn. In a small window, where these photos are some thirty screens.
import { check, counted, launch, num, PHOTOS_HEADER, sleep } from '../harness.mjs';

export default {
  name: 'photo-grid',
  about: 'the Photos grid scrolled from end to end: few photos in the page, and none lost, blank or out of place',
  needs: ['maren-plain'],
  async run({ target, backups, out }) {
    const b = backups['maren-plain'];
    const app = await launch(target);
    const page = app.page;
    const see = (fn, arg) => app.eval(fn, arg);
    const resize = (w, h) => app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
    /** Waits until the grid has stopped scrolling (keys can scroll smoothly) and its pictures are there. */
    const settled = async () => {
      for (let last = null, n = 0; n < 40; n++) { await sleep(120); const now = await see(() => __photos.pane().scrollTop); if (now === last) break; last = now; }
      return see(async () => {
        const pictures = await __photos.pictures(), on = __photos.onScreen().map(__photos.about);
        return { at: __photos.pane().scrollTop, atEnd: __photos.atEnd(), first: on[0], last: on.at(-1), pictures, empty: __photos.emptiest(), drawn: __photos.drawn() };
      });
    };
    const press = async key => { await page.keyboard.press(key); await sleep(150); return settled(); };
    const whole = s => s.pictures !== null && s.empty === 0;
    /** The middle of the photo at `place`, which is on screen. */
    const middleOf = place => see(place => { const r = __photos.rect(document.querySelector(`[data-photo][aria-posinset="${place}"]`)); return [r.left + r.width / 2, r.top + r.height / 2]; }, place);
    const saves = () => see(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => /^Save [\d,]+ selected$/.test(t)) ?? null);
    const fine = (what, w, photos) => {
      check(`${what}: every photo is there once, in order`, w.photos.length === photos && new Set(w.photos.map(p => p.key)).size === photos && w.order.length === 0 && !w.error,
        { photos, seen: w.photos.length, order: w.order.slice(0, 5), error: w.error });
      check(`${what}: each has its picture, and nothing on screen is empty`, w.blank === 0 && w.empty === 0 && w.photos.every(p => p.shows === 'img'), { blank: w.blank, empty: w.empty });
      check(`${what}: nothing on screen moves except by scrolling`, w.moved.length === 0, { steps: w.steps, moved: w.moved.slice(0, 10) });
    };
    try {
      await resize(800, 600);
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      check('Photos opens', await app.open('Photos', PHOTOS_HEADER));
      const photos = num((await app.text()).match(PHOTOS_HEADER)?.[1]);

      // ── From the newest photo to the oldest and back ──
      const down = await app.walkPhotos();
      counted('photos in the page, scrolling the grid to its end', down.most, 'photos');
      fine('down the grid', down, photos);
      check('few of them are ever in the page', down.most < photos / 2 && down.steps > 15, { most: down.most, photos, steps: down.steps });
      fine('back up it', await app.walkPhotos({ down: false }), photos);

      // ── Keys, from a photo that was clicked ──
      await page.mouse.click(...await middleOf(1));
      check('a click opens the photo', !!(await app.waitFor(() => document.querySelector('button[title="Close (Esc)"]'), null, 10_000)));
      await page.keyboard.press('Escape');
      await app.waitFor(() => !document.querySelector('button[title="Close (Esc)"]'), null, 5_000);
      const height = await see(() => __photos.pane().clientHeight);
      let now = await press('PageDown');
      check('Page Down goes on by most of a screen', now.at > height * 0.5 && now.at <= height && whole(now), { ...now, height });
      for (let i = 0; i < 9; i++) now = await press('PageDown');
      check('and keeps going past the photos that were drawn', now.at > height * 8 && whole(now), { ...now, height });
      check('Page Up goes back', (await press('PageUp')).at < now.at);
      now = await press('End');
      check('End goes to the last photo', now.atEnd && now.last?.place === photos && whole(now), now);
      now = await press('Home');
      check('Home goes back to the first', now.at === 0 && now.first?.place === 1 && whole(now), now);

      // ── The scroll bar, dragged down to the middle and back ──
      const bar = await see(() => { const r = __photos.rect(__photos.pane()); return [r.right - 3, r.top + 6, r.height]; });
      await page.mouse.move(bar[0], bar[1]);
      await page.mouse.down();
      await page.mouse.move(bar[0], bar[1] + bar[2] / 2, { steps: 6 });
      await page.mouse.up();
      now = await settled();
      check('dragging the scroll bar halfway goes to the middle photos', Math.abs(now.first?.place - photos / 2) < photos * 0.12 && whole(now), now);

      // ── Another window size and larger text, partway down ──
      const before = now.first;
      const stays = s => s.first?.place <= before.place && s.last?.place >= before.place && whole(s);
      for (const [what, w, h, text] of [['a wider window', 1100, 700, 'default'], ['larger text', 1100, 700, 'larger'], ['a small window with larger text', 800, 600, 'larger'], ['the size it was', 800, 600, 'default']]) {
        await see(text => window.openextract.textSize.set(text), text);
        await resize(w, h);
        await sleep(400);
        now = await settled();
        check(`${what} keeps the same photos on screen`, stays(now), { before, now });
        if (text === 'larger') {
          const some = await app.walkPhotos({ steps: 4 });
          check(`${what}: nothing moves, is empty or goes missing there either`, some.moved.length === 0 && some.empty === 0 && some.blank === 0 && some.order.length === 0 && some.steps === 4,
            { ...some, photos: some.photos.length });
          await page.screenshot({ path: `${out}/photo-grid-${w}-larger-text.png` }).catch(() => {});
          await see(at => __photos.go(at), now.at);
        }
      }

      // ── Select's lines come and go above the photos, and those on screen stay where they are: the next click is on the one aimed at ──
      /** Where the photo at `place` is on the screen, and how wide. */
      const spot = place => see(place => { const r = __photos.rect(document.querySelector(`[data-photo][aria-posinset="${place}"]`)); return [r.left, r.top, r.width].map(Math.round); }, place);
      const paneTop = () => see(() => Math.round(__photos.rect(__photos.pane()).top));
      const push = async label => { await page.click(`button:text-is("${label}")`); await sleep(120); };
      const held = (was, ...now) => now.every(n => n.every((x, i) => Math.abs(x - was[i]) <= 1));
      const selectStays = async what => {
        // The last photo that's wholly on screen: the lines don't come near it
        const place = await see(() => { const box = __photos.rect(__photos.pane()); return __photos.about(__photos.onScreen().findLast(t => __photos.rect(t).bottom <= box.bottom && __photos.rect(t).top >= box.top + 90) ?? __photos.onScreen().at(-1)).place; });
        const was = await spot(place), at = await middleOf(place), top = await paneTop(), from = await see(() => __photos.pane().scrollTop);
        await push('Select');
        const [selected, lines] = [await spot(place), await paneTop() - top];
        check(`${what}: Select's lines come above the photos, which don't move`, lines > 30 && held(was, selected), { place, was, selected, lines });
        await page.mouse.click(...at);
        await sleep(150);
        const [ticked, less] = [await spot(place), await paneTop() - top];
        check(`${what}: so a click where the photo was ticks it, and it stays there again`, await saves() === 'Save 1 selected' && held(was, ticked), { saves: await saves(), was, ticked, less });
        await page.mouse.click(...at);
        await sleep(150);
        const unticked = await spot(place);
        await push('Cancel');
        const over = await spot(place);
        check(`${what}: nor when it's unticked, or picking is over`, held(was, unticked, over) && await paneTop() === top, { was, unticked, over });
        check(`${what}: and the grid is scrolled as it was`, Math.abs(await see(() => __photos.pane().scrollTop) - from) <= 1, { from, now: await see(() => __photos.pane().scrollTop) });
        return less;
      };
      // At the top they go down with the lines instead: staying, the first row and its circles would be under them
      const selectAtTop = async what => {
        const was = await spot(1), top = await paneTop();
        const covered = () => see(() => { const pane = __photos.rect(__photos.pane()).top; return [...document.querySelectorAll('[data-photo][aria-posinset="1"], [data-photo][aria-posinset="1"] button')].some(e => __photos.rect(e).top < pane); });
        await push('Select');
        const [selected, lines] = [await spot(1), await paneTop() - top];
        check(`${what}: the first row comes down with Select's lines, which don't cover it`, lines > 30 && held([was[0], was[1] + lines, was[2]], selected) && !await covered(), { was, selected, lines });
        await page.mouse.click(...await middleOf(1));
        await sleep(150);
        const [ticked, less] = [await spot(1), await paneTop() - top];
        check(`${what}: its first photo is ticked, and stays there`, await saves() === 'Save 1 selected' && held(selected, ticked) && !await covered(), { saves: await saves(), selected, ticked, less });
        await push('Cancel');
        check(`${what}: and is back where it was once picking is over`, held(was, await spot(1)) && await paneTop() === top && await see(() => __photos.pane().scrollTop) === 0, { was, over: await spot(1) });
      };
      for (const [what, w, h, to, text] of [['at the top', 800, 600, 0], ['partway down', 800, 600, 900], ['at the end', 800, 600, 1e9], ['with larger text', 1000, 700, 900, 'larger'], ['at the top with larger text', 1000, 700, 0, 'larger'], ['at the top of a larger window', 1100, 750, 0]]) {
        await see(text => window.openextract.textSize.set(text), text ?? 'default');
        await resize(w, h);
        await sleep(300);
        await see(to => __photos.go(to), to);
        await settled();
        await (to === 0 ? selectAtTop : selectStays)(what);
      }
      // Scrolled up, as the lines cover part of the first row: that row stays too when its first tick takes a line away
      await see(() => __photos.go(0));
      const normal = await spot(1);
      await push('Select');
      await see(() => __photos.go(0));
      const up = await spot(1), upTop = await paneTop();
      await page.mouse.click(...await middleOf(1));
      await sleep(150);
      check('scrolled up to the first row, the photos stay where they are as one is ticked', await saves() === 'Save 1 selected' && held(up, await spot(1)) && await paneTop() < upTop - 20, { up, now: await spot(1) });
      await push('Cancel');
      check('and go back to the top once picking is over, with no space left above them', held(normal, await spot(1)) && await see(() => __photos.pane().scrollTop) === 0, { normal, now: await spot(1) });
      // Few photos, which there's nothing to scroll for
      const few = b.expected.photos.filter(p => !p.trashed).flatMap(p => p.albums).reduce((n, a) => n.set(a, (n.get(a) ?? 0) + 1), new Map());
      const [small, many] = [...few].sort((a, z) => a[1] - z[1])[0];
      await page.click(`nav button[title="${small}"]`);
      await app.waitForText(new RegExp(`: ${many} (photos?|videos?|photos and videos)`), 15_000);
      await settled();
      const scrolls = await see(() => __photos.pane().scrollHeight > __photos.pane().clientHeight);
      check('there is an album with less than a screen of photos', !scrolls, { small, many });
      await selectAtTop('an album with few photos');
      await page.click('nav button[title="All Photos"]');
      await app.waitForText(PHOTOS_HEADER, 15_000);
      await resize(800, 600);
      await app.walkPhotos(); // all of them listed again

      // ── Picking: from the first photo to the last with Shift, and scrolled away from ──
      await see(() => __photos.go(0));
      await app.click('Select');
      await page.mouse.click(...await middleOf(1));
      check('a click picks the first photo', await saves() === 'Save 1 selected', await saves());
      await see(() => __photos.go(__photos.pane().scrollHeight));
      check('the end is there', (await settled()).last?.place === photos);
      await page.keyboard.down('Shift');
      await page.mouse.click(...await middleOf(photos));
      await page.keyboard.up('Shift');
      await sleep(200);
      check(`a Shift-click on the last picks all ${photos}, drawn or not`, await saves() === `Save ${photos} selected`, await saves());
      const picked = await app.walkPhotos();
      check('and every one shows as picked, scrolling through them', picked.photos.length === photos && picked.photos.every(p => p.picked), picked.photos.filter(p => !p.picked).map(p => p.place).slice(0, 10));

      // ── The button with the keyboard's focus stays in the page, wherever the grid is scrolled ──
      await see(() => __photos.go(0));
      await see(() => document.querySelector('[data-photo][aria-posinset="5"] button').focus());
      await see(() => __photos.go(__photos.pane().scrollHeight * 0.7));
      const focused = () => see(() => Number(document.activeElement?.closest('[data-photo]')?.getAttribute('aria-posinset') ?? 0));
      const away = await settled();
      check('a focused button keeps the focus when scrolled far away', await focused() === 5 && away.first.place > photos / 2 && away.drawn < photos / 2, { focused: await focused(), ...away });
      await page.keyboard.press('Space');
      await sleep(150);
      check('and still works: Space there lets go of that photo', await saves() === `Save ${photos - 1} selected`, await saves());
      // The whole grid is one stop for Tab: it leaves, comes back to that photo, and the arrows go on from there
      await page.keyboard.press('Tab');
      check('Tab goes on past the grid', await focused() === 0, await focused());
      await page.keyboard.press('Shift+Tab');
      check('and back to that photo', await focused() === 5, await focused());
      await page.keyboard.press('ArrowRight');
      check('the arrow goes on to the photo after it', await focused() === 6, await focused());
      now = await settled();
      check('which comes into view', now.first.place <= 6 && now.last.place >= 6 && whole(now), now);
      await page.keyboard.press('End');
      now = await settled();
      check('End goes to the last photo, far from any that were drawn', await focused() === photos && now.last.place === photos && whole(now), { focused: await focused(), ...now });
      await page.keyboard.press('PageUp');
      now = await settled();
      check('Page Up goes back by rows', await focused() < photos && await focused() > photos / 2 && whole(now), { focused: await focused(), ...now });
      await page.keyboard.press('Home');
      now = await settled();
      check('Home goes to the first', await focused() === 1 && now.first.place === 1 && whole(now), { focused: await focused(), ...now });
      const left = await app.walkPhotos();
      check('the picks are as they were left', left.photos.every(p => p.picked === (p.place !== 5)), left.photos.filter(p => !p.picked).map(p => p.place));
      await page.screenshot({ path: `${out}/photo-grid-picked.png` }).catch(() => {});
      await app.click('Cancel');

      // ── An album: a shorter grid, from its top ──
      const key = b.expected.photos.filter(p => !p.trashed);
      const album = [...new Set(key.flatMap(p => p.albums))].sort()[0];
      const inAlbum = key.filter(p => p.albums.includes(album)).length;
      await page.click(`nav button[title="${album}"]`);
      await app.waitForText(new RegExp(`: ${inAlbum} (photos|videos)`), 15_000);
      check('picking an album starts at its top', await see(() => __photos.pane().scrollTop) === 0);
      fine(`the album "${album}"`, await app.walkPhotos(), inAlbum);
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
