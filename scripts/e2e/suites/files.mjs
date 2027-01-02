// The Files screen on a backup with files in the Files app: made-up files
// (python/tests/files_backup.py) in a copy of einstein (scripts/e2e/backups.py).
// The home tile, folders, search, opening a file, and every way to save.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch, timing } from '../harness.mjs';

export default {
  name: 'files',
  about: "the Files screen and its saves, on made-up files from the iPhone's Files app",
  needs: ['files'],
  async run({ target, backups, scratch, out }) {
    const b = backups.files;
    const udid = path.basename(b.dir);
    const app = await launch(target);
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      const files = (await app.api('call', 'list_files', { udid })).value?.data?.files ?? [];
      const kept = files.filter(f => !f.is_deleted);
      if (!check('the engine lists the files, one in Recently Deleted', kept.length > 0 && files.length === kept.length + 1, files.length)) return;
      const tiles = await app.homeTiles();
      check('the Files tile counts the files', tiles.Files === kept.length, tiles.Files);

      check('Files opens', await app.open('Files', new RegExp(`\\b${kept.length} files\\b`)));
      await app.page.screenshot({ path: `${out}/files.png` }).catch(() => {});
      const text = await app.text();
      check('every file is listed, and deleted ones apart', kept.every(f => text.includes(f.name))
        && !text.includes(files.find(f => f.is_deleted).name), text.slice(0, 600));

      // Every save, by what lands in the folder
      const saved = async (name, button, want, opts) => {
        const dir = path.join(scratch, 'files', name.replace(/\W+/g, '-'));
        const res = await app.exportTo(dir, button, 'originals', opts);
        timing(`save files: ${name}`, res.ms ?? 0);
        const sizes = res.files.map(f => fs.statSync(path.join(dir, f)).size).sort((x, y) => x - y);
        const wanted = want.map(f => f.size).sort((x, y) => x - y);
        check(`Files: ${name}`, res.clicked && res.notice?.kind === 'status' && /^Saved/.test(res.notice.text)
          && JSON.stringify(sizes) === JSON.stringify(wanted), { notice: res.notice?.text, files: res.files, wanted });
        return res.files;
      };
      const all = await saved('Save all', 'Save all', files);
      check('Save all keeps the iPhone\'s folders', all.includes('Files/Trips/Budget.csv')
        && all.includes('Files/Recently Deleted/Old drafts/Draft 1.txt'), all);
      await app.eval(() => document.querySelector('nav[aria-label=Folders] button[title="Trips"]')?.click());
      await app.waitForText(/Trips\s+4 files/, 5_000);
      const trips = kept.filter(f => f.folder === 'Trips' || f.folder.startsWith('Trips/'));
      const buttons = await app.eval(() => [...document.querySelectorAll('[data-save-buttons] button')].map(b => b.textContent.trim()));
      check('on a folder there is one Save, which says how many', buttons.join() === `Save ${trips.length} files`, buttons);
      await saved('Save on a folder', buttons[0], trips);
      const one = await saved('one file', () => app.eval(() => {
        const el = document.querySelector('button[aria-label=\'Save "Budget.csv"\']');
        el?.click();
        return !!el;
      }), files.filter(f => f.name === 'Budget.csv'));
      check('one file goes straight into the folder', one.length === 1 && one[0] === 'Budget.csv', one);

      await app.open('Save to this computer', /Copy what's in this backup/);
      await saved('from Save to this computer', () => app.eval(() => {
        const row = [...document.querySelectorAll('li')].find(li => li.innerText.trim().startsWith('Files'));
        const el = [...(row?.querySelectorAll('button') ?? [])].find(x => x.textContent.trim() === 'Save');
        el?.click();
        return !!el;
      }), files);
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
    } finally {
      await app.close();
    }
  },
};
