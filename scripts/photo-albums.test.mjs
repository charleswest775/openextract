// Tests for the Photos sidebar (src/lib/photoAlbums.ts, #215): Favorites and Hidden after All
// Photos, albums nested in their folders, shared albums last, and the save button's words.
// Run with: node --test scripts/photo-albums.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { photoSidebar, hasSidebar, saveWhat, saveAllLabel, saveAllHint, savedTitle, albumTitle, albumCount, hiddenCount, foldersOf, ALL_PHOTOS, FAVORITES, HIDDEN } =
  loadTs('src/lib/photoAlbums.ts');

const album = (id, title, extra = {}) => ({ id, title, asset_count: 0, kind: 'user', parent_id: null, ...extra });
// A tree as titles: 'Album', or ['Folder', [...]].
const titles = nodes => nodes.map(n => (n.children.length || n.album.kind === 'folder'
  ? [n.album.title, titles(n.children)]
  : n.album.title));

const LIBRARY = [
  album(ALL_PHOTOS, 'All Photos', { kind: 'smart', asset_count: 900, in_backup: 640 }),
  album(FAVORITES, 'Favorites', { kind: 'smart', asset_count: 12, in_backup: 9 }),
  album(HIDDEN, 'Hidden', { kind: 'smart', asset_count: 3, in_backup: 3 }),
  album('11', 'Darkroom', { kind: 'folder' }),
  album('12', 'Flagged', { parent_id: '11', asset_count: 4 }),
  album('13', 'Rejected', { parent_id: '11', asset_count: 2 }),
  album('14', 'Exported', { kind: 'folder', parent_id: '11' }),
  album('15', 'Prints', { parent_id: '14' }),
  album('16', 'WhatsApp'),
  album('20', 'Family', { kind: 'shared' }),
];

test('Favorites and Hidden come apart from the albums, and All Photos keeps its own count', () => {
  const sidebar = photoSidebar(LIBRARY);
  assert.deepEqual(sidebar.smart.map(a => a.title), ['Favorites', 'Hidden']);
  assert.equal(albumCount(sidebar.allPhotos), 640);
  assert.equal(albumCount(sidebar.smart[0]), 9);
});

test('albums sit inside their folders, folders inside folders, in the order sent', () => {
  assert.deepEqual(titles(photoSidebar(LIBRARY).albums), [
    ['Darkroom', ['Flagged', 'Rejected', ['Exported', ['Prints']]]],
    'WhatsApp',
  ]);
});

test('shared albums are listed on their own', () => {
  assert.deepEqual(photoSidebar(LIBRARY).shared.map(a => a.title), ['Family']);
});

test('a flat list from an older engine shows as before', () => {
  const sidebar = photoSidebar([
    { id: ALL_PHOTOS, title: 'All Photos', asset_count: 5 },
    { id: '1', title: 'Trip', asset_count: 2 },
    { id: '2', title: 'Birthday', asset_count: 1 },
  ]);
  assert.deepEqual(titles(sidebar.albums), ['Trip', 'Birthday']);
  assert.deepEqual([sidebar.smart, sidebar.shared], [[], []]);
  assert.equal(hasSidebar(sidebar), true);
});

test("an album whose folder isn't listed is at the top level", () => {
  assert.deepEqual(titles(photoSidebar([album('12', 'Kept', { parent_id: '99' })]).albums), ['Kept']);
});

test('a loop of folders, which only a damaged library holds, still shows every album', () => {
  const sidebar = photoSidebar([
    album('1', 'A', { kind: 'folder', parent_id: '2' }),
    album('2', 'B', { kind: 'folder', parent_id: '1' }),
    album('3', 'C', { parent_id: '1' }),
  ]);
  const seen = [];
  const walk = nodes => nodes.forEach(n => { seen.push(n.album.title); walk(n.children); });
  walk(sidebar.albums);
  assert.deepEqual(seen.sort(), ['A', 'B', 'C']);
});

test("the backup's own album called All Photos isn't a second All Photos", () => {
  assert.deepEqual(titles(photoSidebar([album('7', ' all photos '), album('8', 'Trip')]).albums), ['Trip']);
});

test('no sidebar for a library with no albums and nothing in Favorites or Hidden', () => {
  const empty = [
    album(ALL_PHOTOS, 'All Photos', { kind: 'smart', asset_count: 0, in_backup: 0 }),
    album(FAVORITES, 'Favorites', { kind: 'smart', in_backup: 0 }),
    album(HIDDEN, 'Hidden', { kind: 'smart', in_backup: 0 }),
  ];
  assert.equal(hasSidebar(photoSidebar(empty)), false);
  empty[2].in_backup = 1;
  assert.equal(hasSidebar(photoSidebar(empty)), true);
});

// "Save these" beside "Save all" made people stop and compare: each says how many, and of what.
const shown = (kinds, kind = 'all') => ({ total: Object.values(kinds).reduce((a, b) => a + b, 0), kinds, kind });
const on = (selected = null, favorites = false) => ({ selected, favorites });

