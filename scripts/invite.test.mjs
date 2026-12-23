// Tests for "Invite friends and family": who the address book offers and the drafts an invite
// opens as (src/lib/invite.ts), the window they're picked in (src/components/explore/InviteDialog.tsx)
// and the button for it once a thank-you is sent (src/components/shared/Feedback.tsx). OpenExtract
// sends nothing: each invite is a draft in the person's own email app or Messages. The components
// run in a small stand-in for React's hooks (as in feedback-email.test.mjs).
// Run with: node --test scripts/invite.test.mjs
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const invite = loadTs('src/lib/invite.ts');

let nextId = 1;
const card = (first, last, { emails = [], phones = [], organization = '' } = {}) => ({
  id: nextId++, first_name: first, last_name: last, display_name: `${first} ${last}`.trim() || organization || 'Unknown',
  organization, phones, emails, note: '',
});
/** What an email app reads from a mailto: link. */
function readMail(url) {
  assert.ok(url.startsWith('mailto:'), url);
  const [to, query] = url.slice('mailto:'.length).split('?');
  const fields = Object.fromEntries(query.split('&').map(p => {
    const at = p.indexOf('=');
    return [p.slice(0, at), p.slice(at + 1)];
  }));
  const list = s => (s ? s.split(',').map(decodeURIComponent) : []);
  return {
    to: list(to), bcc: list(fields.bcc), subject: decodeURIComponent(fields.subject),
    body: 'body' in fields ? decodeURIComponent(fields.body) : null, fields: Object.keys(fields),
  };
}

// ── Who can be invited ───────────────────────────────────────────────────────

describe('inviteesFrom', () => {
  test('people with a name and a way to reach them, most in touch first, then by name', () => {
    const mom = card('Mom', '', { phones: ['+1 (503) 555-0101'] });
    const sam = card('Sam', 'Okafor', { emails: ['sam@example.com'], phones: ['503-555-0102'] });
    const people = invite.inviteesFrom([
      card('Zoe', 'Adler', { emails: ['zoe@example.com'] }), card('Ann', 'Park', { emails: ['ann@example.com'] }), sam, mom,
      card('No', 'Address'), card('', '', { organization: 'Rose City Plumbing', phones: ['+1 503 555 0199'], emails: ['office@example.com'] }),
    ], c => (c === mom ? 900 : c === sam ? 20 : 0));
    assert.deepEqual(people.map(p => p.name), ['Mom', 'Sam Okafor', 'Ann Park', 'Zoe Adler']);
    assert.deepEqual(people[1].ways, [{ kind: 'email', address: 'sam@example.com' }, { kind: 'phone', address: '503-555-0102' }]);
  });

  test('two cards with one name are one person, with each address once and email first', () => {
    const [p, ...rest] = invite.inviteesFrom([
      card('Sam', 'Okafor', { phones: ['+1 503 555 0102'] }),
      card('sam', 'okafor', { phones: ['(503) 555-0102'], emails: ['Sam@example.com', 'sam@example.com', 'sam.work@example.com'] }),
    ]);
    assert.equal(rest.length, 0);
    assert.deepEqual(p.ways.map(w => w.address), ['Sam@example.com', 'sam.work@example.com', '+1 503 555 0102']);
  });

  test('two email addresses that share digits are two addresses', () => {
    const [p] = invite.inviteesFrom([card('Lee', '', { emails: ['lee19840709@example.com', 'lee19840709@example.org'] })]);
    assert.equal(p.ways.length, 2);
  });

  test('addresses that would make a draft go wrong are left out', () => {
    const [p] = invite.inviteesFrom([card('Lee', '', {
      emails: ['lee@example.com,other@example.com', 'lee@example.com;x@example.com', 'not an address', ' lee@example.com '],
      phones: ['911', '1-800-FLOWERS', '503 555 0102 ext. 5', '*86', '503-555-0103,,42#'],
    })]);
    assert.deepEqual(p.ways, [{ kind: 'email', address: 'lee@example.com' }]);
  });
});

test('textNumber: the digits a text needs, whatever way the card writes them', () => {
  assert.equal(invite.textNumber('+1 (503) 555-0101'), '+15035550101');
  assert.equal(invite.textNumber('(503) 555-0101'), '5035550101');
  assert.equal(invite.textNumber('\u202a+44\u00a020 7946 0000\u202c'), '+442079460000', 'the invisible marks iPhone cards carry');
  for (const no of ['72645', '1-800-FLOWERS', '*67 503 555 0101', '', '+1234567890123456']) assert.equal(invite.textNumber(no), null, no);
});

