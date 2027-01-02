// A small stand-in for the page, for tests of where the keyboard's focus goes (src/lib/focus.ts):
// elements with a parent, children and attributes, one of which has the focus, and the few things
// that code asks a real page for. A real page's Tab is tried in scripts/e2e/suites/keyboard.mjs.
//
//   const page = fakePage(t);
//   const save = page.el('button'), box = page.el('div', {}, page.el('h1'), save);
//   page.body.add(box);
//   page.press('Tab');

const SIMPLE = /^([a-z0-9]*)((?:\.[\w-]+|\[[\w-]+\]|:disabled|:not\([a-z]+\))*)$/;

/** Enough of CSS for the selectors in focus.ts: tags, classes, [attributes], :disabled, :not(tag), "a b" and lists. */
function matches(node, selector) {
  return selector.split(',').some(one => {
    const parts = one.trim().split(' '), last = SIMPLE.exec(parts.pop());
    if (!last) throw new Error(`fake-page doesn't know the selector ${one}`);
    const [, tag, rest] = last;
    if (tag && node.tag !== tag) return false;
    for (const part of rest.match(/\.[\w-]+|\[[\w-]+\]|:disabled|:not\([a-z]+\)/g) ?? []) {
      if (part[0] === '.' ? !(node.attrs.class ?? '').split(' ').includes(part.slice(1))
        : part[0] === '[' ? !(part.slice(1, -1) in node.attrs)
          : part === ':disabled' ? !node.attrs.disabled : node.tag === part.slice(5, -1)) return false;
    }
    for (let above = node.parent; parts.length; above = above.parent) {
      if (!above) return false;
      if (matches(above, parts.at(-1))) parts.pop();
    }
    return true;
  });
}

const FOCUSABLE = new Set(['a', 'button', 'input', 'select', 'textarea']);

export class FakeNode {
  constructor(page, tag, attrs = {}, children = []) {
    Object.assign(this, { page, tag, attrs, children: [], parent: null, dataset: {}, listeners: {}, hidden: false });
    this.type = attrs.type;
    this.name = attrs.name;
    this.checked = !!attrs.checked;
    for (const c of children) this.add(c);
  }
  add(child) { child.parent = this; this.children.push(child); return child; }
  /** Takes it off the page. What had the focus in it has it no more, as in a browser. */
  remove() {
    if (this.contains(this.page.document.activeElement)) this.page.document.activeElement = this.page.body;
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  get parentElement() { return this.parent; }
  get isConnected() { return this.page.body.contains(this); }
  get tabIndex() { return this.attrs.tabindex ?? (FOCUSABLE.has(this.tag) ? 0 : -1); }
  set tabIndex(n) { this.attrs.tabindex = n; }
  contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; }
  matches(selector) { return matches(this, selector); }
  closest(selector) { for (let n = this; n; n = n.parent) if (n.matches(selector)) return n; return null; }
  within() { return this.children.flatMap(c => [c, ...c.within()]); }
  querySelectorAll(selector) { return this.within().filter(n => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getClientRects() { for (let n = this; n; n = n.parent) if (n.hidden) return []; return [{}]; }
  compareDocumentPosition(other) {
    const all = this.page.body.within();
    return all.indexOf(other) > all.indexOf(this) ? 4 : 2;
  }
  focus() {
    const { document } = this.page, had = document.activeElement;
    if (this.attrs.disabled || (this.attrs.tabindex === undefined && !FOCUSABLE.has(this.tag)) || had === this) return;
    document.activeElement = this;
    for (const fn of [...(had?.listeners?.blur ?? [])]) fn();
    this.page.tell('focusin', { target: this });
  }
  /** How tall it is, for a list that goes a page at a time: `height` in its attributes. */
  get offsetHeight() { return this.attrs.height ?? 0; }
  get clientHeight() { return this.offsetHeight; }
  scrollIntoView() { this.page.inView = this; }
  /** What's in it is taller than it is, for one that scrolls: `holds` in its attributes. */
  get scrollHeight() { return this.attrs.holds ?? this.clientHeight; }
  get scrollTop() { return this.scrolled ?? 0; }
  set scrollTop(y) { this.scrolled = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, y)); }
  /** Heard where it happens and by all that it's in. False when one of them kept it from the browser. */
  dispatchEvent(e) {
    e.target ??= this;
    for (let n = this; n; n = n.parent) { n[`on${e.type}`]?.(e); for (const fn of [...(n.listeners[e.type] ?? [])]) fn(e); }
    return !e.defaultPrevented;
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn); }
}

/** Puts a page in place of the browser's until the test ends. */
export function fakePage(t) {
  const listeners = {}, observers = new Set();
  const page = {
    el: (tag, attrs, ...children) => new FakeNode(page, tag, attrs, children),
    tell(type, event) { for (const fn of [...(listeners[type] ?? [])]) fn(event); },
    /** A key pressed: the app's own listeners hear it. Says whether one of them kept it from the browser. */
    press(key, more = {}) {
      const e = { key, shiftKey: false, ...more, prevented: false, preventDefault() { e.prevented = true; }, stopPropagation() {} };
      page.tell('keydown', e);
      return e.prevented;
    },
    /** Tells whoever watches the page (a MutationObserver) that it changed. */
    changed() { for (const o of [...observers]) o.told(); },
  };
  page.body = new FakeNode(page, 'body');
  page.document = {
    body: page.body, documentElement: { dataset: {} }, activeElement: page.body,
    querySelector: s => page.body.querySelector(s), querySelectorAll: s => page.body.querySelectorAll(s),
  };
  const mine = {
    document: page.document,
    window: Object.assign(globalThis.window ?? {}, { // with the bridge a test may have put there
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      removeEventListener: (type, fn) => { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn); },
    }),
    Node: { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 },
    HTMLInputElement: { [Symbol.hasInstance]: n => n?.tag === 'input' },
    getComputedStyle: n => ({ visibility: n.attrs.invisible ? 'hidden' : 'visible' }),
    KeyboardEvent: class {
      constructor(type, init) { Object.assign(this, { type, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false }, init); }
      preventDefault() { this.defaultPrevented = true; }
    },
    MutationObserver: class {
      constructor(told) { this.told = told; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    },
  };
  const had = Object.fromEntries(Object.keys(mine).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(mine)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  t.after(() => { for (const [k, d] of Object.entries(had)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
  return page;
}
