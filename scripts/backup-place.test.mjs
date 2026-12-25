// Tests for electron/backupPlace.ts: the folder Back up my iPhone starts on, and the room there.
// The handler, and remembering the folder of a backup that worked, are tested in main-ipc.test.mjs.
// Run with: node --test scripts/backup-place.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadElectronModule, freshDir } from './test-helpers/electron-env.mjs';

const { module: lib } = loadElectronModule('backupPlace');
const { freeBytesAt, lastBackupFolder, suggestedBackupFolder } = lib;

const HOME = path.resolve('/home/ana');
const USUAL = path.join(HOME, 'iPhone Backups');

test('the first time it is iPhone Backups in the home folder', async () => {
  assert.deepEqual(await suggestedBackupFolder(null, HOME), { folder: USUAL });
});

test('after that it is where the last one went, while that folder is there', async () => {
  const drive = path.resolve('/drive/Backups');
  const state = answer => async () => answer;
  assert.deepEqual(await suggestedBackupFolder(drive, HOME, state('here')), { folder: drive });
  // On a drive that isn't plugged in: said, as the next one would otherwise fill this computer's own.
  assert.deepEqual(await suggestedBackupFolder(drive, HOME, state('unknown')), { folder: USUAL, away: drive });
  assert.deepEqual(await suggestedBackupFolder(drive, HOME, state('gone')), { folder: USUAL }); // deleted
  // The usual folder, even deleted since, is just made again.
  assert.deepEqual(await suggestedBackupFolder(USUAL, HOME, state('unknown')), { folder: USUAL });
});

test("someone updating gets the folder of their newest backup OpenExtract made, never Apple's", async () => {
  const base = freshDir('places');
  const made = (folder, marker) => {
    const dir = path.join(base, folder, '00008110-000A1B2C3D4E5F60');
    fs.mkdirSync(dir, { recursive: true });
    if (marker) fs.writeFileSync(path.join(dir, 'openextract-backup.json'), '{}');
    return { type: 'device', backupDir: dir };
  };
  const finder = made(path.join('MobileSync', 'Backup'), false);
  const ours = made('Mine', true), older = made('Older', true);
  assert.equal(await lastBackupFolder(null, [finder, ours, older]), path.join(base, 'Mine'));
  assert.equal(await lastBackupFolder(null, [finder]), null);
  assert.equal(await lastBackupFolder('/remembered', [ours]), '/remembered');
  for (const nothing of [undefined, null, 'x', [], [null], [{ backupDir: '' }], [{ backupDir: path.parse(base).root }]]) {
    assert.equal(await lastBackupFolder(undefined, nothing), null);
  }
});

test('the marker is the one the engine leaves', () => {
  const engine = fs.readFileSync(new URL('../python/backup_status.py', import.meta.url), 'utf-8');
  const ours = fs.readFileSync(new URL('../electron/backupPlace.ts', import.meta.url), 'utf-8');
  assert.equal(/MARKER_FILE = '([^']+)'/.exec(ours)[1], /MARKER_FILE = "([^"]+)"/.exec(engine)[1]);
});

test("room is the drive's, also for a folder that isn't there yet, and null when it can't be told", async () => {
  const dir = freshDir('room');
  const here = await freeBytesAt(dir), later = await freeBytesAt(path.join(dir, 'not', 'made', 'yet'));
  assert.ok(here > 0);
  assert.ok(Math.abs(here - later) < 5e9, `${here} and ${later} are the same drive`);
  const { module: stuck } = loadElectronModule('backupPlace', { fs: { ...fs, promises: { ...fs.promises, statfs: () => new Promise(() => {}) } } });
  assert.equal(await stuck.freeBytesAt(dir, 20), null); // a network folder that doesn't answer
});
