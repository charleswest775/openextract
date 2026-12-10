// "Pay what it's worth": the app's pay buttons open openextract.app/support/pay, the site's
// "Pay what it's worth" links go to /support, and that page's buttons go to /support/pay, which
// vercel.json redirects to the Stripe payment link. Keeping the link in that one redirect means
// the payment service can change without an app release. These tests keep the pieces pointing
// at each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const site = 'website/static';
// Forward slashes on every OS, so "de/..." matches on Windows too.
const pages = fs.readdirSync(path.join(root, site), { recursive: true }).filter(f => f.endsWith('.html')).map(f => f.split(path.sep).join('/'));

test('the app pays through the site\'s /support/pay redirect', () => {
  const m = read('src/lib/payItForward.ts').match(/export const SUPPORT_PAY_URL = '([^']+)'/);
  assert.ok(m, 'src/lib/payItForward.ts exports SUPPORT_PAY_URL');
  assert.equal(m[1], 'https://www.openextract.app/support/pay');
  assert.ok(fs.existsSync(path.join(root, site, 'support.html')), 'website/static/support.html exists');
});

test('the support page pays through /support/pay', () => {
  const page = read(`${site}/support.html`);
  assert.match(page, /href="\/support\/pay"/);
  assert.match(page, /<link rel="canonical" href="https:\/\/www\.openextract\.app\/support" \/>/);
  assert.match(read(`${site}/sitemap.xml`), /<loc>https:\/\/www\.openextract\.app\/support<\/loc>/);
});

test('/support/pay redirects to a live Stripe payment link', () => {
  const { redirects } = JSON.parse(read(`${site}/vercel.json`));
  const pay = redirects.find(r => r.source === '/support/pay');
  assert.ok(pay, 'vercel.json has a /support/pay redirect');
  assert.equal(pay.permanent, false, 'temporary, so a new link takes effect for people who already followed it');
  // Live links are buy.stripe.com/<code>; test-mode links are buy.stripe.com/test_<code>.
  assert.match(pay.destination, /^https:\/\/buy\.stripe\.com\/(?!test_)[A-Za-z0-9]+$/,
    `${pay.destination} isn't a live Stripe payment link`);
});

