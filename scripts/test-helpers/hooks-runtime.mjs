// A small stand-in for React's hooks, to run one component in node:test without a browser: load it with
// loadTs(..., { stubs: { react: R } }), then `const render = mount(Component, props)` and call render()
// after each change. Components inside it are drawn by react-dom/server with their first state, or can be
// found in the tree with find() and mounted on their own.
import React from 'react';

export function hooksRuntime() {
  let current = null;
  const same = (a, b) => a && b && a.length === b.length && a.every((d, i) => Object.is(d, b[i]));
  const slot = init => {
    const c = current, k = c.i++;
    if (!(k in c.slots)) c.slots[k] = init();
    return c.slots[k];
  };
  const R = {
    ...React,
    memo: component => component,
    createContext: value => ({ Provider: ({ children }) => children, value }),
    useContext: ctx => ctx.value,
    useRef: value => (current ? slot(() => ({ current: value })) : { current: value }),
    useState(init) {
      const first = () => (typeof init === 'function' ? init() : init);
      if (!current) return [first(), () => {}];
      const s = slot(() => ({ value: first() }));
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useMemo(fn, deps) {
      if (!current) return fn();
      const s = slot(() => ({}));
      if (!same(s.deps, deps)) Object.assign(s, { value: fn(), deps });
      return s.value;
    },
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(), // render() again to see a change
    useCallback: (fn, deps) => R.useMemo(() => fn, deps),
    useEffect(fn, deps) {
      if (!current) return;
      const c = current, k = c.i++;
      if (!same(c.slots[k]?.deps, deps)) c.queue.push({ k, fn, deps });
    },
    useLayoutEffect: (fn, deps) => R.useEffect(fn, deps),
  };
  function mount(Component, props) {
    const c = { slots: [], i: 0, queue: [] };
    /** Draws it again; render.unmount() takes it away. */
    function render() {
      current = c;
      c.i = 0;
      let out;
      try { out = Component(props); } finally { current = null; }
      for (const { k, fn, deps } of c.queue.splice(0)) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
      }
      return out;
    }
    render.unmount = () => { for (const s of c.slots) s?.cleanup?.(); };
    return render;
  }
  return { R, mount };
}

/** The first element in a rendered tree that `match` takes. */
export function find(tree, match) {
  if (tree == null || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) {
    for (const x of tree) {
      const hit = find(x, match);
      if (hit) return hit;
    }
    return undefined;
  }
  return match(tree) ? tree : find(tree.props?.children, match);
}

/** An element's words. */
export const textOf = el => (el == null || typeof el === 'boolean' ? ''
  : typeof el !== 'object' ? String(el)
  : Array.isArray(el) ? el.map(textOf).join('')
  : textOf(el.props?.children)).trim();

/** Lets promises already under way finish. */
export const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
