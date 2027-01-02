// Tests for the address book (src/components/explore/ContactExplorer.tsx): opened on someone's card, as from
// their page on People, and what its cards and the end of its list say.
// Data is fictional.
// Run with: node --test scripts/address-book.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const MANY = Array.from({ length: 400 }, (_, i) => `Ana ${String(i).padStart(3, '0')}`);

/** Draws the address book of a phone with a card for each of `names`, numbered from 1. */
function addressBook(t, names, props = {}) {
  t.after(fakeBridge({}).restore);
  const { R, mount } = hooksRuntime();
  const AddressBook = loadTs('src/components/explore/ContactExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
    '../people/gather': { linkCards: () => ({ personOf: new Map() }), peopleIn: () => [] },
  } }).default;
  const cards = names.map((display_name, i) => ({ id: i + 1, display_name, organization: '', phones: [], emails: [] }));
  // No page here to put the keyboard's stop on (picking.test.mjs), or to hear Escape from
  Object.assign(window, { addEventListener() {}, removeEventListener() {}, getSelection: () => '' });
  const given = { ctx: { udid: 'u1', index: { addressBook: cards }, openTab() {} }, query: '', ...props };
  return Object.assign(mount(AddressBook, given), { given });
}
/** What's drawn of a card. */
const drawn = card => card.type(card.props);

test("the card it's opened on is brought into view once, and can be scrolled away from", t => {
  // Each time anything on the screen was drawn again, the list jumped back to the card: on a phone with 900
  // cards, scrolling down went back to the top every few seconds
  const render = addressBook(t, MANY, { openContactId: 300 });
  const card = id => find(render(), el => el.key === String(id));
  const scrolls = [], show = card(300).props.found;
  show({ scrollIntoView: how => scrolls.push(how) });
  assert.deepEqual(scrolls, [{ block: 'center' }]);
  assert.equal(card(300).props.found, show, 'a new ref at each render scrolls back to it each time');
  assert.equal(card(1).props.found, undefined, 'only that card');
  // It looked picked, with an outline round it, and wasn't
  assert.doesNotMatch(drawn(card(300)).props.className, /!border-accent ring/);
  assert.match(drawn(card(300)).props.className, /!bg-accent-wash/);
});

const SaveDialog = el => Array.isArray(el.props?.formats);
/** Save, as it is at the top. */
const save = render => find(render(), el => el.props?.actions).props.actions.props;

test('the circle on a card picks it, and so does a click on the card, which has nothing to open', t => {
  const render = addressBook(t, ['Ana Prado', 'Ben Oduya', 'Cleo Marsh'], { openContactId: 2 });
  const card = id => find(render(), el => el.key === String(id)), circle = id => find(drawn(card(id)), el => el.props?.onPick).props;
  assert.equal(save(render).opening, true, 'the card it is opened on is not picked');
  assert.deepEqual([1, 2, 3].map(id => circle(id).name), ['Ana Prado', 'Ben Oduya', 'Cleo Marsh']);
  circle(2).onPick(false);
  const click = (id, e) => drawn(card(id)).props.onClick({ shiftKey: false, detail: 1, ...e });
  click(1);
  assert.deepEqual([1, 2, 3].map(id => circle(id).on), [true, true, false]);
  click(3);
  click(3, { detail: 2 });
  assert.equal(circle(3).on, true, 'someone who double-clicks has it picked, not picked and let go of');
  click(3);
  window.getSelection = () => '+1 503 555 0142';
  click(3);
  assert.equal(circle(3).on, false, 'dragging over a number to copy it picks nothing');
  // See history is its own
  const person = { identifier: '+15035550142', counts: { call: 3 } }, gone = [], stopped = [];
  const see = find(card(1).type({ ...card(1).props, person, onHistory: p => gone.push(p) }), el => el.type === 'button');
  see.props.onClick({ stopPropagation: () => stopped.push(1) });
  assert.deepEqual([gone, stopped.length], [['+15035550142'], 1]);
});

test('Save takes the cards picked, those another search hides too, and says how many', t => {
  const render = addressBook(t, ['Ana Prado', 'Ben Oduya', 'Cleo Marsh', 'Ana Lima']);
  const pick = id => find(render(), el => el.key === String(id)).props.onPick(String(id), false);
  render.given.query = 'ben';
  pick(2);
  render.given.query = 'cleo';
  assert.equal(find(render(), el => el.key === '2'), undefined);
  assert.deepEqual([save(render).opening, save(render).what, save(render).disabled], [false, '1 selected', false]);
  save(render).onSave('shown');
  assert.equal(find(render(), SaveDialog).props.title, 'Save "Ben Oduya"');
  pick(3);
  assert.equal(save(render).what, '2 selected');
  assert.equal(find(render(), SaveDialog).props.title, 'Save 2 contacts');
  render.given.query = 'nobody';
  assert.equal(save(render).disabled, false, 'nor does a search that finds nothing stop it');
  // Another backup's cards
  render.given.ctx = { ...render.given.ctx, udid: 'u2' };
  render.given.query = '';
  assert.equal(save(render).opening, true);
});

test('Shift picks every card from the last one clicked to this one, in the order they are seen', t => {
  const render = addressBook(t, ['Dana', 'Ben', 'Eve', 'Ana', 'Cleo']);
  const card = id => find(render(), el => el.key === String(id));
  card(2).props.onPick('2', false); // Ben
  card(1).props.onPick('1', true); // Dana
  assert.deepEqual([4, 2, 5, 1, 3].map(id => card(id).props.picked), [false, true, true, true, false]);
});

test('the circle on a card has all of the first character of the name, an emoji too', t => {
  // Half of an emoji shows as a question mark
  const names = ['🍕 Da Nonò', '🇮🇹 Marco', 'ana prado', 'Łukasz', '+1 503 555 0142', ''];
  const render = addressBook(t, names);
  const inCircles = names.map((_, i) => find(drawn(find(render(), el => el.key === String(i + 1))), el => el.type === 'span').props.children);
  assert.deepEqual(inCircles, ['🍕', '🇮🇹', 'A', 'Ł', '+', '?']);
});

test('a screen reader isn\'t told that more cards are loading: they come with scrolling', t => {
  const says = renderToStaticMarkup(addressBook(t, MANY)());
  assert.match(says, /<div [^>]*aria-hidden="true"[^>]*>Loading more…/);
  assert.doesNotMatch(says, /aria-live/);
});

test('cards without a name come after the last name, as on the iPhone', t => {
  // Digits sort before letters: with enough of them, the first screen was nothing but numbers
  const names = ['Nora Quist', '+44 20 7946 0018', 'zoe@example.com', 'Émile Roy', 'Юлия', '0171 555 01', 'Abel Finch', '(312) 555-0100', 'Studio 54', ''];
  const inOrder = render => {
    const ids = [];
    find(render(), el => { if (el.props.card) ids.push(Number(el.key)); return false; });
    return ids.map(id => names[id - 1]);
  };
  const [named, unnamed] = [['Abel Finch', 'Émile Roy', 'Nora Quist', 'Studio 54', 'Юлия'], ['', '(312) 555-0100', '+44 20 7946 0018', '0171 555 01', 'zoe@example.com']];
  const shown = inOrder(addressBook(t, names));
  assert.deepEqual(shown.slice(0, 5), named);
  assert.deepEqual([...shown.slice(5)].sort(), [...unnamed].sort());
  assert.equal(inOrder(addressBook(t, names, { openContactId: 6 }))[0], '0171 555 01', 'the one a search opened is still first');
});
