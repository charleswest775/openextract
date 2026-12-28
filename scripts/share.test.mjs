// Tests for sharing OpenExtract (src/lib/share.ts, ShareButtons.tsx): the post windows the buttons
// open, that only the link is filled in unless the person chose to use their own note, the share card
// "Looks right" or a later save leads to (ExportCheckPrompt.tsx), and the same buttons on the thank-you screen.
// Run with: node --test scripts/share.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const { SHARE_NETWORKS, shareLink } = loadTs('src/lib/share.ts');
const SITE = 'https://www.openextract.app';
const NOTE = 'Got my mum\'s texts back & every photo: 100% worth it + free!\nThank you 💛';

const buttonNamed = (out, name) => find(out, el => el.type === 'button' && textOf(el) === name);
const html = out => renderToStaticMarkup(out).replaceAll('&#x27;', "'");
const opened = bridge => bridge.calls.filter(([m]) => m === 'openExternal').map(([, url]) => url);

// ── The links ────────────────────────────────────────────────────────────────

test('without a note, every network gets the site\'s plain address and nothing else', () => {
  assert.deepEqual(SHARE_NETWORKS.map(n => n.label), ['Facebook', 'WhatsApp', 'X', 'Reddit']);
  const params = id => {
    const { url, pasteNote } = shareLink(id);
    assert.equal(pasteNote, false);
    const u = new URL(url);
    return [u.origin + u.pathname, Object.fromEntries(u.searchParams)];
  };
  assert.deepEqual(params('facebook'), ['https://www.facebook.com/sharer/sharer.php', { u: SITE }]);
  assert.deepEqual(params('whatsapp'), ['https://api.whatsapp.com/send', { text: SITE }]);
  assert.deepEqual(params('x'), ['https://x.com/intent/tweet', { url: SITE }]);
  assert.deepEqual(params('reddit'), ['https://www.reddit.com/submit', { url: SITE }]);
});

test('a note goes along word for word where the network takes words; for Facebook and Reddit it has to be pasted', () => {
  const x = shareLink('x', `  ${NOTE}\n`);
  assert.deepEqual([new URL(x.url).searchParams.get('text'), new URL(x.url).searchParams.get('url'), x.pasteNote], [NOTE, SITE, false]);
  const wa = shareLink('whatsapp', NOTE);
  assert.deepEqual([new URL(wa.url).searchParams.get('text'), wa.pasteNote], [`${NOTE}\n\n${SITE}`, false]);
  assert.doesNotMatch(x.url + wa.url, /\+/, 'spaces as %20: WhatsApp can show a + as it is');
  for (const id of ['facebook', 'reddit']) {
    assert.deepEqual(shareLink(id, NOTE), { url: shareLink(id).url, pasteNote: true });
  }
});

test('a note of only spaces is no note', () => {
  for (const { id } of SHARE_NETWORKS) assert.deepEqual(shareLink(id, ' \n '), shareLink(id));
});

test('a note too long for a link is left out whole and pasted instead, and half an emoji breaks nothing', () => {
  for (const id of ['whatsapp', 'x']) {
    assert.deepEqual(shareLink(id, 'Thank you! '.repeat(400)), { url: shareLink(id).url, pasteNote: true });
    // Emoji take 12 characters each in a link: far fewer fit.
    assert.equal(shareLink(id, '💛'.repeat(200)).pasteNote, true);
    assert.ok(shareLink(id, 'a'.repeat(1500)).url.length <= 2000);
    assert.doesNotThrow(() => shareLink(id, 'cut \ud83d'));
  }
});

// ── The buttons ──────────────────────────────────────────────────────────────

/** ShareButtons on a fake bridge. `clipboard: false` = copying fails. */
function buttons(t, { note, clipboard = true } = {}) {
  const bridge = fakeBridge({ openExternal: () => {}, copyText: async () => { if (!clipboard) throw new Error('no clipboard'); } });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const ShareButtons = loadTs('src/components/shared/ShareButtons.tsx', { stubs: { react: R } }).default;
  const render = mount(ShareButtons, { note });
  return { bridge, render, async click(name) { buttonNamed(render(), name).props.onClick(); await settle(); return html(render()); } };
}

test('a share button opens the post window in the browser, and copies nothing', async t => {
  const b = buttons(t);
  for (const { id, label } of SHARE_NETWORKS) {
    const page = await b.click(label);
    assert.equal(opened(b.bridge).at(-1), shareLink(id).url);
    assert.doesNotMatch(page, /copied/i);
  }
  assert.ok(!b.bridge.calls.some(([m]) => m === 'copyText'));
});