test('greetingFor: a first name, or the whole name when the first isn\'t one by itself', () => {
  const of = (first, last = '') => invite.greetingFor({ first_name: first, last_name: last });
  assert.equal(of('Sam', 'Okafor'), 'Sam');
  assert.equal(of('Mom ❤️'), 'Mom');
  assert.equal(of('Aunt', 'Linda'), 'Aunt Linda');
  assert.equal(of('Dr.', 'Patel'), 'Dr. Patel');
  assert.equal(of('Jo (work)', 'Smith'), 'Jo');
  assert.equal(of('Lucía', 'Navarro'), 'Lucía');
  assert.equal(of("D'Arcy & Mary-Ann"), "D'Arcy & Mary-Ann");
  assert.equal(of('', 'Berg'), 'Berg');
  assert.equal(of('🎸'), '');
  assert.equal(of('503 555 0101'), '', 'a number isn\'t a name');
});

// ── The note and its drafts ──────────────────────────────────────────────────

test('the note: a greeting, plain words, and the plain site address', () => {
  assert.match(invite.INVITE_NOTE, /https:\/\/www\.openextract\.app$/, 'last, and the same for everyone: nothing in it says who sent it');
  assert.equal(invite.inviteText('Sam', ' Hello \n'), 'Hi Sam,\n\nHello');
  assert.equal(invite.inviteText('', 'Hello'), 'Hi,\n\nHello');
  assert.ok(invite.INVITE_NOTE.length < invite.INVITE_NOTE_MAX);
});

describe('emailDraft', () => {
  test('one person: to them, with the subject and the whole note', () => {
    const text = invite.inviteText('Sam', invite.INVITE_NOTE);
    const { url, withoutNote } = invite.emailDraft('app', ['sam+family@example.com'], text);
    const mail = readMail(url);
    assert.equal(withoutNote, false);
    assert.deepEqual([mail.to, mail.bcc, mail.subject], [['sam+family@example.com'], [], invite.INVITE_SUBJECT]);
    assert.equal(mail.body, text.replace(/\n/g, '\r\n'));
    assert.equal(new URL(url).href, url);
  });

  test('several: all in Bcc, so nobody sees the others', () => {
    const mail = readMail(invite.emailDraft('app', ['a@example.com', 'b@example.com'], 'Hi').url);
    assert.deepEqual([mail.to, mail.bcc], [[], ['a@example.com', 'b@example.com']]);
  });

  test('an address or a note can\'t add a field of its own', () => {
    const mail = readMail(invite.emailDraft('app', ['a?cc=x@example.com'], 'Hi&bcc=y@example.com').url);
    assert.deepEqual(mail.fields, ['subject', 'body']);
    assert.deepEqual(mail.to, ['a?cc=x@example.com']);
    assert.equal(mail.body, 'Hi&bcc=y@example.com');
  });

  test('the most people at one time, with the note as it comes, fits in one link', () => {
    const many = Array.from({ length: invite.INVITE_MAX }, (_, i) => `firstname.lastname${i}@example-mail.com`);
    const { url, withoutNote } = invite.emailDraft('app', many, invite.inviteText('', invite.INVITE_NOTE));
    assert.equal(withoutNote, false);
    assert.ok(url.length <= invite.DRAFT_LINK_MAX);
  });

  test('a note too long for a link is left out, never cut short', () => {
    const { url, withoutNote } = invite.emailDraft('app', ['a@example.com'], '友'.repeat(500));
    assert.equal(withoutNote, true);
    assert.equal(readMail(url).body, null);
  });

  test('half an emoji doesn\'t stop the draft', () => {
    assert.equal(readMail(invite.emailDraft('app', ['a@example.com'], 'Hi \ud83c 🌲').url).body, 'Hi  🌲');
  });
});

