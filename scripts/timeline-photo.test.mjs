// Tests for a photo on the Timeline (src/components/timeline/TimelineEntryCard.tsx): which ones
// show their picture and open full size. A Live Photo's file is its still picture, but the card
// treated it as a video, with no picture and nothing to click. It never showed while no photo was
// listed as a Live Photo (OE-379).
// Run with: node --test scripts/timeline-photo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

// Just enough of React to call a component once: no effects, so the thumbnail isn't asked for.
const React = {
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useRef: init => ({ current: init }),
  useEffect: () => {},
  useCallback: fn => fn,
  useMemo: fn => fn(),
  memo: component => component,
  createContext: value => ({ Provider: ({ children }) => children, value }),
  useContext: ctx => ctx.value,
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
};

function findAll(tree, test, out = []) {
  if (!tree || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) { tree.forEach(x => findAll(x, test, out)); return out; }
  if (test(tree)) out.push(tree);
  return findAll(tree.props?.children, test, out);
}

function thumbnail(t, kind) {
  t.after(fakeBridge({}).restore);
  const stubs = {
    react: { ...React, default: React, __esModule: true },
    '../voicemail/AmrPlayer': { __esModule: true, default: () => null },
  };
  const Card = loadTs('src/components/timeline/TimelineEntryCard.tsx', { stubs }).default;
  const entry = { // as normalizePhoto (src/hooks/useTimeline.ts) makes it
    id: 'photo-A1', type: 'photo', timestamp: new Date('2026-07-04T12:00:00Z'), contactName: '', contactIdentifier: '',
    photo: { filename: 'IMG_0001.HEIC', fileHash: 'f00d', kind, width: 4032, height: 3024, duration: kind === 'video' ? 12 : 0 },
  };
  const [thumb] = findAll(Card({ entry, udid: 'u1' }), el => el.props && 'fileHash' in el.props && 'kind' in el.props);
  assert.ok(thumb, 'the card draws its thumbnail');
  return { opens: typeof thumb.props.onClick === 'function', drawn: thumb.type(thumb.props) };
}

test('a Live Photo and a screenshot open full size, as any other photo does', t => {
  for (const kind of ['photo', 'live_photo', 'screenshot']) assert.equal(thumbnail(t, kind).opens, true, kind);
  assert.equal(thumbnail(t, 'video').opens, false);
});

test("a Live Photo's thumbnail is drawn as a photo's, not as a video's", t => {
  const looks = kind => JSON.stringify(thumbnail(t, kind).drawn, (k, v) => (typeof v === 'function' ? 'fn' : v));
  assert.equal(looks('live_photo'), looks('photo'));
  assert.notEqual(looks('video'), looks('photo'));
});
