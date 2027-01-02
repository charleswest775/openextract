// Tests for what a backup knows of but doesn't have, and how to get it (src/lib/missingData.ts), and
// the card on the backup's home page (src/components/explore/MissingDataCard.tsx). The counts come
// from the engine's check_missing (python/missing_data.py). Names and numbers are made up.
// Run with: node --test scripts/missing-data.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, textOf } from './test-helpers/hooks-runtime.mjs';

globalThis.window = { openextract: {} };
const { missingItems, missingVoicemails, voicemailLine, VOICEMAIL_HOW_TO } = loadTs('src/lib/missingData.ts');

const call = (name, date) => ({ contact_name: name, phone_number: '+15550000001', date });
const calls = [call('Mom', '2026-12-20T18:00:00+00:00'), call('Dentist', '2026-11-02T09:30:00+00:00')];
const all = {
  voicemail: { no_recording: 1, calls }, messages: { missing: 2500, total: 9000 },
  whatsapp: { missing: 1, total: 4 }, photos: { missing: 600 },
};

test('a row for each kind something is missing of, and none when nothing is', () => {
  assert.deepEqual(missingItems(all).map(i => [i.kind, i.count]), [['voicemail', 3], ['messages', 2500], ['whatsapp', 1], ['photos', 600]]);
  assert.deepEqual(missingItems(null), []);
  assert.deepEqual(missingItems({}), []);
  assert.deepEqual(missingItems({ voicemail: { no_recording: 0, calls: [] }, messages: { missing: 0, total: 9 }, photos: { missing: 0 } }), []);
});

test('one of something reads as one', () => {
  const [voicemail, whatsapp] = missingItems({ voicemail: { no_recording: 1, calls: [] }, whatsapp: { missing: 1, total: 1 } });
  assert.equal(voicemail.title, '1 voicemail');
  assert.match(voicemail.line, /^It may still play/);
  assert.equal(whatsapp.title, '1 photo or file in WhatsApp');
});

test('Voicemail tells the ones in the list without a recording from the ones that aren\'t in it', () => {
  assert.equal(voicemailLine(undefined), null);
  assert.equal(voicemailLine({ no_recording: 0, calls: [] }), null);
  assert.equal(voicemailLine(all.voicemail), "2 calls left voicemails that aren't in this backup. 1 voicemail here has no recording in this backup.");
  assert.equal(voicemailLine({ no_recording: 0, calls: calls.slice(1) }), "1 call left a voicemail that isn't in this backup.");
  assert.equal(missingVoicemails(all.voicemail), 3);
});

test('every kind ends in a new backup, and says why it is needed', () => {
  for (const { kind, howTo } of missingItems(all)) {
    assert.match(howTo.steps.at(-1), /back up the iPhone again.*open the new backup/i, kind);
    assert.ok(howTo.why.length > 40 && howTo.steps.length >= 2, kind);
    assert.doesNotMatch(JSON.stringify(howTo), /sidecar|manifest|sqlite|\.amr/i, kind);
  }
});

test('voicemails go to On My iPhone: files in iCloud Drive aren\'t in a backup, and Files is where they show', () => {
  const steps = VOICEMAIL_HOW_TO.steps.join(' ');
  assert.match(steps, /Share, then Save to Files\. Choose On My iPhone, not iCloud Drive/);
  assert.match(steps, /Files section/);
});

test('the card opens one kind at a time, voicemail with the calls that left them', () => {
  const { R, mount } = hooksRuntime();
  const Card = loadTs('src/components/explore/MissingDataCard.tsx', { stubs: { react: R } }).default;
  let again = 0;
  const render = mount(Card, { data: all, onNewBackup: () => { again++; } });
  const rows = () => renderToStaticMarkup(render());
  const button = label => find(render(), e => e.type === 'button' && textOf(e).includes(label));

  assert.equal([...rows().matchAll(/aria-expanded="false"/g)].length, 4);
  assert.doesNotMatch(rows(), /data-how-to/);
  button('3 voicemails').props.onClick();
  const open = rows();
  assert.equal([...open.matchAll(/data-how-to/g)].length, 1);
  assert.match(open, /<ol/);
  assert.ok(open.indexOf('Mom') < open.indexOf('Dentist') && open.includes('data-missed-voicemails'));
  button('Back up the iPhone again').props.onClick();
  assert.equal(again, 1);
  button('photos and files in Messages').props.onClick();
  assert.doesNotMatch(rows(), /data-missed-voicemails/);
  assert.match(rows(), /Messages in iCloud/);
});

test('nothing missing, or not known yet, draws nothing', () => {
  const Card = loadTs('src/components/explore/MissingDataCard.tsx').default;
  assert.equal(renderToStaticMarkup(createElement(Card, { data: null })), '');
  assert.equal(renderToStaticMarkup(createElement(Card, { data: {} })), '');
});