test('every amount on the support page has a /support/pay/... redirect to a live Stripe link', () => {
  // $5, $25, $100 and the paid-work rates each get their own path, so each points at its own Stripe
  // link and a link can change without touching the page. $5 shares the pay-what-you-want link
  // (it opens at $5); the others are fixed-price links of their own.
  const page = read(`${site}/support.html`);
  const paths = [...new Set([...page.matchAll(/href="(\/support\/pay\/[^"]+)"/g)].map(m => m[1]))];
  assert.deepEqual(paths.sort(), ['/support/pay/100', '/support/pay/25', '/support/pay/5', '/support/pay/case', '/support/pay/year']);
  const { redirects } = JSON.parse(read(`${site}/vercel.json`));
  for (const p of paths) {
    const r = redirects.find(x => x.source === p);
    assert.ok(r, `vercel.json has a ${p} redirect`);
    assert.equal(r.permanent, false, `${p} is temporary`);
    assert.match(r.destination, /^https:\/\/buy\.stripe\.com\/(?!test_)[A-Za-z0-9]+$/, `${p} → ${r.destination}`);
  }
  const dest = p => redirects.find(x => x.source === p).destination;
  assert.equal(dest('/support/pay/5'), dest('/support/pay'), '$5 opens the pay-what-you-want link');
  const fixed = ['/support/pay/25', '/support/pay/100', '/support/pay/case', '/support/pay/year'].map(dest);
  assert.equal(new Set([...fixed, dest('/support/pay')]).size, 5, 'each fixed amount has its own link');
});

test('every page footer links to the support page', () => {
  const withFooter = pages.filter(f => read(`${site}/${f}`).includes('<li><a href="/about">About</a></li>'));
  assert.ok(withFooter.length > 10);
  for (const f of withFooter) {
    assert.ok(read(`${site}/${f}`).includes('<li><a href="/support">Pay what it\'s worth</a></li>'), `${f} footer`);
  }
});

test('the home page top bar has "Pay what it\'s worth", next to GitHub', () => {
  // The home page has its own design (css/home.css), so it isn't caught by the shared top-bar check below.
  const html = read(`${site}/index.html`);
  assert.match(html, /<a class="top__pay" href="\/support"><svg[^>]*aria-hidden="true">.*?<\/svg><span>Pay what it's worth<\/span><\/a>\s*<a class="top__gh"/);
});

test('every page with the top bar has "Pay what it\'s worth" in it, next to GitHub', () => {
  // The pages in other languages (de/, es/ and so on) say it in their own words, so only the English ones are held to it.
  const withNav = pages.filter(f => read(`${site}/${f}`).includes('class="nav__gh"'));
  assert.ok(withNav.length > 10);
  for (const f of withNav) {
    const html = read(`${site}/${f}`);
    assert.match(html, /<a class="nav__pay" href="\/support" aria-label="[^"]+"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="nav__pay-label">[^<]+<\/span><\/a>\s*<a class="nav__gh"/, `${f} top bar`);
    if (!/^(de|es|fr|it|ja|pt)\//.test(f)) {
      assert.match(html, /<a class="nav__pay" href="\/support" aria-label="Pay what it's worth">.*?<span class="nav__pay-label">Pay what it's worth<\/span>/, `${f} top bar label`);
    }
  }
});

test('the support page suggests $25, and every amount on it is a payment', () => {
  // The open value exchange: no $0 tier, $5 / $25 (suggested) / $100, each a link to its Stripe redirect.
  const page = read(`${site}/support.html`);
  const tiers = [...page.matchAll(/<(a|div) class="pay-tier((?: [^"]*)?)"(?: href="([^"]+)")?>/g)].map(m => ({ tag: m[1], cls: m[2].trim(), href: m[3] }));
  assert.deepEqual(tiers.map(x => x.href), ['/support/pay/5', '/support/pay/25', '/support/pay/100']);
  assert.ok(tiers.every(x => x.tag === 'a'), 'every tier is a pay link');
  assert.deepEqual(tiers.filter(x => x.cls.includes('pay-tier--suggested')).map(x => x.href), ['/support/pay/25']);
  assert.equal((page.match(/class="pay-tier__flag"/g) || []).length, 1, 'one Suggested flag');
});

test('the download pages and the support page state the open value exchange before people use it', () => {
  // "Free" in two ways, then the expectation, both halves (Charles, 2026-12-08). Tags and curly
  // apostrophes are dropped first, so a link inside a line or &rsquo; doesn't hide it.
  for (const f of ['support.html', 'index.html', 'download/mac.html', 'download/windows.html', 'download/linux.html', 'download/linux-appimage.html']) {
    const words = read(`${site}/${f}`).replace(/<[^>]+>/g, '').replaceAll('&rsquo;', "'").replace(/\s+/g, ' ');
    for (const line of ['OpenExtract is free, in two ways.',
      "And you're free: the code is open, nothing is locked, and nobody will hold you to paying.",
      // What went into it, in Charles's words (2026-12-09), as in the backup story.
      "I've put thousands of hours into giving you the most value I can.",
      "isn't worth the same to everyone.",
      "So instead of a price, there's an expectation:",
      // The creed's own words, the same as the app's pay bar and the backup story.
      "If it gives you value, pay what it's worth to you.",
      "If it doesn't, tell me why, so I can make it better.",
      "You're free either way."]) {
      assert.ok(words.includes(line), `${f}: ${line}`);
    }
    // Dropped 2026-12-08: it told people not to use something they're free to use.
    assert.doesNotMatch(words, /don't use it/i, `${f}: no "please don't use it"`);
    // The heart button is at the top of the app up to 0.24 and in a bar along the bottom after,
    // so the site says only that it's in the app.
    assert.doesNotMatch(words, /top of the app/i, `${f}: the heart button is "in the app", not "at the top"`);
  }
});

test('the site, README and store listings say the expectation in the creed\'s words', () => {
  // Older text said "if it gets you what you came for, pay what it was worth to you". The creed
  // says "if it gives you value, pay what it's worth to you; if it doesn't, tell me why". The app's
  // own question after the first save, "Did it get you what you came for?", is a different line
  // and stays. The pages in other languages are checked by hand. Only the newest winget folder
  // counts: the release copies it for the next version, and older ones are already published.
  const winget = fs.readdirSync(path.join(root, 'packaging/winget'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  const listings = ['packaging/chocolatey/openextract.nuspec', 'packaging/flathub/app.openextract.OpenExtract.metainfo.xml',
    `packaging/winget/${winget}/OpenExtract.OpenExtract.locale.en-US.yaml`];
  const files = [...pages.filter(f => !/^(de|es|fr|it|ja|pt)\//.test(f)).map(f => `${site}/${f}`), `${site}/llms.txt`, 'README.md', ...listings];
  const old = [/\b(gets|got) (you|them) what (you|they) came for\b/i, /\bif it gave (you|them) value\b/i];
  for (const f of files) {
    const text = read(f).replace(/\s+/g, ' ');
    for (const re of old) assert.doesNotMatch(text, re, `${f} still says ${re}`);
  }
  for (const f of listings) {
    assert.ok(read(f).replace(/\s+/g, ' ').includes("if it gives you value, pay what it's worth to you; if it doesn't, tell the developer why."), `${f}: the creed's words`);
  }
});

test('"free" stays where people search for it', () => {
  // Charles, 2026-12-08: "Free" is kept, as a double meaning, and for search.
  assert.match(read(`${site}/index.html`), /<title>[^<]*Free[^<]*<\/title>/);
  for (const f of pages.filter(f => !/^(de|es|fr|it|ja|pt)\//.test(f))) {
    const html = read(`${site}/${f}`);
    if (html.includes('class="nav__cta"')) assert.match(html, /class="nav__cta"[^>]*>Get it free</, `${f}: the nav button says "Get it free"`);
  }
});

test('the English site makes none of the old "free, no strings" promises', () => {
  // The old pay message told people paying was an optional extra. Search terms like "free iMazing
  // alternative" are fine; these promises aren't. The pages in other languages are checked by hand.
  const banned = [/no strings/i, /only if (you|they) can/i, /if you can.t, it.s yours/i, /paid for by those who can/i,
    /free for everyone/i, /(cover|covers|covering) someone who can.t/i, /hard feelings/i, /Pay it forward/];
  const files = [...pages.filter(f => !/^(de|es|fr|it|ja|pt)\//.test(f)), 'llms.txt', 'js/home.js'];
  for (const f of files) {
    const text = read(`${site}/${f}`);
    for (const re of banned) assert.doesNotMatch(text, re, `${f} still says ${re}`);
  }
});

test('the app\'s price step pays through its own /support/pay/app/... redirects, tagged so its payments can be told apart', () => {
  // src/lib/payItForward.ts: PRICE_STEP_AMOUNTS and priceStepUrl. Each goes to the same Stripe link
  // as the support page's amount, with client_reference_id=app_save_step (a fixed tag, the same for
  // everyone: nothing about the person). "any" opens the pay-what-you-want link.
  const src = read('src/lib/payItForward.ts');
  const ids = [...src.slice(src.indexOf('PRICE_STEP_AMOUNTS'), src.indexOf('] as const')).matchAll(/id: '([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(ids, ['5', '25', '100', 'any']);
  const { redirects } = JSON.parse(read(`${site}/vercel.json`));
  const dest = p => redirects.find(x => x.source === p)?.destination;
  const same = { 5: '/support/pay/5', 25: '/support/pay/25', 100: '/support/pay/100', any: '/support/pay' };
  for (const id of ids) {
    const r = redirects.find(x => x.source === `/support/pay/app/${id}`);
    assert.ok(r, `vercel.json has a /support/pay/app/${id} redirect`);
    assert.equal(r.permanent, false, `/support/pay/app/${id} is temporary`);
    assert.equal(r.destination, `${dest(same[id])}?client_reference_id=app_save_step`, `/support/pay/app/${id} → ${r.destination}`);
  }
});