test('the save button says how many it saves, and of what', () => {
  assert.equal(saveWhat(on(), shown({ photo: 170, live_photo: 12, screenshot: 9, video: 14 })), '205 photos and videos');
  assert.equal(saveWhat(on('12'), shown({ photo: 44, video: 1 })), '45 photos and videos');
  assert.equal(saveWhat(on('12'), shown({ video: 1 })), '1 video');
  assert.equal(saveWhat(on(null, true), shown({ photo: 15, video: 2 })), '17 favorites');
  assert.equal(saveWhat(on('12', true), shown({ photo: 1 })), '1 favorite');
  assert.equal(saveWhat(on(HIDDEN), shown({ photo: 5 })), '5 hidden photos');
  assert.equal(saveWhat(on(HIDDEN), shown({ photo: 5, video: 1 })), '6 hidden photos and videos');
});

test('one kind is counted on its own, and Photos means every still picture', () => {
  const kinds = { photo: 170, live_photo: 12, screenshot: 9, video: 14, unknown: 1 };
  assert.equal(saveWhat(on(), shown(kinds, 'video')), '14 videos');
  assert.equal(saveWhat(on(), shown(kinds, 'photo')), '191 photos');
  assert.equal(saveWhat(on(), shown(kinds, 'live_photo')), '12 Live Photos');
  assert.equal(saveWhat(on(), shown(kinds, 'screenshot')), '9 screenshots');
  assert.equal(saveWhat(on(null, true), shown(kinds, 'video')), '14 videos');
  assert.equal(saveWhat(on(HIDDEN), shown(kinds, 'video')), '14 hidden videos');
});

test('the photos picked are what it saves, whatever else is shown', () => {
  assert.equal(saveWhat(on(), shown({ photo: 9 }), 3), '3 selected');
  assert.equal(saveWhat(on('12', true), shown({ video: 9 }, 'video'), 1), '1 selected');
});

test('no number with nothing to count: while a list loads, when it is empty, or when the engine sends no kinds', () => {
  assert.equal(saveWhat(on(), { total: 0, kinds: null, kind: 'all' }), undefined);
  assert.equal(saveWhat(on(), shown({ photo: 9 }, 'video')), undefined);
  assert.equal(saveWhat(on(), { total: 9, kinds: null, kind: 'video' }), undefined);
  assert.equal(saveWhat(on(), { total: 9, kinds: null, kind: 'all' }), '9 photos and videos');
});

// Nobody could tell that "Save 205 photos and videos" leaves the hidden ones out, and "Save all, with 5 hidden"
// put five private pictures on someone's stick: 210 beside 205 shows what the difference is.
test('Save all has the full number, and says the hidden ones are in it', () => {
  assert.equal(saveAllLabel(photoSidebar(LIBRARY)), 'Save all 643, hidden too');
  assert.equal(saveAllHint(photoSidebar(LIBRARY)), 'Every photo and video, with the 3 in Hidden');
  const library = hidden => photoSidebar([
    album(ALL_PHOTOS, 'All Photos', { asset_count: 1300, in_backup: 1205 }), album(HIDDEN, 'Hidden', { asset_count: 1234, in_backup: hidden }),
  ]);
  assert.equal(saveAllLabel(library(1)), `Save all ${(1206).toLocaleString()}, hidden too`);
  // It's there only when some are hidden, and the backup has them
  assert.deepEqual([library(1), library(0), photoSidebar([])].map(hiddenCount), [1, 0, 0]);
});

test('an album a search opens has the folders it is in open too', () => {
  const list = [album('f1', 'Trips', { kind: 'folder' }), album('f2', '2025', { kind: 'folder', parent_id: 'f1' }), album('a', 'Lisbon', { parent_id: 'f2' }), album('b', 'Home')];
  assert.deepEqual([...foldersOf('a', list)].sort(), ['f1', 'f2']);
  assert.equal(foldersOf('b', list).size + foldersOf('gone', list).size, 0);
  // A damaged library: a folder inside itself
  assert.deepEqual([...foldersOf('c', [album('f3', 'Loop', { kind: 'folder', parent_id: 'f3' }), album('c', 'In it', { parent_id: 'f3' })])], ['f3']);
});

test('the saved message names what is open', () => {
  assert.equal(savedTitle(on(), LIBRARY), 'Saved photos and videos');
  assert.equal(savedTitle(on('12'), LIBRARY), 'Saved Flagged');
  assert.equal(savedTitle(on(HIDDEN), LIBRARY), 'Saved Hidden');
  assert.equal(savedTitle(on('404'), LIBRARY), 'Saved photos and videos');
  assert.equal(savedTitle(on(null, true), LIBRARY), 'Saved Favorites');
  assert.equal(savedTitle(on('12', true), LIBRARY), 'Saved Favorites in Flagged');
  assert.equal(albumTitle(on(), LIBRARY), null);
});
