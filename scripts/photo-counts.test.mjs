// Tests for the wording about photos only in iCloud (src/lib/photoCounts.ts, #106).
// photoExportSummary takes export_photos' result: { exported, errors, not_in_backup, output_dir }.
// Run with: node --test scripts/photo-counts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTs } from './test-helpers/load-ts.mjs';
import { enUS } from './test-helpers/time-zones.mjs';

const {
  moreOnlyInIcloud, allOnlyInIcloud, photoExportSummary, moreMissingFromFolder, noPhotosHere, ICLOUD_PHOTOS_HOW_TO,
  photoSaveWhere, photoSaveDetail, photoSavePath, photosHomeLine, editsNotInBackup,
} = loadTs('src/lib/photoCounts.ts');
const require = createRequire(import.meta.url);
const { KNOWN_FIXES } = require('../website/static/api/_lib/known-fixes.js');

const n = x => x.toLocaleString();

test('one photo reads in the singular', () => {
  assert.equal(moreOnlyInIcloud(1), "1 more is only in iCloud, so this backup doesn't have it.");
  assert.equal(allOnlyInIcloud(1), "The 1 photo here is only in iCloud, so this backup doesn't have it.");
});

test('more than one reads in the plural, with the count grouped for the locale', () => {
  assert.equal(moreOnlyInIcloud(2), "2 more are only in iCloud, so this backup doesn't have them.");
  assert.equal(moreOnlyInIcloud(5700), `${n(5700)} more are only in iCloud, so this backup doesn't have them.`);
  assert.equal(allOnlyInIcloud(48213), `All ${n(48213)} photos here are only in iCloud, so this backup doesn't have them.`);
});

test('English digit grouping', { skip: !enUS && 'needs an en-US locale' }, () => {
  assert.equal(moreOnlyInIcloud(5700), "5,700 more are only in iCloud, so this backup doesn't have them.");
  assert.equal(allOnlyInIcloud(1_234_567), "All 1,234,567 photos here are only in iCloud, so this backup doesn't have them.");
  assert.equal(photoExportSummary({ exported: 300, errors: 3, not_in_backup: 5700 }),
    "300 exported · 5,700 only in iCloud, not in this backup · 3 couldn't be copied");
});

test('the export summary leaves out what is zero', () => {
  assert.equal(photoExportSummary({ exported: 12, errors: 0, not_in_backup: 0, output_dir: '/tmp/x' }), '12 exported');
  assert.equal(photoExportSummary({ exported: 12, errors: 0 }), '12 exported');
  assert.equal(photoExportSummary({ exported: 0, errors: 0, not_in_backup: 0 }), '0 exported');
  assert.equal(photoExportSummary({ exported: 0, errors: 2, not_in_backup: 0 }), "0 exported · 2 couldn't be copied");
  assert.equal(photoExportSummary({ exported: 10, errors: 0, not_in_backup: 4 }), '10 exported · 4 only in iCloud, not in this backup');
});

test('the export summary says which photos stayed HEIC in a save as JPEGs', () => {
  assert.equal(photoExportSummary({ exported: 12, errors: 0, kept_heic: 0 }), '12 exported');
  assert.equal(photoExportSummary({ exported: 12, errors: 0, kept_heic: 1 }), "12 exported · 1 couldn't be made a JPEG, so it's saved as HEIC");
  assert.equal(photoExportSummary({ exported: 12, errors: 1, kept_heic: 3 }),
    "12 exported · 3 couldn't be made JPEGs, so they're saved as HEIC · 1 couldn't be copied");
});

test('the export summary with every part, in that order', () => {
  const s = photoExportSummary({ exported: 31_000, errors: 1_250, not_in_backup: 250_000 });
  assert.equal(s, `${n(31_000)} exported · ${n(250_000)} only in iCloud, not in this backup · ${n(1_250)} couldn't be copied`);
});

