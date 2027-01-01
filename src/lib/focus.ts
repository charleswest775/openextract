/**
 * Where the keyboard's focus goes when the app moves it, and a screen reader with it: kept inside a
 * window that's on top of the screen and given back when that closes (components/shared/Dialog.tsx),
 * taken to the heading of a screen that has just opened (hooks/useScreenHeading.ts), and from row to
 * row in a list (hooks/useListKeys.ts, hooks/useItemKeys.ts).
 *
 * Someone with a mouse sees none of it: from a click until the next Tab, what gets the focus here has no
 * outline (data-by-mouse, data-given-focus and data-pressable in index.css).
 */

/** Whether the person gets around by clicking: from a click until the next Tab. */
export const byMouse = () => document.documentElement.dataset.byMouse !== undefined;

/** The last thing that had the focus. Save goes off as it's pressed, and has lost it before the payment step comes up. */
let hadIt: HTMLElement | null = null;

/** Keeps track of what has the focus, and of whether the person gets around by clicking or by Tab. Called once, as the app starts. */
export function watchFocus() {
  window.addEventListener('pointerdown', () => { document.documentElement.dataset.byMouse = ''; }, true);
  window.addEventListener('keydown', e => { if (e.key === 'Tab') delete document.documentElement.dataset.byMouse; }, true);
  window.addEventListener('focusin', e => { hadIt = e.target as HTMLElement; });
}

/** Nothing has the focus: what had it was taken off the page, or there never was anything. */
const nowhere = () => !document.activeElement || document.activeElement === document.body;

/** Moves the focus without scrolling. False when it can't be had: a button that's off. */
export function giveFocus(to: HTMLElement): boolean {
  const has = () => document.activeElement === to;
  // Still has it when it's the whole app that's left for another
  const left = () => {
    if (has()) return;
    delete to.dataset.givenFocus;
    to.removeEventListener('blur', left);
  };
  to.dataset.givenFocus = '';
  to.addEventListener('blur', left);
  to.focus({ preventScroll: true });
  left();
  return has();
}

// ── Windows on top of the screen ─────────────────────────────────────────────

const CAN_STOP = 'a[href], button, input, select, textarea, summary, audio[controls], video[controls], [tabindex]';

/** What Tab stops at in `box`, in order. */
export function tabStops(box: ParentNode): HTMLElement[] {
  const all = [...box.querySelectorAll<HTMLElement>(CAN_STOP)].filter(e =>
    e.tabIndex >= 0 && !e.matches(':disabled') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
  // Of a set of radio buttons, only the one that's picked
  const radio = (e: HTMLElement) => e instanceof HTMLInputElement && e.type === 'radio';
  return all.filter(e => {
    if (!radio(e)) return true;
    const set = all.filter(o => radio(o) && (o as HTMLInputElement).name === (e as HTMLInputElement).name) as HTMLInputElement[];
    return e === (set.find(o => o.checked) ?? set[0]);
  });
}

/**
 * Tab and Shift+Tab go round what's in `box` instead of out to the screen behind it. Between its own
 * buttons the browser does it. `last`: what had the focus in there, for when it's nowhere (a click on
 * no button, a button that went off once it was pressed), to go on from.
 */
export function keepTabInside(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>, box: HTMLElement, last: Element | null = null) {
  if (e.key !== 'Tab') return;
  const inside = box.contains(document.activeElement);
  const from = inside ? document.activeElement! : last && box.contains(last) ? last : box;
  const stops = tabStops(box);
  const way = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const ahead = stops.filter(s => s !== from && from.compareDocumentPosition(s) & way);
  if (inside && ahead.length > 0) return;
  e.preventDefault();
  (e.shiftKey ? ahead.at(-1) ?? stops.at(-1) : ahead[0] ?? stops[0])?.focus();
}

interface OnTop { box: HTMLElement; back: HTMLElement[] }

/** The windows that are open, the top one last: a photo can be open over a message. */
const open: OnTop[] = [];

/** Escape is for the window on top, not for the screen behind it, which would let go of what's been picked there. */
export const windowOnTop = () => open.length > 0;

/** Whether another window is on top of this one: a key is for that one. */
export const isCovered = (box: HTMLElement | null) => open.length > 0 && open.at(-1)!.box !== box;

/** What has the focus now and is to get it back: read before the window is drawn, as a button in it can take it at once. */
export function whatHasFocus(): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const at = nowhere() ? hadIt : document.activeElement as HTMLElement;
  if (!at?.isConnected) return [];
  // In a window that closes as this one opens (Say thanks, in Settings), it goes with it
  return [at, ...(open.find(w => w.box.contains(at))?.back ?? [])];
}

