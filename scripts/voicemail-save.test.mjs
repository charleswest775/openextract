// Tests for saving voicemails (src/lib/voicemailSave.ts): what the notice says the files are.
// Run with: node --test scripts/voicemail-save.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const bridge = fakeBridge({}); // saveData.ts looks for the preload bridge when loaded
const { voicemailSaveDetail: detail } = loadTs('src/lib/voicemailSave.ts');
bridge.restore();

const saved = (name, more) => detail({ path: `/out/${name}`, file: `/out/${name}/${name}.html`, ...more });

test('the notice says how many sound files there are, of which kind, and the folder', () => {
  assert.equal(saved('Voicemails', { exported: 3 }), '3 MP3 files, in a new “Voicemails” folder');
  assert.equal(saved('Deleted voicemails', { exported: 1 }), '1 MP3 file, in a new “Deleted voicemails” folder');
  // Windows
  assert.match(detail({ exported: 2, path: 'C:\\Out\\Voicemails (2)', file: 'C:\\Out\\Voicemails (2)\\Voicemails.html' }),
    /^2 MP3 files, in a new “Voicemails \(2\)” folder$/);
});

test('a recording that could not be converted, or is not there, is said', () => {
  assert.equal(saved('Voicemails', { exported: 5, not_converted: 1, no_recording: 2 }),
    "2 MP3 files, in a new “Voicemails” folder. "
    + "1 couldn't be made into an MP3, so it's saved only as the iPhone's own file, in the Original AMR folder. "
    + "2 had no recording in the backup, so they're listed without audio");
  // Only the iPhone's own files, or no sound at all: the notice promises no MP3
  assert.match(saved('Voicemails', { exported: 5, not_converted: 5 }), /^5 AMR files, in a new “Voicemails” folder\. 5 couldn't/);
  assert.match(saved('Voicemails', { exported: 5, no_recording: 5 }), /^In a new “Voicemails” folder\. 5 had no recording/);
});