// Edited photos: their originals are beside them in a save of everything, so there are more files than photos
test('the export summary says why there are more files than photos, and which edits it had not got', () => {
  const edited = more => photoExportSummary({ exported: 210, errors: 0, ...more });
  assert.equal(edited({ originals: 1 }), '210 exported · 1 original beside the edited one');
  assert.equal(edited({ originals: 3, already_there: 210 }), '0 exported · 210 were already in that folder · 3 originals beside the edited ones');
  assert.equal(edited({ edits_not_in_backup: 1 }), "210 exported · 1 edited one as it was taken, as the edit isn't in this backup");
  assert.equal(edited({ edits_not_in_backup: 2 }), "210 exported · 2 edited ones as they were taken, as the edits aren't in this backup");
  assert.equal(edited({ originals: 3, originals_not_copied: 1 }), "210 exported · 3 originals beside the edited ones · 1 original couldn't be copied");
  assert.equal(edited({ originals: 0, originals_not_copied: 0, edits_not_in_backup: 0 }), '210 exported');
  assert.equal(editsNotInBackup(1), "1 was edited on the iPhone, but the edit isn't in this backup, so it's shown as it was taken.");
  assert.match(editsNotInBackup(4), /^4 were edited on the iPhone, but the edits aren't in this backup, so they're shown/);
});

// Photos the backup lists but whose files aren't in its folder (OE-102): left out of the grid,
// and not called iCloud-only, because they aren't.
test('photos missing from the folder: under the title, one and many', () => {
  assert.equal(moreMissingFromFolder(1), "1 more is missing from the backup's folder, though the backup lists it.");
  assert.equal(moreMissingFromFolder(1200), `${n(1200)} more are missing from the backup's folder, though the backup lists them.`);
});

test('in place of the grid: missing from the folder, only in iCloud, or both', () => {
  assert.equal(noPhotosHere(0, 0), undefined);
  assert.equal(noPhotosHere(0, 6000), allOnlyInIcloud(6000));
  assert.equal(noPhotosHere(1, 0), "The 1 photo here is missing from the backup's folder, though the backup lists it.");
  assert.equal(noPhotosHere(1200, 0), `All ${n(1200)} photos here are missing from the backup's folder, though the backup lists them.`);
  assert.equal(noPhotosHere(1200, 4),
    `None of the photos here are in the backup's folder: ${n(1200)} are missing from it, though the backup lists them, and 4 are only in iCloud.`);
  assert.equal(noPhotosHere(1, 1),
    "None of the photos here are in the backup's folder: 1 is missing from it, though the backup lists it, and 1 is only in iCloud.");
});

// Saving into a folder used before copies only what isn't there yet (#315); the notice says so (OE-193).
test('the export summary says how many were already in the folder', () => {
  assert.equal(photoExportSummary({ exported: 12, already_there: 12, errors: 0 }), '0 exported · 12 were already in that folder');
  assert.equal(photoExportSummary({ exported: 13, already_there: 1, errors: 0 }), '12 exported · 1 was already in that folder');
  assert.equal(photoExportSummary({ exported: 12, already_there: 0, errors: 0 }), '12 exported');
  assert.equal(photoExportSummary({ exported: 40, already_there: 1200, errors: 2, not_in_backup: 5 }).split(' · ').length, 4);
});

test('English digit grouping in what was already there', { skip: !enUS && 'needs an en-US locale' }, () => {
  assert.equal(photoExportSummary({ exported: 1240, already_there: 1200, errors: 2, not_in_backup: 5700 }),
    "40 exported · 1,200 were already in that folder · 5,700 only in iCloud, not in this backup · 2 couldn't be copied");
});