test('every button has a logo of its own that screen readers skip, and a name in words', t => {
  const page = html(buttons(t).render());
  const drawn = [...page.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, inside]) => inside);
  assert.equal(drawn.length, SHARE_NETWORKS.length + 1);
  for (const inside of drawn) assert.match(inside, /<svg[^>]*aria-hidden="true"/);
  assert.equal(new Set(drawn.map(d => d.match(/ d="([^"]+)"/)[1])).size, drawn.length, 'no logo used twice');
  assert.deepEqual(drawn.map(d => d.replace(/<[^>]*>/g, '')), [...SHARE_NETWORKS.map(n => n.label), 'Copy link']);
});

test('Copy link copies the address, never the note', async t => {
  const b = buttons(t, { note: NOTE });
  assert.match(await b.click('Copy link'), />Copied<\/button>/);
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'copyText'), [['copyText', SITE]]);
  assert.deepEqual(opened(b.bridge), []);
});

test('Facebook with a note: the note is copied before the browser opens, and it says to paste it', async t => {
  const b = buttons(t, { note: ` ${NOTE} ` });
  assert.match(await b.click('Facebook'), /Your note is copied, so you can paste it into your post\./);
  assert.deepEqual(b.bridge.calls.filter(([m]) => m === 'copyText' || m === 'openExternal'),
    [['copyText', NOTE], ['openExternal', shareLink('facebook').url]]);
  assert.doesNotMatch(await b.click('X'), /is copied/, 'X took the note, so the line goes');
});

test('when the clipboard fails, it still opens and never says it copied', async t => {
  const b = buttons(t, { note: NOTE, clipboard: false });
  assert.doesNotMatch(await b.click('Facebook'), /copied/i);
  assert.equal(opened(b.bridge).length, 1);
  assert.doesNotMatch(await b.click('Copy link'), /copied/i);
});

// ── The card "Looks right" leads to ──────────────────────────────────────────

/** The export check, shown for a save. `offer` is support.offerShare's answer. */
async function exportCheck(t, { offerAsk, offer }) {
  let show = null;
  const bridge = fakeBridge({ openExternal: () => {}, copyText: async () => {} });
  bridge.api.feedback = { onExportCheck: cb => { show = cb; return () => {}; }, optOutOfExportCheck: async () => {} };
  const offers = [];
  const optOuts = [];
  let save = null;
  bridge.api.support = offer === undefined ? {} : {
    offerShare: async (...args) => { offers.push(args); if (offer === 'fails') throw new Error('gone'); return offer; },
    onOfferShare: cb => { save = cb; return () => {}; },
    optOutOfShareCard: async () => { optOuts.push(true); },
  };
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const asks = [];
  const feedback = [];
  let closeOld = null;
  const Prompt = loadTs('src/components/shared/ExportCheckPrompt.tsx', { stubs: {
    react: R,
    './Feedback': { useFeedback: () => ({ openFeedback: req => feedback.push(req) }) },
    '../../lib/payItForward': { showAsk: req => asks.push(req), onExport: cb => { closeOld = cb; return () => {}; } },
  } }).default;
  const render = mount(Prompt, {});
  render();
  if (offerAsk !== undefined) show('messages', offerAsk);
  const page = () => { const out = render(); return out ? html(out) : null; };
  /** A save that brought no other card (share-card:offer). */
  const plainSave = async () => { closeOld(); save(); await settle(); return page(); };
  return { asks, offers, optOuts, feedback, page, show, plainSave, async click(name) { buttonNamed(render(), name).props.onClick(); await settle(); return page(); }, render };
}

test('"Looks right" with the pay ask over: the share card, with no pay button and nothing about what was saved', async t => {
  const c = await exportCheck(t, { offerAsk: false, offer: true });
  const page = await c.click('Looks right');
  assert.match(page, /Know someone who needs this\?/);
  assert.match(page, /Nothing goes out until you send it\./);
  for (const { label } of SHARE_NETWORKS) assert.ok(page.includes(`aria-label="Share on ${label}"`), label);
  assert.match(page, /Copy link</);
  assert.doesNotMatch(page, /Pay|\$|messages/);
  assert.deepEqual(c.asks, []);
  c.render().props.onClose();
  assert.equal(c.page(), null, 'the × closes it');
});

test('"Looks right" leads to the pay ask when that\'s still to come, and sharing isn\'t offered', async t => {
  const c = await exportCheck(t, { offerAsk: true, offer: true });
  assert.equal(await c.click('Looks right'), null);
  assert.deepEqual(c.asks, [{ mode: 'checked', area: 'messages' }]);
  assert.deepEqual(c.offers, [], 'not even asked, so the month isn\'t used up');
});

for (const offer of [false, 'fails', undefined]) {
  test(`"Looks right" just closes the card when sharing isn't due (offerShare: ${offer})`, async t => {
    const c = await exportCheck(t, { offerAsk: false, offer });
    assert.equal(await c.click('Looks right'), null);
    assert.deepEqual(c.asks, []);
  });
}

