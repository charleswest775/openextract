// Nicknames for iPhones (in-app report OE-364): how the main process cleans and keeps them
// (electron/nicknames.ts), which name the window shows (src/lib/nicknames.ts), and the dialog
// and lists that use them.
// Run with: node --test scripts/nicknames.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadElectronModule } from './test-helpers/electron-env.mjs';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const { cleanNickname, readNicknames, withNickname, NICKNAME_MAX } = loadElectronModule('nicknames').module;

describe('what is kept', () => {
  test('one line of plain text, no longer than the limit', () => {
    assert.equal(cleanNickname("  Sam's\n\tphone  "), "Sam's phone");
    assert.equal(cleanNickname('Evil\u202e\u0000 name'), 'Evil name');
    assert.equal(cleanNickname('José 📱'), 'José 📱');
    assert.equal(Array.from(cleanNickname('📱'.repeat(200))).length, NICKNAME_MAX);
    for (const bad of [undefined, null, 5, {}, [], '   ']) assert.equal(cleanNickname(bad), '');
  });

  test('by iPhone, however its ID is written; two phones keep their own', () => {
    let names = withNickname({}, '00008030-001A2B', 'Front desk');
    names = withNickname(names, '00008030-FFFF', 'Warehouse');
    assert.deepEqual({ ...names }, { '00008030001a2b': 'Front desk', '00008030ffff': 'Warehouse' });
    names = withNickname(names, '00008030001a2b', 'Reception');
    assert.deepEqual(Object.values(names), ['Reception', 'Warehouse']);
    assert.deepEqual(Object.values(withNickname(names, '00008030-001a2b', ' ')), ['Warehouse']);
  });

  test("no iPhone ID changes nothing, and a damaged list is read for what's good", () => {
    assert.deepEqual({ ...withNickname({ a: 'A' }, '', 'B') }, { a: 'A' });
    assert.deepEqual({ ...withNickname({ a: 'A' }, null, 'B') }, { a: 'A' });
    assert.deepEqual({ ...readNicknames({ a: 'A', b: 4, c: '' }) }, { a: 'A' });
    for (const bad of [null, 'x', ['a'], 3]) assert.deepEqual({ ...readNicknames(bad) }, {});
  });
});

describe('which name the window shows', () => {
  const lib = () => loadTs('src/lib/nicknames.ts');

  test("the limit and the ID's form match the main process", () => {
    const { NICKNAME_MAX: max, nicknameOf } = lib();
    assert.equal(max, NICKNAME_MAX);
    const names = withNickname({}, '00008030-001A', 'Front desk');
    assert.equal(nicknameOf(names, '00008030-001a'), 'Front desk');
    assert.equal(nicknameOf(names, '00008030-FFFF'), undefined);
    assert.equal(nicknameOf({}, 'constructor'), undefined);
    assert.equal(nicknameOf(names, undefined), undefined);
  });

  test("the iPhone's own name goes beside a nickname only when it adds something", () => {
    const { nameBesideNickname } = lib();
    assert.equal(nameBesideNickname('Front desk', 'iPhone'), 'iPhone');
    assert.equal(nameBesideNickname('iPhone', 'iPhone'), undefined);
    assert.equal(nameBesideNickname('Front desk', 'Unknown'), undefined);
    assert.equal(nameBesideNickname(undefined, 'iPhone'), undefined);
  });

  test('read once, and a save tells every screen', async t => {
    const bridge = fakeBridge({});
    t.after(bridge.restore);
    let reads = 0;
    bridge.api.nicknames = { get: async () => { reads++; return { a: 'A' }; }, set: async (id, name) => ({ [id]: name }) };
    const { watchNicknames, currentNicknames, saveNickname } = lib();
    let one = 0, two = 0;
    const stop = watchNicknames(() => one++);
    watchNicknames(() => two++);
    await new Promise(r => setImmediate(r));
    assert.deepEqual([reads, one, two, currentNicknames()], [1, 1, 1, { a: 'A' }]);
    stop();
    await saveNickname('a', 'B');
    assert.deepEqual([one, two, currentNicknames()], [1, 2, { a: 'B' }]);
  });
});

describe('on screen', () => {
  const page = (rel, props, names = {}) => {
    const state = { useNicknames: () => udid => names[udid] };
    return renderToStaticMarkup(createElement(loadTs(rel, { stubs: { '../../hooks/useNicknames': state } }).default, props)).replaceAll('&#x27;', "'");
  };
  const row = id => ({ id, type: 'device', name: 'iPhone', subtitle: '', exportCount: 0, lastOpened: '', iosVersion: '27.3', backupDir: `/b/${id}` });

  test('two phones with one name are told apart in the list of backups', t => {
    const bridge = fakeBridge({});
    t.after(bridge.restore);
    const html = page('src/components/home/RecentSessionList.tsx', { sessions: [row('a'), row('b')], onOpenSession() {} }, { a: 'Front desk' });
    assert.match(html, /Front desk<\/span>.*iPhone · iOS 27\.3/s);
    assert.match(html, /aria-label="More for Front desk"/);
    assert.match(html, /aria-label="More for iPhone"/);
  });

  test('and in the list of backups found in a folder', () => {
    const found = id => ({ udid: id, device_name: 'iPhone', product_version: '27.3', last_backup: '', backup_dir: `/b/${id}` });
    const html = page('src/components/shared/BackupChooserDialog.tsx',
      { folder: '/b', backups: [found('a'), found('b')], onChoose() {}, onCancel() {} }, { a: 'Front desk' });
    assert.match(html, /Front desk<\/span>/);
    assert.match(html, /iPhone · iOS 27\.3/);
  });

  test("the dialog says what changes and what doesn't, and how to go back", () => {
    const first = page('src/components/shared/NicknameDialog.tsx', { udid: 'a', ownName: 'iPhone', onClose() {} });
    assert.match(first, /instead of “iPhone” for every backup of this iPhone/);
    assert.match(first, /the iPhone and its backups don't change/);
    assert.doesNotMatch(first, /Leave it empty/);
    const change = page('src/components/shared/NicknameDialog.tsx', { udid: 'a', ownName: 'iPhone', nickname: 'Front desk', onClose() {} });
    assert.match(change, /value="Front desk"/);
    assert.match(change, /Leave it empty to use the iPhone's own name again/);
  });
});