/** A window has opened: it gets the focus, on `first` or as a whole unless a part of it has it. Returns what to do when it closes. */
export function openOnTop(box: HTMLElement, back: HTMLElement[], first?: HTMLElement | null): () => void {
  const me: OnTop = { box, back };
  let last: Element | null = null;
  open.push(me);
  const onFocus = (e: FocusEvent) => { if (box.contains(e.target as Node)) last = e.target as Element; };
  const onKey = (e: KeyboardEvent) => { if (open.at(-1) === me) keepTabInside(e, box, last); };
  window.addEventListener('focusin', onFocus);
  window.addEventListener('keydown', onKey, true);
  if (first || !box.contains(document.activeElement)) giveFocus(first ?? box);
  last = document.activeElement;
  return () => {
    open.splice(open.indexOf(me), 1);
    window.removeEventListener('focusin', onFocus);
    window.removeEventListener('keydown', onKey, true);
    // A moment later, when whatever comes next has the focus already, if it takes it. (And in
    // development React closes every window once and opens it again.)
    queueMicrotask(() => { if (nowhere()) giveBack(back); });
  };
}

/** What had the focus in the top window is gone (its Save, once the payment step is there): the window itself has it. */
export function keepOnTop(box: HTMLElement) {
  if (nowhere() && open.at(-1)?.box === box) giveFocus(box);
}

function giveBack(to: HTMLElement[]) {
  const back = to.find(e => e.isConnected);
  if (!back) {
    const under = open.at(-1);
    if (under) giveFocus(under.box);
    else focusHeading(document);
  } else if (!giveFocus(back)) {
    // Save is off while it saves: it gets the focus once it's on again, unless that has moved on
    const on = new MutationObserver(() => {
      if (back.matches(':disabled')) return;
      on.disconnect();
      if (nowhere()) giveFocus(back);
    });
    on.observe(back, { attributes: true, attributeFilter: ['disabled'] });
  }
}

// ── A new screen ─────────────────────────────────────────────────────────────

/** The focus goes to the heading in `screen`, as soon as there is one. Returns how to stop waiting for it. */
export function focusHeading(screen: ParentNode & Node): () => void {
  const go = () => {
    const heading = screen.querySelector<HTMLElement>('h1');
    if (!heading) return false;
    heading.tabIndex = -1;
    heading.onkeydown = e => scrollListUnder(heading, screen, e);
    return giveFocus(heading);
  };
  if (go()) return () => {};
  const drawn = new MutationObserver(() => { if (!nowhere() || go()) drawn.disconnect(); });
  drawn.observe(screen, { childList: true, subtree: true });
  return () => drawn.disconnect();
}

/**
 * Page Up and Down, Home and End on the heading of a screen scroll its list: the first part that scrolls, nearest to
 * the heading, and not a menu of lists beside it (nav). They did nothing until Tab had got to the list, twenty presses
 * away. Where the heading is in what scrolls, as on a backup's main page, the browser does it.
 */
function scrollListUnder(heading: HTMLElement, screen: Node, e: KeyboardEvent) {
  const { key } = e;
  if (!/^(PageUp|PageDown|Home|End)$/.test(key) || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || heading.closest('.overflow-y-auto')) return;
  const scrolls = (x: HTMLElement) => x.scrollHeight > x.clientHeight && !x.closest('nav');
  for (let box = heading.parentElement; box; box = box === screen ? null : box.parentElement) {
    const list = [...box.querySelectorAll<HTMLElement>('.overflow-y-auto')].find(scrolls);
    if (!list) continue;
    e.preventDefault();
    // As if pressed in the list: a long stream goes to its ends in a way of its own (useStreamWindow)
    if (!list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))) return;
    const page = list.clientHeight * 0.875; // as far as the browser goes
    list.scrollTop = { PageUp: list.scrollTop - page, PageDown: list.scrollTop + page, Home: 0, End: list.scrollHeight }[key]!;
    return;
  }
}