describe('webmail drafts', () => {
  const text = invite.inviteText('Lucía', 'First & last + 🌲\nhttps://www.openextract.app');
  const crlf = text.replace(/\n/g, '\r\n');
  const many = Array.from({ length: invite.INVITE_MAX }, (_, i) => `firstname.lastname${i}@example-mail.com`);
  const fields = url => Object.fromEntries(new URL(url).searchParams);

  test('Gmail: its compose page, to one person or to several in Bcc', () => {
    const one = invite.emailDraft('gmail', ['sam+family@example.com'], text).url;
    assert.ok(one.startsWith('https://mail.google.com/mail/?view=cm&fs=1&'), one);
    assert.deepEqual(fields(one), { view: 'cm', fs: '1', to: 'sam+family@example.com', su: invite.INVITE_SUBJECT, body: crlf });
    const all = fields(invite.emailDraft('gmail', ['a@example.com', 'b@example.com'], text).url);
    assert.equal(all.to, undefined);
    assert.equal(all.bcc, 'a@example.com,b@example.com');
  });

  test('Outlook.com: the whole mailto: link, since it drops a bcc field of its own', () => {
    for (const to of [['sam+family@example.com'], ['a@example.com', 'b@example.com']]) {
      const { url } = invite.emailDraft('outlook', to, text);
      assert.ok(url.startsWith('https://outlook.live.com/mail/0/deeplink/compose?mailtouri=mailto%3A'), url);
      assert.deepEqual(Object.keys(fields(url)), ['mailtouri']);
      assert.equal(fields(url).mailtouri, invite.emailDraft('app', to, text).url);
    }
  });

  test('Yahoo: to one person only, and the note is copied too', () => {
    const { url } = invite.emailDraft('yahoo', ['sam@example.com'], text);
    assert.ok(url.startsWith('https://compose.mail.yahoo.com/?to='), url);
    assert.deepEqual(fields(url), { to: 'sam@example.com', subject: invite.INVITE_SUBJECT, body: crlf });
    assert.throws(() => invite.emailDraft('yahoo', ['a@example.com', 'b@example.com'], text));
    assert.deepEqual(invite.EMAIL_SERVICES.map(x => [x.id, invite.openToAll(x.id), invite.noteMayBeMissing(x.id)]),
      [['gmail', true, false], ['outlook', true, false], ['yahoo', false, true], ['app', true, false]]);
  });

  test('the most people at one time fit in each one\'s link, and a long note is left out, never cut short', () => {
    for (const service of ['gmail', 'outlook']) {
      const all = invite.emailDraft(service, many, invite.inviteText('', invite.INVITE_NOTE));
      assert.equal(all.withoutNote, false, service);
    }
    for (const { id } of invite.EMAIL_SERVICES) {
      const long = invite.emailDraft(id, ['a@example.com'], '友'.repeat(500));
      assert.equal(long.withoutNote, true, id);
      assert.ok(long.url.length <= invite.DRAFT_LINK_MAX && !/body/.test(decodeURIComponent(long.url)), long.url);
    }
  });

  test('an address can\'t add a field of its own', () => {
    for (const service of ['gmail', 'yahoo']) {
      const f = fields(invite.emailDraft(service, ['a&cc=x@example.com'], 'Hi').url);
      assert.deepEqual([f.to, f.cc], ['a&cc=x@example.com', undefined], service);
    }
  });
});

test('textDraft: the link main.ts lets through, or none for a number that can\'t be texted', () => {
  assert.equal(invite.textDraft('+1 503 555 0101', 'Hi & bye'), 'sms:+15035550101&body=Hi%20%26%20bye');
  assert.equal(invite.textDraft('911', 'Hi'), null);
});

test('inviteHost: only while a backup is open', () => {
  assert.equal(invite.inviteHost(), null);
  const open = () => {};
  const off = invite.setInviteHost(open);
  assert.equal(invite.inviteHost(), open);
  off();
  assert.equal(invite.inviteHost(), null);
});

// ── The window ───────────────────────────────────────────────────────────────

function hooksRuntime() {
  let c = null;
  const effect = (fn, deps) => {
    const k = c.i++;
    const prev = c.slots[k];
    if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))) return;
    c.queue.push({ k, fn, deps });
  };
  const R = {
    useState(init) {
      const own = c, k = c.i++;
      if (!(k in own.slots)) own.slots[k] = { value: typeof init === 'function' ? init() : init };
      const s = own.slots[k];
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useRef(init) {
      const k = c.i++;
      return (c.slots[k] ??= { current: init });
    },
    useEffect: effect, useLayoutEffect: effect,
    useMemo: fn => fn(), useCallback: fn => fn, useContext: x => x?.value,
    createContext: value => ({ value, Provider: 'provider' }),
  };
  function mount(Component, props) {
    const own = { slots: [], i: 0, queue: [] };
    return () => {
      let out;
      c = own;
      own.i = 0;
      try { out = Component(props); } finally { c = null; }
      for (const { k, fn, deps } of own.queue.splice(0)) {
        own.slots[k]?.cleanup?.();
        own.slots[k] = { deps, cleanup: fn() };
      }
      return out;
    };
  }
  return { R, mount };
}

