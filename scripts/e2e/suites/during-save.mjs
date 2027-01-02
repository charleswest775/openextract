// The app works while it saves. All photos are being saved, slowly (slow-engine), and meanwhile a person's photos, a photo,
// a conversation and another screen open, as the engine answers them between two photos. A click on a person showed
// nothing until the save was over. Opening another backup waits for the save, and says so.
import * as path from 'node:path';
import { check, launch, PHOTOS_HEADER, sleep } from '../harness.mjs';

export default {
  name: 'during-save',
  about: 'the screens work while all photos are being saved',
  needs: ['testpersona', 'maren-plain'],
  async run({ target, backups, out, scratch }) {
    const b = backups.testpersona;
    // Only the development build's engine can be slowed down; a packaged one has its own Python
    if (!check('the engine is the development build\'s, or there is nothing to wait for', true) || target.app) return;
    const slow = path.join(import.meta.dirname, '..', 'slow-engine');
    const app = await launch(target, { env: { PYTHONPATH: [slow, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) } });
    try {
      // Another backup on the list, to open later
      const other = await app.openBackup(backups['maren-plain'].dir, backups['maren-plain'].password);
      check('another backup opens', other.opened, other);
      await app.click('All backups');
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      check('Photos opens', await app.open('Photos', PHOTOS_HEADER));
      const person = b.expected.photo_people.filter(p => !p.pet && !p.merged_into && p.photos.length > 0)[0];
      const all = b.expected.photos.filter(p => !p.trashed).length;
      await app.waitFor(() => document.querySelector('nav button[aria-pressed][aria-label] img') || null, null, 15_000);

      const dir = path.join(scratch, 'during-save');
      let over = false;
      const saving = app.exportTo(dir, () => app.eval(() => {
        const el = [...document.querySelectorAll('[data-save-buttons] button')].at(-1);
        el?.click();
        return !!el;
      }), 'only', { timeoutMs: 120_000 }).then(res => { over = true; return res; });
      const card = await app.waitFor(() => /Saving \d+ of \d+/.exec(document.body.innerText)?.[0] ?? null, null, 20_000);
      check('the save says how far it has got', !!card, card);

      /** `does`, then how long until `ready` is there, and that the save was still going. */
      const meanwhile = async (what, does, ready, arg) => {
        const t0 = performance.now();
        await does();
        const there = await app.waitFor(ready, arg, 8_000);
        const ms = Math.round(performance.now() - t0);
        check(`${what}, while the save goes on`, !!there && !over && ms < 7_000, { there, ms, over });
      };
      await meanwhile("a person's photos come up", () => app.page.click(`nav button[aria-label^="${person.name ?? 'Unnamed person'}, ${person.photos.length} "]`),
        n => { const t = [...document.querySelectorAll('[data-photo]')]; return t.length === n && t.every(x => x.querySelector('img')) ? t.length : null; }, person.photos.length);
      await app.page.screenshot({ path: path.join(out, 'during-save-person.png') }).catch(() => {});
      await meanwhile('a photo opens large', () => app.eval(() => document.querySelector('[data-photo] [data-pressable]').click()),
        () => { const big = [...document.querySelectorAll('img')].filter(i => !i.closest('[data-photo]') && !i.closest('nav') && i.naturalWidth > 0); return big.length || null; });
      await app.page.keyboard.press('Escape');
      await meanwhile('Messages opens', () => app.open('Messages', /\d+ conversations?/), () => /\d+ conversations?/.test(document.body.innerText) || null);

      // Another backup has to wait: one of the same iPhone would close the one being saved from
      await app.homeTiles();
      await app.click('All backups');
      await app.waitFor(() => document.body.innerText.includes('Your backups') || null, null, 5_000);
      const row = app.page.locator('button, [role=button]').filter({ hasText: path.basename(backups['maren-plain'].dir) }).first();
      await row.click();
      const waits = await app.waitFor(() => /The backup you chose opens when this is done\./.exec(document.body.innerText)?.[0] ?? null, null, 5_000);
      check('another backup opens when the save is done, and its card says so', !!waits && !over, { waits, over });
      await app.page.screenshot({ path: path.join(out, 'during-save-waits.png') }).catch(() => {});

      const res = await saving;
      check('and every photo is saved', res.files.length === all && /Saved/.test(res.notice?.text ?? ''), { files: res.files.length, all, says: res.notice?.text });
      check('and then it opens', !!(await app.waitFor(() => /Save everything/.test(document.body.innerText) && /1,213|Messages/.test(document.body.innerText) || null, null, 20_000)));
      await sleep(300);
      check('no errors in the window', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 3));
    } finally {
      await app.close();
    }
  },
};
