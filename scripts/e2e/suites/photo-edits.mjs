// A photo edited on the iPhone, and a hidden one, in a small made-up backup (python/tests/edited_photos_backup.py):
// the photo opens and is saved as it looks on the iPhone, a save of everything keeps its original beside it and says
// why there's a file more, and "Save all" says that the hidden ones come too, only on the list Photos opens with.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch, PHOTOS_HEADER, sleep } from '../harness.mjs';

export default {
  name: 'photo-edits',
  about: 'an edited photo and a hidden one: shown, saved and counted',
  needs: ['edited'],
  async run({ target, backups, out, scratch }) {
    const b = backups.edited;
    const app = await launch(target);
    const shot = name => app.page.screenshot({ path: `${out}/photo-edits-${name}.png` }).catch(() => {});
    const line = () => app.eval(() => document.querySelector('header h1')?.nextSibling?.textContent ?? '');
    const buttons = () => app.eval(() => [...document.querySelectorAll('[data-save-buttons] button')].map(x => x.textContent.trim()));
    /** Waits for the title line and the Save buttons to say these, and returns what they say: a busy computer takes a while. */
    const says = async (want, buttonsWant) => {
      await app.waitFor(([want, labels]) => (document.querySelector('header h1')?.nextSibling?.textContent === want
        && [...document.querySelectorAll('[data-save-buttons] button')].map(x => x.textContent.trim()).join('|') === labels) || null, [want, buttonsWant], 15_000);
      const now = { line: await line(), buttons: (await buttons()).join('|') };
      return { ...now, right: now.line === want && now.buttons === buttonsWant };
    };
    /** Each saved file's width, by its path: the edit is 400 wide, the original 800. */
    const widths = (dir, files) => Object.fromEntries(files.map(f => {
      const data = fs.readFileSync(path.join(dir, f));
      for (let i = 2; i < data.length; i += 2 + data.readUInt16BE(i + 2)) if (data[i + 1] >= 0xc0 && data[i + 1] <= 0xc2) return [f, data.readUInt16BE(i + 7)];
      return [f, null];
    }));
    const save = async (name, label) => {
      const dir = path.join(scratch, 'photo-edits', name);
      const res = await app.exportTo(dir, () => app.eval(l => {
        const el = [...document.querySelectorAll('[data-save-buttons] button')].find(x => x.textContent.trim() === l);
        el?.click();
        return !!el;
      }, label));
      await app.clearNotices();
      return { ...res, widths: widths(dir, res.files), says: res.notice?.text ?? '' };
    };
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      check('Photos opens', await app.open('Photos', PHOTOS_HEADER));
      const first = await says('4 photos', 'Save all 5, hidden too|Save 4 photos');
      check("the title counts what's shown, and Save all has the full number and says the hidden ones are in it", first.right, first);

      // The oldest photo is the edited one
      await app.walkPhotos();
      await app.eval(() => document.querySelector('[data-photo] [aria-label="IMG_0001.JPG"]').click());
      const size = await app.waitFor(() => {
        const big = [...document.querySelectorAll('img')].filter(i => !i.closest('[data-photo]') && i.naturalWidth >= 400).at(-1);
        return big ? `${big.naturalWidth} by ${big.naturalHeight}` : null;
      }, null, 20_000);
      check('an edited photo opens as it looks on the iPhone', size === '400 by 400', size);
      await shot('open');
      await app.page.keyboard.press('Escape');
      await sleep(300);

      const all = await save('all', 'Save all 5, hidden too');
      const edit = Object.keys(all.widths).find(f => /IMG_0001\.JPG$/.test(f));
      check('Save all: all 5 in one folder, and the original beside the edited one', all.files.length === 6 && !!edit && all.widths[edit] === 400
        && all.widths[edit.replace('.JPG', ' (original).JPG')] === 800 && all.files.every(f => /^Photos\/[^/]+$/.test(f)), all.widths);
      check('and it says why there is a file more', /5 exported · 1 original beside the edited one\./.test(all.says), all.says);

      // An album is as it looks there, and nothing more: one button
      await app.page.click('nav button[title="Weekends"]');
      const opened = await says('Weekends: 2 photos', 'Save 2 photos');
      check('with an album open there is one button, for the album', opened.right, opened);
      const album = await save('album', 'Save 2 photos');
      check('an album is saved as it looks on the iPhone, without the originals', album.files.length === 2 && album.widths['Weekends/IMG_0001.JPG'] === 400
        && !/original/.test(album.says), { widths: album.widths, says: album.says });

      // Hidden is on by itself; anything else picked leaves it
      await app.page.click('nav button[title="Favorites"]');
      await app.page.click('nav button[title="Hidden"]');
      const hidden = await says('Hidden: 1 photo', 'Save 1 hidden photo');
      check('Hidden is on by itself, with one button', hidden.right && !(await app.eval(() => !!document.querySelector('nav button[aria-pressed=true]'))), hidden);
      await app.page.click('nav button[title="Favorites"]');
      const favorites = await says('Favorites: 1 photo', 'Save 1 favorite');
      check('Favorites leaves Hidden', favorites.right, favorites);

      // Ticked, or one type: one button as well
      await app.click('All Photos', { within: 'nav[aria-label=Albums]' });
      await says('4 photos', 'Save all 5, hidden too|Save 4 photos');
      await app.page.selectOption('select[aria-label=Show]', 'photo');
      const type = await says('4 photos', 'Save 4 photos');
      check('with one type there is one button', type.right, type);
      await app.page.selectOption('select[aria-label=Show]', 'all');
      await app.waitFor(() => { const tick = document.querySelector('[data-photo] button'); tick?.click(); return !!tick || null; }, null, 15_000);
      const ticked = await says('4 photos', 'Save 1 selected');
      check('with one ticked there is one button', ticked.right, ticked);
      await app.click('Cancel');

      // Nothing overflows in the smallest window with the largest text
      await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600));
      await app.eval(() => window.openextract.textSize.set('larger'));
      await sleep(600);
      const fits = await app.eval(() => {
        const header = document.querySelector('header h1').closest('header');
        return { wide: document.documentElement.scrollWidth <= innerWidth, header: header.scrollWidth <= header.clientWidth + 1,
          buttons: [...header.querySelectorAll('button')].map(x => { const r = x.getBoundingClientRect(); return [x.innerText.trim(), Math.round(r.left), Math.round(r.right), innerWidth]; }) };
      });
      check('both buttons fit in the smallest window with larger text', fits.wide && fits.header && fits.buttons.length === 2 && fits.buttons.every(([, l, right, w]) => l >= 0 && right <= w), fits);
      await shot('small');
    } finally {
      await app.close();
    }
  },
};
