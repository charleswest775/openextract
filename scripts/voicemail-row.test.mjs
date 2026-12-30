// Tests for src/lib/voicemailRow.ts: the line under a voicemail, and what Deleted says about
// recordings the iPhone kept no details of (in-app report OE-389).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const { voicemailWhen, recordingsOnlyNote } = loadTs('src/lib/voicemailRow.ts');
const { formatDate, formatDateTime } = loadTs('src/lib/dates.ts');

const DATE = '2024-07-06T18:48:12+00:00';

test('a voicemail says when it came in and how long it is', () => {
  assert.equal(voicemailWhen({ date_received: DATE, duration: 65 }), `${formatDateTime(DATE)} · 1:05`);
  // The deleted table still knew this one: it reads like any other
  assert.equal(voicemailWhen({ date_received: DATE, duration: 65, recording_only: true, file_date: '' }), `${formatDateTime(DATE)} · 1:05`);
});

test("only a recording: the file's date is called the file's", () => {
  assert.equal(voicemailWhen({ date_received: '', duration: 31, recording_only: true, file_date: DATE }),
    `Date not known · 0:31 · recording's file dated ${formatDate(DATE)}`);
  assert.equal(voicemailWhen({ date_received: '', duration: 31, recording_only: true, file_date: '' }), 'Date not known · 0:31');
  assert.equal(voicemailWhen({ date_received: '', duration: 31 }), '0:31');
});

test('Deleted counts the ones with no caller or date, and says nothing when there are none', () => {
  const known = { date_received: DATE, duration: 5, recording_only: true };
  const unknown = { date_received: '', duration: 5, recording_only: true };
  assert.equal(recordingsOnlyNote([known, { date_received: DATE, duration: 5 }]), undefined);
  assert.match(recordingsOnlyNote([known, unknown]), /^1 is only a recording/);
  assert.match(recordingsOnlyNote([unknown, unknown, known]), /^2 are only recordings/);
});
