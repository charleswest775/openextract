// What the window keeps of a backup goes when another is opened (src/lib/backupCaches.ts): two
// backups of one iPhone use the same numbers for different files (OE-404).
// Run with: node --test scripts/backup-caches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTs } from './test-helpers/load-ts.mjs';

test('another backup clears it, and the same one opened again keeps it unless it was made again', () => {
  const { backupOpened, clearWithBackup } = loadTs('src/lib/backupCaches.ts');
  let cleared = 0;
  clearWithBackup(() => { cleared += 1; });
  backupOpened('/one/phone', '2026-01-01');
  backupOpened('/one/phone', '2026-01-01');
  assert.equal(cleared, 1);
  backupOpened('/two/phone', '2026-01-01');
  assert.equal(cleared, 2);
  backupOpened('/two/phone', '2026-02-01');
  assert.equal(cleared, 3);
});

test('every cache kept outside a screen is one of them', () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const kept = fs.readdirSync(src, { recursive: true, encoding: 'utf-8' }).filter(f => /\.tsx?$/.test(f)).filter(f =>
    // A Map or Set made as the file loads, with nothing in it, is something remembered
    /^(?:export )?const \w+ = new (?:Map|Set)(?:<.*>)?\(\);/m.test(fs.readFileSync(path.join(src, f), 'utf-8')));
  const unregistered = kept.filter(f => !/clearWithBackup\(/.test(fs.readFileSync(path.join(src, f), 'utf-8'))).map(f => f.replaceAll('\\', '/'));
  // Listeners, not anything from a backup (lib/askAi.ts: Ask AI, in builds that carry the add-on)
  assert.deepEqual(unregistered.sort(), ['lib/askAi.ts', 'lib/nicknames.ts', 'lib/saving.ts'].sort(), unregistered.join(', '));
});
