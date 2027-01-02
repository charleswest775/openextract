// Tests for the folder a picked set of photos is saved in (src/lib/photoFolder.ts): named for what
// was picked, the same each time for the same set, as the engine finds an earlier save by it.
// Run with: node --test scripts/photo-folder.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';
import { enUS, onlyIn, rerunInTimeZones } from './test-helpers/time-zones.mjs';

const { photoSetFolder, rangeWords, savedInto, LIBRARY_FOLDERS } = loadTs('src/lib/photoFolder.ts');

const folder = set => photoSetFolder({
  holds: 'photos and videos', album: null, kind: 'all', from: '', to: '', people: [], match: 'any', ticked: [], ...set,
});
const skip = !enUS && 'needs an en-US locale';

test('All Photos as it is is the whole library, which the Save window asks about', () => {
  assert.equal(folder({}), undefined);
  assert.deepEqual(Object.keys(LIBRARY_FOLDERS), ['one', 'album', 'month'], 'one folder is offered first');
});

test('the library: one folder, one for each album, or by year and month in the folder chosen', () => {
  assert.deepEqual(savedInto(undefined, 'original', 'one'), { folder_structure: 'flat', folder: 'Photos', keep_months: true });
  assert.deepEqual(savedInto(undefined, 'original', 'album'), { folder_structure: 'by_album', folder: 'Photos by album' });
  assert.deepEqual(savedInto(undefined, 'original', 'month'), { folder_structure: 'by_date' });
});

test('a set is in one folder whatever was picked for the library, and JPEGs are apart from the originals', () => {
  for (const library of ['one', 'album', 'month']) assert.deepEqual(savedInto('Videos', 'original', library), { folder_structure: 'flat', folder: 'Videos' });
  assert.equal(savedInto('Yellowstone 2025', 'jpeg', 'one').folder, 'Yellowstone 2025 (JPEG)');
  assert.equal(savedInto(undefined, 'jpeg', 'one').folder, 'Photos (JPEG)');
  assert.equal(savedInto(undefined, 'jpeg', 'album').folder, 'Photos by album (JPEG)');
  assert.equal(savedInto(undefined, 'jpeg', 'month').folder, undefined);
  const long = savedInto('x'.repeat(126), 'jpeg', 'one').folder;
  assert.ok(long.endsWith('x (JPEG)') && long.length <= 100, 'the engine cuts a name at 100: it still says JPEG');
});

test('an album, Favorites and Hidden are named as they are', () => {
  assert.equal(folder({ album: 'Yellowstone 2025', holds: 'photos' }), 'Yellowstone 2025');
  assert.equal(folder({ album: 'Favorites' }), 'Favorites');
  assert.equal(folder({ album: 'Hidden', kind: 'video', holds: 'videos' }), 'Hidden, videos');
  assert.equal(folder({ album: ` ${'Long '.repeat(30)}` }), 'Long '.repeat(10).trim());
});

test('one kind', () => {
  assert.equal(folder({ kind: 'video', holds: 'videos' }), 'Videos');
  assert.equal(folder({ kind: 'live_photo', holds: 'Live Photos' }), 'Live Photos');
  assert.equal(folder({ kind: 'photo', holds: 'photos' }), 'Photos only', "not the whole library's folder");
});

test('people, by name when there are one or two', () => {
  const [karin, theo, noName] = [{ name: 'Karin' }, { name: ' Theo ' }, { name: null }];
  assert.equal(folder({ people: [karin], holds: 'photos' }), 'Photos of Karin');
  assert.equal(folder({ people: [noName] }), 'Photos and videos of an unnamed person');
  assert.equal(folder({ people: [karin, theo], holds: 'photos' }), 'Photos of Karin or Theo');
  assert.equal(folder({ people: [karin, theo], match: 'all', holds: 'photos' }), 'Photos of Karin and Theo together');
  assert.equal(folder({ people: [karin, theo, noName], match: 'all', kind: 'video', holds: 'videos' }), 'Videos of 3 people together');
});

