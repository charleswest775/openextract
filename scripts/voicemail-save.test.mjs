// Tests for saving voicemails (src/lib/voicemailSave.ts): what the notice says the files are,
// and what the Voicemail screen says while picking (OE-385).
// Run with: node --test scripts/voicemail-save.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeBridge } from './test-helpers/load-ts.mjs';

const bridge = fakeBridge({}); // saveData.ts looks for the preload bridge when loaded
const { voicemailSaveDetail: detail, voicemailPickingHint: hint } = loadTs('src/lib/voicemailSave.ts');
bridge.restore();

const ORIGINALS = "The iPhone's originals are in the Original AMR folder";

test('the notice says the files are MP3s, and which folders hold spam and deleted ones', () => {
  const say = (voicemail, spam, deleted) => detail({ exported: voicemail + spam + deleted, lists: { voicemail, spam, deleted } });
  assert.equal(say(3, 0, 0), `MP3 files. ${ORIGINALS}`);
  assert.equal(say(0, 2, 0), `MP3 files, in a Spam folder. ${ORIGINALS}`);
  assert.equal(say(0, 0, 2), `MP3 files, in a Deleted folder. ${ORIGINALS}`);
  assert.equal(say(3, 2, 2), `MP3 files, with spam and deleted ones in their own folders. ${ORIGINALS}`);
});

test('a recording that could not be converted, or is not there, is said', () => {
  const lists = { voicemail: 5, spam: 0, deleted: 0 };
  assert.equal(detail({ exported: 5, lists, not_converted: 1, no_recording: 2 }),
    `MP3 files. ${ORIGINALS}. 1 couldn't be made into an MP3, so it's saved only as the iPhone's own file, in the Original AMR folder. `
    + "2 had no recording in the backup, so they're in voicemails.csv without audio");
  // None is an MP3: the notice doesn't promise any
  assert.doesNotMatch(detail({ exported: 5, lists, not_converted: 5 }), /^MP3/);
  assert.doesNotMatch(detail({ exported: 5, lists, no_recording: 5 }), /MP3/);
});

test('picking says how, then how many, and any a search hides', () => {
  assert.match(hint(0), /^Click the voicemails to save/);
  assert.equal(hint(1), '1 voicemail selected');
  assert.equal(hint(3), '3 voicemails selected');
  assert.equal(hint(3, 1), '3 voicemails selected, 1 not in this search');
});