test('"Something\'s wrong" and "Don\'t ask again" never lead to sharing; the next check starts as a check', async t => {
  const c = await exportCheck(t, { offerAsk: false, offer: true });
  assert.equal(await c.click("Something's wrong"), null);
  assert.deepEqual(c.feedback, [{ kind: 'missing', area: 'messages' }]);
  c.show('photos', false);
  assert.equal(await c.click("Don't ask again"), null);
  assert.deepEqual(c.offers, []);
  c.show('photos', false);
  assert.match(await c.click('Looks right'), /Know someone/);
  c.show('calls', false);
  assert.match(c.page(), /Did that come out right\?/);
});

test('a save that brings no other card shows the share card by itself, with the check turned off or closed', async t => {
  const off = await exportCheck(t, { offer: true });
  assert.equal(off.page(), null);
  assert.match(await off.plainSave(), /Know someone who needs this\?/);
  off.render().props.onClose();
  assert.equal(off.page(), null, 'the × closes it');

  const closed = await exportCheck(t, { offerAsk: false, offer: true });
  closed.render().props.onClose();
  assert.equal(closed.page(), null);
  assert.match(await closed.plainSave(), /Know someone who needs this\?/);

  const ignored = await exportCheck(t, { offerAsk: false, offer: true });
  const page = await ignored.plainSave();
  assert.match(page, /Know someone who needs this\?/, 'still open from the save before');
  assert.doesNotMatch(page, /Did that come out right/);
});

test('a save shows nothing when the share card isn\'t due, or once they said a save came out wrong', async t => {
  for (const offer of [false, 'fails']) {
    const c = await exportCheck(t, { offer });
    assert.equal(await c.plainSave(), null, String(offer));
  }
  const ignored = await exportCheck(t, { offerAsk: false, offer: false });
  assert.equal(await ignored.plainSave(), null, "a question about the save before last isn't left up");
  const wrong = await exportCheck(t, { offerAsk: false, offer: true });
  await wrong.click("Something's wrong");
  assert.equal(await wrong.plainSave(), null);
  assert.deepEqual(wrong.offers, [], 'not even asked, so the month isn\'t used up');
});

test('"Don\'t show this again" closes the share card and remembers it', async t => {
  const c = await exportCheck(t, { offer: true });
  await c.plainSave();
  assert.equal(await c.click("Don't show this again"), null);
  assert.deepEqual(c.optOuts, [true]);
});

// ── The thank-you screen ─────────────────────────────────────────────────────

/** The thank-you form with `note` written, sent. `ok: false` = the send fails. */
async function sendThanks(t, note, { ok = true } = {}) {
  const bridge = fakeBridge({ openExternal: () => {}, copyText: async () => {} });
  t.after(bridge.restore);
  const offers = [];
  bridge.api.support = { offerShare: async (...args) => { offers.push(args); return false; } };
  bridge.api.feedback = {
    savedEmail: async () => '',
    send: async () => (ok ? { ok: true, reference: 'OE-900', knownFixes: [] } : { ok: false, error: 'No connection.' }),
  };
  window.addEventListener = () => {};
  window.removeEventListener = () => {};
  const { R, mount } = hooksRuntime();
  const { FeedbackDialog } = loadTs('src/components/shared/Feedback.tsx', { stubs: { react: R }, expose: ['FeedbackDialog'] });
  const render = mount(FeedbackDialog, { request: { kind: 'thanks', area: 'photos' }, onClose: () => {} });
  render();
  await settle();
  if (note) find(render(), el => el.type === 'textarea').props.onChange({ target: { value: note } });
  buttonNamed(render(), 'Send thanks').props.onClick();
  await settle();
  const share = () => find(render(), el => typeof el.type === 'function' && el.type.name === 'ShareButtons');
  const box = () => find(render(), el => el.type === 'input' && el.props.type === 'checkbox');
  return { offers, render, share, box };
}

test('a sent thank-you has the share buttons, starting without the note until they choose it', async t => {
  const s = await sendThanks(t, NOTE);
  assert.match(html(s.render()), /Thank you\. Charles will read every word\./);
  assert.equal(s.share().props.note, '');
  assert.equal(s.box().props.checked, false);
  s.box().props.onChange({ target: { checked: true } });
  assert.equal(s.share().props.note, NOTE);
  s.box().props.onChange({ target: { checked: false } });
  assert.equal(s.share().props.note, '');
  assert.deepEqual(s.offers, [[true]], 'the share card waits its month from here');
});

test('no note, no offer to use one; a thank-you that didn\'t go out shows no share buttons', async t => {
  const bare = await sendThanks(t, '');
  assert.ok(bare.share());
  assert.doesNotMatch(html(bare.render()), /Start my post/);
  const failed = await sendThanks(t, NOTE, { ok: false });
  assert.equal(failed.share(), undefined);
  assert.deepEqual(failed.offers, []);
});
