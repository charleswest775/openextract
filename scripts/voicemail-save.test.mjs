// Tests for saving voicemails (src/lib/voicemailSave.ts): what the notice says the files are,
// and what the Voicemail screen says while picking (OE-385).
// Run with: node --test scripts/voicemail-save.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const bridge = fakeBridge({}); // saveData.ts looks for the preload bridge when loaded
const { voicemailSaveDetail: detail, voicemailPickingHint: hint } = loadTs('src/lib/voicemailSave.ts');
bridge.restore();

const saved = (name, more) => detail({ path: `/out/${name}`, file: `/out/${name}/${name}.html`, ...more });

test('the notice says the folder and the page to open in it', () => {
  assert.equal(saved('Voicemails', { exported: 3 }), 'In a new “Voicemails” folder. Open Voicemails.html in it to play them');
  assert.equal(saved('Deleted voicemails', { exported: 1 }),
    'In a new “Deleted voicemails” folder. Open Deleted voicemails.html in it to play it');
  // Windows
  assert.match(detail({ exported: 2, path: 'C:\\Out\\Voicemails (2)', file: 'C:\\Out\\Voicemails (2)\\Voicemails.html' }),
    /^In a new “Voicemails \(2\)” folder\. Open Voicemails\.html in it/);
});

test('a recording that could not be converted, or is not there, is said', () => {
  assert.equal(saved('Voicemails', { exported: 5, not_converted: 1, no_recording: 2 }),
    "In a new “Voicemails” folder. Open Voicemails.html in it to play them. "
    + "1 couldn't be made into an MP3, so it's saved only as the iPhone's own file, in the Original AMR folder. "
    + "2 had no recording in the backup, so they're listed without audio");
  // None can be played there: the notice doesn't promise it
  assert.match(saved('Voicemails', { exported: 5, not_converted: 5 }), /in it to see them/);
  assert.match(saved('Voicemails', { exported: 5, no_recording: 5 }), /in it to see them/);
});

test('picking says how, then how many, and any a search hides', () => {
  assert.match(hint(0), /^Click the voicemails to save/);
  assert.equal(hint(1), '1 voicemail selected');
  assert.equal(hint(3), '3 voicemails selected');
  assert.equal(hint(3, 1), '3 voicemails selected, 1 not in this search');
});