/** Whether a new screen's heading may take the focus: not from someone who is typing, or is in Ask or a window. */
export function screenMayTakeFocus(): boolean {
  return nowhere() || document.activeElement!.matches('.titlebar :not(input)');
}

// ── A list to pick from ──────────────────────────────────────────────────────

const rowsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[data-list-row]')];

/** To a row, and no more scrolling than it takes to see it: the browser would put it in the middle. */
function goToRow(row: HTMLElement) {
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

/**
 * Tab stops once in a list, not at each of its rows (data-list-row): at the one with the focus, else the one that's
 * open (aria-current), else where it stopped before (`was`), else the first. Returns where. It's done on the page
 * itself, so thousands of rows aren't drawn again for an arrow key. After each time the list is drawn: when the row
 * with the focus isn't in it any more (a search), the one Tab stops at now has it.
 */
export function stopOnce(list: HTMLElement, was: HTMLElement | null): HTMLElement | null {
  const rows = rowsIn(list);
  const stop = rows.find(r => r === document.activeElement) ?? rows.find(r => r.matches('[aria-current]')) ?? rows.find(r => r === was) ?? rows[0];
  if (!stop) return was;
  for (const r of rows) {
    const to = r === stop ? 0 : -1;
    if (r.tabIndex !== to) r.tabIndex = to;
  }
  if (was && was === hadIt && !was.isConnected && nowhere() && !byMouse()) goToRow(stop);
  return stop;
}

/** The arrows, Page Up and Down, Home and End go from row to row. After a click they scroll the list, as they always have. */
export function goAlong(e: Key & Pick<KeyboardEvent, 'altKey' | 'target'>, list: HTMLElement) {
  const rows = rowsIn(list), at = rows.indexOf(e.target as HTMLElement);
  if (at < 0 || byMouse() || e.shiftKey || e.altKey) return;
  const page = Math.max(1, Math.floor(list.clientHeight / rows[at].offsetHeight) - 1);
  // On a Mac, Command and an arrow are Home and End
  const key = e.metaKey ? { ArrowUp: 'Home', ArrowDown: 'End' }[e.key] : e.key;
  const to = { ArrowUp: at - 1, ArrowDown: at + 1, PageUp: at - page, PageDown: at + page, Home: 0, End: rows.length - 1 }[key ?? ''];
  if (to === undefined) return;
  e.preventDefault();
  goToRow(rows[Math.max(0, Math.min(rows.length - 1, to))]);
}

// ── A list whose items have more than one thing to press ─────────────────────

const itemsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[data-list-item]')];
const itemOf = (e: Element | null, list: HTMLElement) => {
  const item = e?.closest<HTMLElement>('[data-list-item]');
  return item && list.contains(item) ? item : null;
};

/**
 * Tab stops at what one item (data-list-item) has to press, not at each in the list: the one with the focus, else
 * where it stopped before (`was`), else the one that's open, else the first. Returns where the person has been.
 * It's done on the page itself, as in stopOnce.
 */
export function stopAtItem(list: HTMLElement, was: HTMLElement | null): HTMLElement | null {
  const on = itemOf(document.activeElement, list), before = on ?? (was?.isConnected ? was : null);
  let stop = before;
  if (!stop) {
    const items = itemsIn(list);
    stop = items.find(i => i.dataset.listItem === 'open') ?? items[0];
  }
  for (const e of list.querySelectorAll<HTMLElement>(CAN_STOP)) {
    const item = e.closest('[data-list-item]');
    if (!item) continue;
    const to = item === stop ? 0 : -1;
    if (e.tabIndex !== to) e.tabIndex = to;
  }
  return before;
}

/** The item Tab goes to from a list that was scrolled: `was` while it can be seen, else the first that can. */
export function itemInSight(list: HTMLElement, was: HTMLElement | null): HTMLElement | null {
  const pane = list.getBoundingClientRect();
  const seen = (item: HTMLElement) => { const r = item.getBoundingClientRect(); return r.top >= pane.top && r.top < pane.bottom; };
  return was?.isConnected && seen(was) ? was : itemsIn(list).find(seen) ?? was;
}

/**
 * Which item a key goes to from the one at `at`, or null for a key that isn't for this. Up and Down go to the one
 * above or below, in a grid of any width, and the page keys as far as the list is tall.
 */
function itemFrom(items: HTMLElement[], at: number, key: string, tall: number, across: boolean): number | null {
  const last = items.length - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  if (across && key === 'ArrowLeft') return Math.max(0, at - 1);
  if (across && key === 'ArrowRight') return Math.min(last, at + 1);
  const way = /^(ArrowDown|PageDown)$/.test(key) ? 1 : /^(ArrowUp|PageUp)$/.test(key) ? -1 : 0;
  if (!way) return null;
  const from = items[at].getBoundingClientRect(), most = key.startsWith('Page') ? tall * 0.875 : 0; // as far as the browser goes
  let to = at, row: number | null = null, aside = 0;
  for (let i = at + way; i >= 0 && i <= last; i += way) {
    const r = items[i].getBoundingClientRect(), beside = Math.abs(r.left - from.left);
    if (Math.abs(r.top - from.top) < 2) continue; // the row it's in
    if (row === null || Math.abs(r.top - row) >= 2) {
      // The next row: as far as it goes with an arrow, once it's in one
      if (row !== null && Math.abs(r.top - from.top) > most) break;
      row = r.top;
    } else if (beside >= aside) continue;
    to = i;
    aside = beside;
  }
  return to;
}

/**
 * The arrows, Page Up and Down, Home and End go from item to item: to its circle (data-pick) from one, else to what
 * opens it. Returns what has the focus then, or null when the key wasn't for this. After a click they scroll the
 * list, as they always have, and a player that plays has arrows of its own.
 */
export function goToItem(e: Key & Pick<KeyboardEvent, 'altKey' | 'target'>, list: HTMLElement, circle: boolean, across: boolean): HTMLElement | null {
  const on = e.target as HTMLElement, from = itemOf(on, list);
  if (!from || byMouse() || e.shiftKey || e.altKey || on.matches('audio, video, input')) return null;
  const items = itemsIn(list), key = e.metaKey ? { ArrowUp: 'Home', ArrowDown: 'End' }[e.key] : e.key;
  const at = itemFrom(items, items.indexOf(from), key ?? '', list.clientHeight, across);
  if (at === null) return null;
  e.preventDefault();
  const item = items[at], parts = [...item.querySelectorAll<HTMLElement>(CAN_STOP)].filter(p => !p.matches(':disabled'));
  const to = item === from ? on : parts.find(p => p.matches('[data-pick]') === circle) ?? parts[0];
  if (!to) return null;
  to.focus({ preventScroll: true });
  // All of it, unless it's taller than the list: then its first line
  (item.offsetHeight < list.clientHeight ? item : to).scrollIntoView({ block: 'nearest' });
  return to;
}

// ── What was only for a mouse ────────────────────────────────────────────────

type Key = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'preventDefault'>;

/**
 * Makes a button of something that only a mouse could press: Tab stops there, and Enter and Space press it.
 * For what can't be a <button>, as it holds a picture that can be dragged, or words that can be selected.
 * Its click is heard as before, by itself or by what it's in.
 */
export function pressable(press: (e: Key) => void) {
  return {
    role: 'button',
    tabIndex: 0,
    'data-pressable': '',
    onKeyDown(e: Key) {
      // After a click, Space still scrolls, as it always has
      if (e.key !== 'Enter' && (e.key !== ' ' || byMouse())) return;
      e.preventDefault();
      press(e);
    },
  };
}