test('the export summary says how many were missing from the folder', () => {
  assert.equal(photoExportSummary({ exported: 0, errors: 0, not_in_backup: 0, missing_from_folder: 1200 }),
    `0 exported · ${n(1200)} missing from the backup's folder`);
  assert.equal(photoExportSummary({ exported: 300, errors: 3, not_in_backup: 5700, missing_from_folder: 12 }),
    `300 exported · ${n(5700)} only in iCloud, not in this backup · 12 missing from the backup's folder · 3 couldn't be copied`);
});

test('how to get the ones only in iCloud: the setting the help answer names, then a new backup', () => {
  const answer = KNOWN_FIXES.find(f => f.id === 'pictures-only-in-icloud').text;
  const howTo = [ICLOUD_PHOTOS_HOW_TO.why, ...ICLOUD_PHOTOS_HOW_TO.steps, ICLOUD_PHOTOS_HOW_TO.also].join(' ');
  for (const step of ['Download and Keep Originals', 'Settings > your name > iCloud > Photos', 'iPhone Storage', 'iCloud.com']) {
    assert.ok(howTo.includes(step), step);
    assert.ok(answer.includes(step), `the help answer says it too: ${step}`);
  }
  assert.match(howTo, /back up the iPhone again/);
  assert.match(howTo, /Shared Albums are never in a backup/);
});

// A picked set (an album, some dates, one kind, the photos ticked) is in one folder named for it.
test('a picked set: the notice names its folder, and the folder button opens it', () => {
  const made = { exported: 14, errors: 0, folders: [], output_dir: '/Users/me/Desktop', folder: '/Users/me/Desktop/Videos', folder_is_new: true };
  assert.equal(photoSaveDetail(made), "14 exported. They're in a new folder called “Videos”, inside the folder you chose.");
  assert.equal(photoSavePath('/Users/me/Desktop', made), '/Users/me/Desktop/Videos');
  assert.equal(photoSaveWhere({ ...made, exported: 1 }), "It's in a new folder called “Videos”, inside the folder you chose.");
  const windows = { ...made, output_dir: 'E:\\', folder: 'E:\\Photos and videos, Aug 2025' };
  assert.equal(photoSaveWhere(windows), "They're in a new folder called “Photos and videos, Aug 2025”, inside the folder you chose.");
  assert.equal(photoSavePath('E:\\', windows), 'E:\\Photos and videos, Aug 2025');
});

test('saving a set again: the folder it was in, or the one chosen when that is it', () => {
  const again = { exported: 14, already_there: 14, errors: 0, output_dir: '/Users/me/Desktop', folder: '/Users/me/Desktop/Videos', folder_is_new: false };
  assert.equal(photoSaveDetail(again),
    "0 exported · 14 were already in that folder. They're in the folder “Videos”, inside the folder you chose.");
  assert.equal(photoSaveWhere({ ...again, output_dir: '/Users/me/Desktop/Videos/' }), "They're in “Videos”, the folder you chose.");
});

test('a set none of which could be saved has no folder to name', () => {
  const none = { exported: 0, errors: 3, output_dir: '/x', folder: null, folder_is_new: true };
  assert.equal(photoSaveDetail(none), "0 exported · 3 couldn't be copied");
  assert.equal(photoSavePath('/x', none), '/x');
});

test('the Photos tile says how many of its number are videos', () => {
  assert.equal(photosHomeLine({ photo: 170, live_photo: 12, screenshot: 9, video: 14 }), '191 photos, 14 videos');
  assert.equal(photosHomeLine({ photo: 1, video: 1 }), '1 photo, 1 video');
  assert.equal(photosHomeLine({ video: 3 }), '3 videos');
  assert.equal(photosHomeLine({ photo: 170 }), undefined); // then it's the dates, as before
  assert.equal(photosHomeLine({}), undefined);
});

