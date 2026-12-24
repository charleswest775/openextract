// Tests for what Back up my iPhone says when the search found no iPhone at all: after a
// second empty search it gives the next steps (cable, hub, Trust, Apple Devices or Finder,
// restart), not the same one line again (autopilot item 79).
// Run with: node --test scripts/no-devices-help.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { noDevicesHelp, countEmptySearches } = loadTs('src/lib/deviceSearch.ts');

test('the first empty search says to connect and unlock, with no list of steps yet', () => {
  const help = noDevicesHelp(1, 'win32');
  assert.match(help.hint, /Connect your iPhone/);
  assert.deepEqual(help.steps, []);
});

test('after two empty searches on Windows, the steps cover the cable, a hub, Trust, Apple Devices and a restart', () => {
  const help = noDevicesHelp(2, 'win32');
  const all = help.steps.join(' ');
  assert.ok(help.steps.length >= 4);
  assert.match(all, /only charge/);
  assert.match(all, /hub/);
  assert.match(all, /Trust/);
  assert.match(all, /Apple Devices/);
  assert.match(all, /restart/i);
  assert.doesNotMatch(all, /Finder/);
});

test('on a Mac the steps say to check Finder, not Apple Devices', () => {
  const all = noDevicesHelp(3, 'darwin').steps.join(' ');
  assert.match(all, /Finder/);
  assert.doesNotMatch(all, /Apple Devices/);
});

test('empty searches are counted in a row; finding a device or a failed search starts again', () => {
  assert.equal(countEmptySearches(0, 0), 1);
  assert.equal(countEmptySearches(1, 0), 2);
  assert.equal(countEmptySearches(2, 1), 0);
  assert.equal(countEmptySearches(2, null), 0);
});
