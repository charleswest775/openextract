// The Photos screen's People list on the test persona, whose few placeholder photos carry a People
// album (people, faces, a merged group, a hidden face, a dog) written by ios-backup-core's backupgen.
// Every person is listed with a face and their count; picking one or two filters the grid (any of
// them, or all together); Save saves just those photos; Clear undoes it. An album, the favorites and
// the people stay on together.
import * as path from 'node:path';
import { check, launch, PHOTOS_HEADER as HEADER, sleep } from '../harness.mjs';

export default {
  name: 'photo-people',
  about: "the Photos screen's People list, on a backup whose library has People",
  needs: ['testpersona'],
  async run({ target, backups, out, scratch }) {
    const b = backups.testpersona;
    const key = b.expected;
    const app = await launch(target);
    const shot = name => app.page.screenshot({ path: `${out}/photo-people-${name}.png` }).catch(() => {});
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      // People the list shows: not pets, not groups merged into someone else, with a photo All Photos shows.
      const people = (key.photo_people ?? []).filter(p => !p.pet && !p.merged_into && p.photos.length > 0);
      if (!check('the answer key has a People album', people.length >= 2, key.photo_people)) return;
      const label = p => `${p.name ?? 'Unnamed person'}, ${p.photos.length} ${p.photos.length === 1 ? 'photo' : 'photos'}`;
      const allShown = key.photos.filter(p => !p.trashed).length;

      check('Photos opens', await app.open('Photos', HEADER));
      const rows = await app.waitFor(() => {
        const found = [...document.querySelectorAll('nav button[aria-pressed][aria-label]')].map(b => b.getAttribute('aria-label'));
        return found.length ? found : null;
      }, null, 15_000);
      check('every person is listed with their photo count, and no pet', rows?.length === people.length
        && people.every(p => rows.includes(label(p))), { rows, want: people.map(label) });
      const faces = await app.waitFor(() => {
        const imgs = [...document.querySelectorAll('nav button[aria-pressed] img')];
        return imgs.length && imgs.every(i => i.complete && i.naturalWidth > 0) ? imgs.length : 0;
      }, null, 15_000);
      check('every person has a face thumbnail', faces === people.length, faces);

      const header = async () => Number((await app.text()).match(HEADER)?.[1]?.replace(/,/g, ''));
      // The photos in the grid, each with its picture
      const tiles = async () => {
        const { photos, blank } = await app.walkPhotos();
        return blank === 0 && photos.every(p => p.shows !== 'spinner') ? photos.length : null;
      };
      const pick = async p => { await app.page.click(`nav button[aria-label="${label(p)}"]`); await sleep(600); };
      const pressed = () => app.eval(() => [...document.querySelectorAll('nav button[aria-pressed="true"]')].length);

      // One person
      const [first, second] = people;
      await pick(first);
      check(`picking ${first.name ?? 'an unnamed person'} shows their ${first.photos.length} photos`,
        (await tiles()) === first.photos.length && (await header()) === first.photos.length, { tiles: await tiles(), header: await header() });
      const bar = await app.text();
      const saves = n => `Save ${n} ${n === 1 ? 'photo' : 'photos'}`;
      check('the bar above the grid names them, and Save says how many photos of theirs it saves',
        /Photos of/.test(bar) && bar.includes(saves(first.photos.length)) && (await pressed()) === 1, bar.match(/^Save.*$/gm));
      const said = await app.eval(() => document.querySelector('.sr-only[role=status]')?.textContent);
      check('a screen reader hears whose photos came up, and how many', said?.startsWith(`Photos of ${first.name ?? 'Unnamed person'}: ${first.photos.length} `), said);

      // Two people: any of them, then all together
      await pick(second);
      const either = new Set([...first.photos, ...second.photos]).size;
      const both = first.photos.filter(id => second.photos.includes(id)).length;
      check(`two people: the ${either} photos with either of them`, (await tiles()) === either && /Photos with any of/.test(await app.text()),
        await tiles());
      await app.page.click('button[aria-pressed]:has-text("All together")');
      await sleep(600);
      check(`All together: the ${both} photos with both`, (await tiles()) === both && /Photos with all of/.test(await app.text()),
        await tiles());
      await shot('together');

      // Save saves just those photos
      const dir = path.join(scratch, 'photo-people', 'together');
      const res = await app.exportTo(dir, async () => {
        await app.page.click(`button:has-text("${saves(both)}")`);
        return true;
      });
      const saved = res.files.filter(f => /\.(jpe?g|heic|png)$/i.test(f));
      const names = [first, second].map(p => p.name ?? 'an unnamed person');
      const folders = names.map((n, i) => `Photos of ${n} and ${names[1 - i]} together`);
      check(`Save saves the ${both} photos with both, in a folder named for them`, res.notice?.kind === 'status'
        && /^Saved photos of 2 people together/.test(res.notice.text) && saved.length === both
        && saved.every(f => folders.includes(path.dirname(f))),
        { notice: res.notice?.text?.split('\n').slice(0, 2), files: res.files });

      // Clear goes back to All Photos
      await app.page.click('[aria-label="People picked"] button:has-text("Clear")');
      await sleep(600);
      check('Clear goes back to All Photos', (await pressed()) === 0 && (await tiles()) === allShown
        && !(await app.eval(() => !!document.querySelector('[aria-label="People picked"]'))), await tiles());

      // Someone in an album: both stay on, whichever is picked first
      const row = title => app.page.click(`nav button[title="${title}"]`).then(() => sleep(600));
      const line = () => app.eval(() => document.querySelector('header h1')?.nextSibling?.textContent ?? '');
      const hears = () => app.eval(() => document.querySelector('.sr-only[role=status]')?.textContent);
      const live = key.photos.filter(p => !p.trashed);
      const who = [...people].sort((a, b) => a.photos.length - b.photos.length).find(p => live.some(x => p.photos.includes(x.id) && x.favorite && x.albums.length));
      const loved = live.find(x => who?.photos.includes(x.id) && x.favorite && x.albums.length);
      const album = loved?.albums[0];
      const these = live.filter(p => p.albums.includes(album));
      const theirs = these.filter(p => who.photos.includes(p.id)).length;
      const hearted = these.filter(p => p.favorite).length;
      const name = who.name ?? 'Unnamed person';
      await pick(who);
      await row(album);
      check(`${name} stays on when the album "${album}" is opened: their ${theirs} of its ${these.length}`, theirs < these.length && (await pressed()) === 1
        && (await tiles()) === theirs && (await line()).startsWith(`${album}: ${theirs} photo`) && /Photos of/.test(await app.text()), { tiles: await tiles(), line: await line() });
      check('a screen reader hears who, and in which album', (await hears())?.startsWith(`Photos of ${name} in ${album}: ${theirs} photo`), await hears());
      await shot('in-album');
      const inAlbum = await app.exportTo(path.join(scratch, 'photo-people', 'in-album'), () => app.page.click(`button:has-text("${saves(theirs)}")`).then(() => true));
      check('and Save saves just those, in a folder named for both', inAlbum.files.length === theirs
        && inAlbum.files.every(f => path.dirname(f) === `${album}, photos of ${who.name ?? 'an unnamed person'}`)
        && inAlbum.notice?.text.startsWith(`Saved photos of ${who.name ?? 'an unnamed person'} in ${album}`), { files: inAlbum.files, says: inAlbum.notice?.text });
      await app.page.click('[aria-label="People picked"] button:has-text("Clear")');
      await sleep(600);
      check('Clear takes off only the people: the album stays open', (await pressed()) === 0 && (await tiles()) === these.length && (await line()).startsWith(`${album}: `), await line());
      await row('Favorites');
      check(`Favorites goes on in the album: ${hearted} of its ${these.length}`, (await pressed()) === 1 && (await tiles()) === hearted
        && (await line()).startsWith(`Favorites in ${album}: ${hearted} photo`), { tiles: await tiles(), line: await line() });
      await pick(who);
      check('the album, the favorites and someone, all at once', (await pressed()) === 2 && (await tiles()) === these.filter(p => p.favorite && who.photos.includes(p.id)).length, await tiles());
      await shot('all-three');
      await row('Favorites');
      check('a second click takes Favorites off, and the rest stays', (await pressed()) === 1 && (await tiles()) === theirs && (await line()).startsWith(`${album}: `), await line());
      await app.click('All Photos', { within: 'nav[aria-label=Albums]' });
      await sleep(600);
      check('All Photos takes everything off', (await pressed()) === 0 && (await tiles()) === allShown && /^\d+ photos?$/.test(await line()), await line());
      await shot('list');
    } finally {
      await app.close();
    }
  },
};