test('a folder for each album: the notice says so, and why there are more files than photos', () => {
  const albums = { exported: 210, in_several: 11, errors: 0, folders: ['Mom', 'Not in an album'], output_dir: '/Users/me/Desktop', folder: '/Users/me/Desktop/Photos by album', folder_is_new: true };
  assert.equal(photoSaveDetail(albums), "210 exported · 11 in more than one album, with a copy in each. They're in a new folder called “Photos by album”, inside the folder you chose, with a folder for each album.");
  assert.equal(photoSavePath('/Users/me/Desktop', albums), '/Users/me/Desktop/Photos by album');
  assert.equal(photoExportSummary({ exported: 3, in_several: 0, errors: 0 }), '3 exported');
});

test('one folder asked for, where an earlier save put the library by month: it says it went on that way', () => {
  assert.equal(photoSaveDetail({ exported: 300, already_there: 290, errors: 0, folders: ['2019/03', '2026/12'], kept_months: true }),
    "10 exported · 290 were already in that folder. Inside the folder you chose, they're in folders by year and month, 2019/03 to 2026/12, as an earlier save put them.");
});

// By year and month, inside the folder chosen: someone who opened that folder saw only "2026" and
// thought nothing was saved (OE-359). The notice says where they are, and its folder button opens
// the one folder when they're all in one.
test('a save says which year and month folders the photos are in', () => {
  assert.equal(photoSaveWhere({ exported: 22, errors: 0, folders: ['2026/12'] }),
    "Inside the folder you chose, they're in 2026/12.");
  assert.equal(photoSaveWhere({ exported: 1, errors: 0, folders: ['2026/12'] }),
    "Inside the folder you chose, it's in 2026/12.");
  assert.equal(photoSaveWhere({ exported: 300, errors: 0, folders: ['2019/03', '2024/07', '2026/12'] }),
    "Inside the folder you chose, they're in folders by year and month, 2019/03 to 2026/12.");
  assert.equal(photoSaveWhere({ exported: 30, errors: 0, folders: ['2019/03', '2026/12', 'Unknown Date'] }),
    "Inside the folder you chose, they're in folders by year and month, 2019/03 to 2026/12, and in Unknown Date for those with no date.");
  assert.equal(photoSaveWhere({ exported: 3, errors: 0, folders: ['2026/12', 'Unknown Date'] }),
    "Inside the folder you chose, they're in 2026/12, and in Unknown Date for those with no date.");
  assert.equal(photoSaveWhere({ exported: 3, errors: 0, folders: ['Unknown Date'] }),
    "Inside the folder you chose, they're in Unknown Date, as they have no date.");
});

test('nothing about folders when none were used', () => {
  assert.equal(photoSaveWhere({ exported: 0, errors: 2, folders: [] }), undefined);
  assert.equal(photoSaveWhere({ exported: 12, errors: 0 }), undefined);
});

test('the notice detail is the counts, then where they are', () => {
  assert.equal(photoSaveDetail({ exported: 22, errors: 0, folders: ['2026/12'] }),
    "22 exported. Inside the folder you chose, they're in 2026/12.");
  assert.equal(photoSaveDetail({ exported: 12, errors: 0 }), '12 exported');
});

test("the folder button opens the one folder they're all in, else the folder chosen", () => {
  assert.equal(photoSavePath('C:\\Users\\me\\Pictures', { exported: 22, errors: 0, folders: ['2026/12'] }),
    'C:\\Users\\me\\Pictures\\2026\\12');
  assert.equal(photoSavePath('D:\\', { exported: 3, errors: 0, folders: ['Unknown Date'] }), 'D:\\Unknown Date');
  assert.equal(photoSavePath('/Users/me/Pictures/', { exported: 22, errors: 0, folders: ['2026/12'] }), '/Users/me/Pictures/2026/12');
  assert.equal(photoSavePath('/Users/me/Pictures', { exported: 22, errors: 0, folders: ['2026/11', '2026/12'] }), '/Users/me/Pictures');
  assert.equal(photoSavePath('/Users/me/Pictures', { exported: 0, errors: 0, folders: [] }), '/Users/me/Pictures');
});
