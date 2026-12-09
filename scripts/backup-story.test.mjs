// Tests for the story told while Back up my iPhone copies files (src/components/backup/BackupStory.tsx):
// the open value exchange in the words agreed with Charles (2026-12-08 and 12-09), the three
// readers carried from start to end, and none of the lines that say nothing is expected.
// Run with: node --test scripts/backup-story.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadTs, root } from './test-helpers/load-ts.mjs';

const { slides } = loadTs('src/components/backup/BackupStory.tsx', {
  stubs: { './story-photos/charles-workshop.jpg': { __esModule: true, default: 'charles-workshop.jpg' } },
});
const story = slides();
const byId = Object.fromEntries(story.map(s => [s.id, s]));
const all = story.map(s => `${s.title}\n${s.sub ?? ''}`).join('\n');

test('it opens with Charles and closes on "You\'re free either way"', () => {
  assert.equal(story[0].id, 'hello');
  assert.match(story[0].title, /Hi, I'm Charles\./);
  const last = story.at(-1);
  assert.equal(last.closing, true);
  assert.equal(last.title, "When you have it, you'll know what it was worth.\nYou're free either way.");
});

test('the three readers are named, shown what they get, recalled, and each asked what theirs is worth', () => {
  const order = ids => ids.map(id => story.findIndex(s => s.id === id));
  const named = order(['careful', 'one-thing', 'record']);
  const done = order(['careful-done', 'one-thing-done', 'record-done']);
  const asked = order(['careful-worth', 'one-thing-worth', 'record-worth']);
  for (const list of [named, done, asked]) {
    assert.ok(list.every(i => i >= 0), 'every reader has their slide');
    assert.deepEqual([...list].sort((a, b) => a - b), list, 'in the same order each time');
  }
  assert.ok(named[2] < done[0] && done[2] < story.findIndex(s => s.id === 'worth-differs') && byId['worth-differs'] && story.findIndex(s => s.id === 'worth-differs') < asked[0]);
  assert.match(byId['worth-differs'].sub, /A copy before a new phone\. A parent's voice\. Proof for a court date\./);
  // Asked in the same words that showed them what they get, so each reader knows which is theirs.
  for (const [ask, cue] of [['careful-worth', 'Being careful?'], ['one-thing-worth', 'Looking for one thing?'], ['record-worth', 'Need a record?']]) {
    assert.ok(byId[ask].title.startsWith(cue), `${ask} starts with "${cue}"`);
    assert.ok(byId[ask.replace('-worth', '-done')].title.startsWith(cue), `the slide that showed them starts with "${cue}" too`);
    assert.match(byId[ask].title, /worth/);
  }
});

test('the expectation is word for word the pay bar\'s, and "free" is said both ways', () => {
  const expectation = byId.expectation;
  assert.equal(expectation.title, "If it gives you value, pay what it's worth to you.");
  assert.equal(expectation.sub, "If it doesn't, tell me why, so I can make it better.");
  const bar = fs.readFileSync(path.join(root, 'src/components/shared/PayBar.tsx'), 'utf8');
  assert.ok(bar.includes("If it gives you value, pay what it's worth to you."), 'the pay bar says the same');
  assert.equal(byId['free-two-ways'].title, "So it's free, in two ways.");
  assert.match(byId['free-two-ways'].sub, /Free to use, and nobody will hold you to paying\. I call it an open value exchange\./);
});

test('what went into it, in Charles\'s words, says "OpenExtract is", not "I wrote"', () => {
  assert.equal(byId.hours.title, "I've put thousands of hours into giving you the most value I can.");
  assert.equal(byId.hours.sub, 'OpenExtract is over 50,000 lines of code, with even more written to test it.');
  assert.ok(story.indexOf(byId.hours) < story.indexOf(byId['worth-differs']), 'before why there\'s no set price');
  assert.doesNotMatch(all, /\bI wrote\b/);
});

test('nothing says nothing is expected, answers for the reader, or makes not paying the norm', () => {
  for (const banned of [/no strings/i, /only if you can/i, /it's yours/i, /don't use it/i, /no hard feelings/i,
    /fewer than|how few|most people don't/i, /Didn't think so/i, /Would you take/i, /\$\d/]) {
    assert.doesNotMatch(all.replace(/I would have to pay \$50 for\./, ''), banned, `no ${banned}`);
  }
  // The one dollar figure is in a user's own words.
  assert.match(byId['quote-fifty'].title, /I would have to pay \$50 for\./);
});

test('every slide is one big line with at most one short line under it', () => {
  for (const s of story) {
    assert.ok(s.title.length <= 120, `${s.id}: the big line stays short (${s.title.length})`);
    if (s.sub) assert.ok(s.sub.length <= 120, `${s.id}: the line under it stays short (${s.sub.length})`);
  }
});