function findAll(tree, match, out = []) {
  if (tree == null || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) { for (const x of tree) findAll(x, match, out); return out; }
  if (match(tree)) out.push(tree);
  return findAll(tree.props?.children, match, out);
}
const words = el => (el == null || typeof el === 'boolean' ? ''
  : typeof el !== 'object' ? String(el)
  : Array.isArray(el) ? el.map(words).join('')
  : words(el.props?.children));
const text = el => words(el).trim();
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

const CARDS = [
  card('Sam', 'Okafor', { emails: ['sam@example.com'], phones: ['+15035550102'] }),
  card('Mom', '', { phones: ['+15035550101'] }),
  card('Ann', 'Park', { emails: ['ann@example.com'] }),
];
const message = (id, name, number) => ({
  id: `message:${id}`, type: 'message', timestamp: '2026-06-01T10:00:00Z', contactName: name, contactIdentifier: number, message: { chatId: 1 },
});

/** The window on a fake bridge. `opens` is whether drafts open, `copies` whether the clipboard works. */
async function dialog(t, { platform = 'darwin', cards = CARDS, entries = [message(1, 'Mom', '+15035550101')], opens = true, copies = true, service = 'app' } = {}) {
  const drafts = [], copied = [], keys = new Set();
  let closed = 0;
  const bridge = fakeBridge({
    openDraft: async url => { drafts.push(url); return opens; },
    copyText: async s => { if (!copies) throw new Error('no clipboard'); copied.push(s); },
  });
  bridge.api.platform = platform;
  t.after(bridge.restore);
  const store = new Map(service ? [['invite-email', service]] : []);
  window.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  window.addEventListener = (type, fn) => { if (type === 'keydown') keys.add(fn); };
  window.removeEventListener = (type, fn) => keys.delete(fn);
  const { R, mount } = hooksRuntime();
  const Dialog = loadTs('src/components/explore/InviteDialog.tsx', { stubs: { react: R } }).default;
  const index = { addressBook: cards, entries };
  const render = mount(Dialog, { index, onClose: () => { closed++; } });
  render();
  const d = {
    drafts, copied, index, store, out: render(),
    get closed() { return closed; },
    rerender() { d.out = render(); },
    buttons: () => findAll(d.out, el => el.type === 'button').map(b => b.props['aria-label'] ?? text(b)),
    button: label => findAll(d.out, el => el.type === 'button' && (el.props['aria-label'] ?? text(el)) === label)[0],
    listed: () => findAll(d.out, el => el.type === 'li').map(li => text(findAll(li, el => el.type === 'span' && /font-medium text-text-primary/.test(el.props.className ?? ''))[0])),
    pick(name) { findAll(d.out, el => el.type === 'li').find(li => text(li).includes(name)).props.children.props.children[0].props.onChange(); d.rerender(); },
    async click(label) {
      const b = d.button(label);
      assert.ok(b, `no "${label}" button among ${d.buttons().join(', ')}`);
      assert.ok(!b.props.disabled, `"${label}" is disabled`);
      b.props.onClick();
      await settle();
      d.rerender();
    },
    get said() { return text(findAll(d.out, el => el.props?.role === 'status')[0]); },
    escape() { for (const fn of [...keys]) fn({ key: 'Escape' }); },
  };
  return d;
}

test('nobody is picked for you, and the people you talk to most come first', async t => {
  const d = await dialog(t);
  assert.deepEqual(d.listed(), ['Mom', 'Ann Park', 'Sam Okafor']);
  assert.ok(findAll(d.out, el => el.type === 'input' && el.props.type === 'checkbox').every(i => i.props.checked === false));
  assert.equal(d.button('Next').props.disabled, true);
});

test('the list doesn\'t move while the backup is still being read', async t => {
  const d = await dialog(t);
  d.index.entries = [1, 2, 3].map(i => message(i, 'Sam Okafor', '+15035550102'));
  d.rerender();
  d.rerender();
  assert.deepEqual(d.listed(), ['Mom', 'Ann Park', 'Sam Okafor']);
});