test('people and favorites in an album', () => {
  const people = [{ name: 'Björn' }];
  assert.equal(folder({ album: 'Rügen', people, holds: 'photos' }), 'Rügen, photos of Björn');
  assert.equal(folder({ album: 'Favorites in Rügen' }), 'Favorites in Rügen');
  assert.equal(folder({ album: 'Favorites in Rügen', people, kind: 'video', holds: 'videos' }), 'Favorites in Rügen, videos of Björn');
});

test('dates, as short as they can be said', { skip }, () => {
  assert.equal(rangeWords('2025-08-01', '2025-08-31'), 'Aug 2025');
  assert.equal(rangeWords('2024-02-01', '2024-02-29'), 'Feb 2024');
  assert.equal(rangeWords('2023-02-01', '2023-02-28'), 'Feb 2023');
  assert.equal(rangeWords('2025-06-01', '2025-08-31'), 'Jun to Aug 2025');
  assert.equal(rangeWords('2024-11-01', '2025-01-31'), 'Nov 2024 to Jan 2025');
  assert.equal(rangeWords('2025-01-01', '2025-12-31'), '2025');
  assert.equal(rangeWords('2019-01-01', '2021-12-31'), '2019 to 2021');
  assert.equal(rangeWords('2025-08-14', '2025-08-14'), 'Aug 14, 2025');
  assert.equal(rangeWords('2025-08-03', '2025-08-17'), 'Aug 3 to Aug 17, 2025');
  assert.equal(rangeWords('2024-12-20', '2025-01-03'), 'Dec 20, 2024 to Jan 3, 2025');
  assert.equal(rangeWords('2025-08-01', ''), 'from Aug 2025');
  assert.equal(rangeWords('2025-08-03', ''), 'from Aug 3, 2025');
  assert.equal(rangeWords('', '2025-08-31'), 'up to Aug 2025');
  assert.equal(rangeWords('', '2025-08-17'), 'up to Aug 17, 2025');
  assert.equal(rangeWords('2025-08-31', '2025-08-01'), 'Aug 2025'); // the wrong way round
  assert.equal(rangeWords('2025-02-30', 'soon'), '');
});

test('dates come after what was picked', { skip }, () => {
  const august = { from: '2025-08-01', to: '2025-08-31' };
  assert.equal(folder(august), 'Photos and videos, Aug 2025');
  assert.equal(folder({ ...august, holds: 'photos' }), 'Photos, Aug 2025');
  assert.equal(folder({ ...august, kind: 'video', holds: 'videos' }), 'Videos, Aug 2025');
  assert.equal(folder({ ...august, album: 'Yellowstone 2025', kind: 'video', holds: 'videos' }), 'Yellowstone 2025, videos, Aug 2025');
  assert.equal(folder({ ...august, people: [{ name: 'Karin' }], holds: 'photos' }), 'Photos of Karin, Aug 2025');
});

test('photos ticked: when they were taken, whatever else is on screen', { skip: skip || onlyIn('America/Los_Angeles') }, () => {
  const at = (...dates) => ({ ticked: dates.map(date_created => ({ date_created })), holds: 'photos', album: 'Trip', from: '2020-01-01' });
  assert.equal(folder(at('2025-08-14T18:00:00+00:00')), 'Selected photos, Aug 14, 2025');
  // 3 AM on the 15th in UTC is still the 14th here
  assert.equal(folder(at('2025-08-14T18:00:00+00:00', '2025-08-15T03:00:00+00:00')), 'Selected photos, Aug 14, 2025');
  assert.equal(folder(at('2025-08-20T18:00:00+00:00', '2025-08-02T18:00:00+00:00', null)), 'Selected photos, Aug 2025');
  assert.equal(folder(at('2025-06-20T18:00:00+00:00', '2025-08-02T18:00:00+00:00')), 'Selected photos, Jun to Aug 2025');
  assert.equal(folder(at('2024-06-20T18:00:00+00:00', '2025-08-02T18:00:00+00:00')), 'Selected photos, Jun 2024 to Aug 2025');
  assert.equal(folder({ ...at(null), holds: 'video' }), 'Selected video');
});

rerunInTimeZones(import.meta.url);