test('an email invite opens as a draft to that person by name, and says you still have to send it', async t => {
  const d = await dialog(t);
  d.pick('Sam Okafor');
  await d.click('Next');
  await d.click('Open email: Sam Okafor');
  const mail = readMail(d.drafts[0]);
  assert.deepEqual(mail.to, ['sam@example.com']);
  assert.match(mail.body, /^Hi Sam,\r\n/);
  assert.match(d.said, /Look it over there, then send it/);
  assert.deepEqual(d.copied, [], 'the clipboard is left alone when the draft has the note');
});

const ticked = d => findAll(d.out, el => el.props?.['aria-label'] === 'Done' && el.type !== 'button').length;
const choice = d => findAll(d.out, el => el.props?.role === 'radio').filter(b => b.props['aria-checked']).map(text);

test('which email: asked the first time, remembered after, and nothing opens until it\'s picked', async t => {
  const d = await dialog(t, { service: null });
  d.pick('Sam Okafor');
  await d.click('Next');
  assert.deepEqual(choice(d), []);
  await d.click('Open email: Sam Okafor');
  assert.deepEqual([d.drafts, ticked(d)], [[], 0]);
  assert.match(d.said, /First pick which email you use/);

  await d.click('Gmail');
  assert.deepEqual([choice(d), [...d.store]], [['Gmail'], [['invite-email', 'gmail']]]);
  assert.match(renderToStaticMarkup(d.out), /browser&#x27;s history keeps them/);
  await d.click('Open email: Sam Okafor');
  assert.match(d.drafts[0], /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&to=sam@example\.com&/);
  assert.match(d.said, /open in your browser, in Gmail\. Look it over there, then send it/);
  assert.deepEqual([d.copied, ticked(d)], [[], 1]);

  await d.click('Outlook.com');
  assert.equal(ticked(d), 0, 'opened in the other one, so not ticked off');
  const again = await dialog(t, { service: 'outlook' });
  again.pick('Sam Okafor');
  await again.click('Next');
  assert.deepEqual(choice(again), ['Outlook.com']);
  const odd = await dialog(t, { service: 'something-else' });
  odd.pick('Sam Okafor');
  await odd.click('Next');
  assert.deepEqual(choice(odd), []);
});

test('Yahoo: one person at a time, with the note copied in case the email opens without it', async t => {
  const d = await dialog(t, { service: 'yahoo' });
  for (const n of ['Sam Okafor', 'Ann Park']) d.pick(n);
  await d.click('Next');
  assert.equal(d.button('Open one email to all 2'), undefined);
  await d.click('Open email: Ann Park');
  assert.match(d.drafts[0], /^https:\/\/compose\.mail\.yahoo\.com\/\?to=ann@example\.com&/);
  assert.match(d.copied[0], /^Hi Ann,\n/);
  assert.match(d.said, /in Yahoo.*if it isn't in the email, paste it in/);
});

test('someone with only a phone number: no question about email', async t => {
  const d = await dialog(t, { service: null });
  d.pick('Mom');
  await d.click('Next');
  assert.equal(findAll(d.out, el => el.props?.role === 'radio').length, 0);
});

test('one email to everyone keeps names and addresses to themselves', async t => {
  const d = await dialog(t);
  for (const n of ['Sam Okafor', 'Ann Park', 'Mom']) d.pick(n);
  await d.click('Next');
  await d.click('Open one email to all 2');
  const mail = readMail(d.drafts[0]);
  assert.deepEqual([mail.to, mail.bcc], [[], ['sam@example.com', 'ann@example.com']], 'Mom has no email address');
  assert.match(mail.body, /^Hi,\r\n/);
});

test('a phone number: Messages on a Mac, with the note copied as well; a note to paste elsewhere', async t => {
  const mac = await dialog(t);
  mac.pick('Mom');
  await mac.click('Next');
  await mac.click('Open text: Mom');
  assert.match(mac.drafts[0], /^sms:\+15035550101&body=Hi%20Mom%2C/);
  assert.match(mac.copied[0], /^Hi Mom,\n/);
  assert.match(mac.said, /open in Messages.*if the text is empty, paste it in/);

  const pc = await dialog(t, { platform: 'win32' });
  pc.pick('Mom');
  await pc.click('Next');
  await pc.click('Copy for a text: Mom');
  assert.deepEqual(pc.drafts, []);
  assert.match(pc.copied[0], /^Hi Mom,\n/);
  assert.equal(pc.said, 'Copied. Paste it into a text to +1 503 555 0101.');
});

test('no email app, or a note too long for one: the note is copied, and it says so', async t => {
  const none = await dialog(t, { opens: false });
  none.pick('Ann Park');
  await none.click('Next');
  await none.click('Open email: Ann Park');
  assert.match(none.copied[0], /^Hi Ann,\n/);
  assert.match(none.said, /couldn't be opened, so the note is copied/);

  const long = await dialog(t);
  long.pick('Ann Park');
  await long.click('Next');
  findAll(long.out, el => el.type === 'textarea')[0].props.onChange({ target: { value: '友'.repeat(500) } });
  long.rerender();
  await long.click('Open email: Ann Park');
  assert.match(long.copied[0], /友{500}/);
  assert.match(long.said, /too long.*Paste it into the email that opened/);

  const stuck = await dialog(t, { opens: false, copies: false });
  stuck.pick('Ann Park');
  await stuck.click('Next');
  await stuck.click('Open email: Ann Park');
  assert.match(stuck.said, /Select the note above/);
  assert.equal(findAll(stuck.out, el => el.props?.['aria-label'] === 'Done' && el.type !== 'button').length, 0, 'not ticked off');
});

test('no more than 20 at a time', async t => {
  const d = await dialog(t, { cards: Array.from({ length: 25 }, (_, i) => card(`P${String(i).padStart(2, '0')}`, '', { emails: [`p${i}@example.com`] })), entries: [] });
  for (let i = 0; i < 20; i++) d.pick(`P${String(i).padStart(2, '0')}`);
  const boxes = findAll(d.out, el => el.type === 'input' && el.props.type === 'checkbox');
  assert.deepEqual([boxes.filter(b => b.props.checked).length, boxes.filter(b => b.props.disabled).length], [20, 5]);
  assert.match(renderToStaticMarkup(d.out), /That&#x27;s 20, the most at one time/);
});

test('an address book with nobody to invite still has the note to copy', async t => {
  const d = await dialog(t, { cards: [], entries: [] });
  assert.match(renderToStaticMarkup(d.out), /You can still copy the note/);
  await d.click('Just copy the note');
  await d.click('Copy the note');
  assert.match(d.copied[0], /^Hi,\n[\s\S]+openextract\.app$/);
});

test('a click outside closes it only while nothing is picked; Escape always does', async t => {
  const d = await dialog(t);
  d.pick('Mom');
  d.out.props.onClick();
  assert.equal(d.closed, 0);
  d.pick('Mom');
  d.out.props.onClick();
  assert.equal(d.closed, 1);
  d.escape();
  assert.equal(d.closed, 2);
});

// ── After a thank-you ────────────────────────────────────────────────────────

test('once a thank-you is sent: Invite someone with a backup open, Copy link without one', async t => {
  for (const withBackup of [true, false]) {
    let invited = 0, closed = 0;
    const bridge = fakeBridge({ openExternal: () => {}, copyText: async () => {} });
    t.after(bridge.restore);
    bridge.api.feedback = { savedEmail: async () => '', getDiagnostics: async () => ({}), send: async () => ({ ok: true, reference: 'OE-1', knownFixes: [] }) };
    window.addEventListener = window.removeEventListener = () => {};
    const { R, mount } = hooksRuntime();
    const { FeedbackDialog } = loadTs('src/components/shared/Feedback.tsx', {
      stubs: { react: R, '../../lib/invite': { inviteHost: () => (withBackup ? () => { invited++; } : null) } }, expose: ['FeedbackDialog'],
    });
    const render = mount(FeedbackDialog, { request: { kind: 'thanks' }, onClose: () => { closed++; } });
    const button = label => findAll(render(), el => el.type === 'button' && text(el) === label)[0];
    render();
    await settle();
    button('Send thanks').props.onClick();
    await settle();
    assert.equal(!!button('Copy link'), !withBackup);
    assert.equal(!!button('Invite someone'), withBackup);
    if (withBackup) {
      button('Invite someone').props.onClick();
      assert.deepEqual([invited, closed], [1, 1], 'the thank-you closes and the invite opens');
    }
  }
});
