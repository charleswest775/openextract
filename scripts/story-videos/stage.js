// The stage the story videos are drawn on. render.mjs loads this in Chromium with window.DATA
// (the voice's word times, the stills and their boxes) and calls seek(t) for every frame, so
// everything here is a function of the time in seconds and nothing runs on its own.
'use strict';

const { voice, shape, shots, assets } = window.DATA;
const WIDE = shape === 'wide';
const W = WIDE ? 1920 : 1080, H = WIDE ? 1080 : 1920;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const inOut = x => (x = clamp(x), x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const out = x => 1 - (1 - clamp(x)) ** 3;
const lerp = (a, b, k) => a + (b - a) * k;
const ramp = (t, from, len, ease = inOut) => ease((t - from) / len);

function el(parent, cls, html, tag = 'div') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  parent?.appendChild(e);
  return e;
}
const place = (e, x, y, w, h) => Object.assign(e.style, { left: `${x}px`, top: `${y}px`, ...(w !== undefined && { width: `${w}px` }), ...(h !== undefined && { height: `${h}px` }) });
const show = (e, o, dy = 0, scale = 1, more = '') => { e.style.opacity = o; e.style.transform = `translateY(${dy}px) scale(${scale})${more}`; };

const beat = id => {
  const b = voice.beats.find(b => b.id === id);
  if (!b) throw new Error(`no beat called ${id}`);
  return b;
};
/** When a word is said: the first one in the beat that starts with it (or the nth). */
function said(id, word, nth = 0) {
  const hits = beat(id).words.filter(([w]) => w.toLowerCase().replace(/^[^a-z0-9]+/, '').startsWith(word.toLowerCase()));
  if (!hits[nth]) throw new Error(`"${word}" isn't in ${id}: ${beat(id).text}`);
  return hits[nth][1];
}

// ── Words that come in as they're said ──

/**
 * Lines of big type, each word appearing as it's spoken. *Stars* put words in the accent color.
 * With dim, a line fades back once the next one starts. The lines' words are matched to the
 * beat's in order, so they can leave some of the script out but not reorder it.
 */
function spoken(parent, id, lines, { dim = false, cls = '' } = {}) {
  const box = el(parent, `spoken ${cls}`), b = beat(id), plain = w => w.toLowerCase().replace(/[^a-z0-9]/g, '');
  let at = 0;
  const rows = lines.map(line => {
    const row = el(box, 'line'), spans = [];
    let strong = false;
    for (const raw of line.split(' ')) {
      if (raw.startsWith('*')) strong = true;
      const text = raw.replace(/\*/g, ''), key = plain(text);
      if (key) {
        const i = b.words.findIndex(([w], i) => i >= at && plain(w) === key);
        if (i < 0) throw new Error(`"${text}" isn't in what's left of ${id}: ${b.text}`);
        at = i + 1;
        spans.push([el(row, strong ? 'word strong' : 'word', text, 'span'), b.words[i][1]]);
        row.append(' ');
      }
      if (raw.endsWith('*') || /\*[^a-z]*$/i.test(raw)) strong = false;
    }
    return { row, spans };
  });
  return t => rows.forEach(({ row, spans }, i) => {
    for (const [s, from] of spans) { const k = ramp(t, from - 0.1, 0.38, out); show(s, k, (1 - k) * 22); }
    const next = rows[i + 1]?.spans[0][1];
    row.style.opacity = dim && next ? lerp(1, 0.32, ramp(t, next - 0.15, 0.4)) : 1;
  });
}

/** Short lines beside the app, one at a time: [[time, text], …]. */
function heads(parent, list, end) {
  const items = list.map(([at, text], i) => [el(parent, 'head', text.replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/\n/g, '<br>')), at, list[i + 1]?.[0] ?? end + 0.4]);
  return t => { for (const [e, from, to] of items) { const a = ramp(t, from - 0.1, 0.45, out), b = ramp(t, to - 0.3, 0.25, out); show(e, a * (1 - b), (1 - a) * 26 - b * 14); } };
}

// ── The app's window ──

const POINTER = '<svg viewBox="0 0 28 34" width="28" height="34"><path d="M3 2 L3 26 L9.2 20.6 L13.4 30.4 L17.8 28.5 L13.7 19 L22 18.4 Z" fill="#1e1a16" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';

/**
 * The real app's stills in a window. states: [[time, still]], camera: [[time, box|null, zoom]] (null = all of it),
 * moves: [[time it arrives, box, click?]], rings: [[from, to, box]]. A box is [x, y, w, h] in the app's own pixels.
 */
function appWindow(parent, { states, camera = [], moves = [], rings = [], extra, from }) {
  const { width: aw, height: ah } = shots.size;
  const s = WIDE ? 1.1 : 1.24, w = aw * s, h = ah * s;
  const x = WIDE ? W - w - 64 : (W - w) / 2, y = WIDE ? (H - h) / 2 : 450;
  const frame = el(parent, 'window'); place(frame, x, y, w, h);
  const view = el(frame, 'view'); Object.assign(view.style, { width: `${aw}px`, height: `${ah}px` });
  const imgs = states.map(([at, name]) => { const i = el(view, 'still', undefined, 'img'); i.src = `${assets}/shots/${shape}/${name}.jpg`; return [i, at]; });
  const over = extra?.(view);
  const ringEls = rings.map(([a, b, r, pad = 6]) => { const e = el(view, 'ring'); place(e, r[0] - pad, r[1] - pad, r[2] + 2 * pad, r[3] + 2 * pad); return [e, a, b]; });
  const ripple = el(view, 'ripple'), cursor = el(view, 'cursor', POINTER);
  const tag = el(parent, 'tag', 'Sample backup · made-up person');
  place(tag, x + (WIDE ? 4 : 6), y + h + 14);

  const cam = [[-9, null, 1], ...camera].map(([at, box, zoom]) => {
    const z = zoom ?? 1, cx = box ? box[0] + box[2] / 2 : aw / 2, cy = box ? box[1] + box[3] / 2 : ah / 2;
    return [at, z, clamp(cx, aw / 2 / z, aw - aw / 2 / z), clamp(cy, ah / 2 / z, ah - ah / 2 / z)];
  });
  const path = moves.map(([at, b, click]) => [at, b[0] + b[2] * (b[2] > 300 ? 0.4 : 0.5), b[1] + b[3] * 0.55, click]);
  return t => {
    const inn = ramp(t, from, 0.7, out);
    frame.style.transform = `translateY(${(1 - inn) * 60}px)`; frame.style.opacity = tag.style.opacity = inn;
    let z = 1, cx = aw / 2, cy = ah / 2;
    for (const [at, z1, x1, y1] of cam) { const k = ramp(t, at, 1.1); z = lerp(z, z1, k); cx = lerp(cx, x1, k); cy = lerp(cy, y1, k); }
    // Never past the edge while moving between two places.
    cx = clamp(cx, aw / 2 / z, aw - aw / 2 / z); cy = clamp(cy, ah / 2 / z, ah - ah / 2 / z);
    view.style.transform = `scale(${s * z}) translate(${aw / 2 / z - cx}px, ${ah / 2 / z - cy}px)`;
    imgs.forEach(([i, at], n) => { i.style.opacity = n === 0 ? 1 : ramp(t, at, 0.16, x => clamp(x)); });
    over?.(t);
    for (const [e, a, b] of ringEls) { const k = ramp(t, a, 0.3, out) * (1 - ramp(t, b, 0.25, out)); e.style.opacity = k; e.style.transform = `scale(${lerp(1.06, 1, ramp(t, a, 0.4, out))})`; }
    if (path.length) {
      let px = path[0][1] + (WIDE ? 160 : 90), py = path[0][2] + 190, hit = -9;
      for (const [at, x1, y1, click] of path) {
        const k = ramp(t, at - 0.75, 0.7); px = lerp(px, x1, k); py = lerp(py, y1, k);
        if (click && t >= at) hit = at;
      }
      const press = 1 - 0.16 * Math.max(0, 1 - Math.abs(t - hit - 0.05) / 0.12);
      cursor.style.transform = `translate(${px}px, ${py}px) scale(${1.15 / Math.sqrt(z) * press})`;
      cursor.style.opacity = ramp(t, path[0][0] - 0.95, 0.25) * (1 - ramp(t, path.at(-1)[0] + 1.1, 0.4));
      const r = clamp((t - hit) / 0.5);
      ripple.style.transform = `translate(${px}px, ${py}px) scale(${0.2 + out(r) * 1.1})`; ripple.style.opacity = r > 0 && r < 1 ? 0.55 * (1 - r) : 0;
    }
  };
}
const box = (still, name) => { const r = shots.shots[still]?.rects[name]; if (!r) throw new Error(`no box ${name} in ${still} (${shape})`); return r; };

// ── Scenes ──

const root = document.getElementById('stage');
Object.assign(root.style, { width: `${W}px`, height: `${H}px` });
document.body.classList.add(shape);
const scenes = [];
/** A scene from a time until the next one. build(el, from) returns what to do each frame. */
function scene(from, look, build) { scenes.push({ from, look, build }); }

/** The last scene of every video: the closing words, then the name and the address. */
function endCard(lines, { id = 'end', at }) {
  scene(beat(id).start - 0.3, 'end', s => {
    const text = spoken(s, id, lines, { cls: 'closing' });
    const card = el(s, 'card', `<div class="logo"><i class="orb"></i>OpenExtract</div><div class="url">openextract.app</div><p>Free for Mac, Windows and Linux</p>`);
    return t => {
      // Tall has more lines to move out of the way, so its card waits for them.
      const k = WIDE ? ramp(t, at - 0.35, 0.6) : ramp(t, at - 0.4, 0.45), c = ramp(t, at - (WIDE ? 0.1 : -0.02), 0.6, out);
      text(t);
      s.firstChild.style.transform = `translateY(${-k * (WIDE ? 190 : 300)}px) scale(${lerp(1, WIDE ? 0.62 : 0.72, k)})`;
      s.firstChild.style.opacity = lerp(1, 0.75, k);
      show(card, c, (1 - c) * 40);
    };
  });
}

// ── Captions for the vertical cut, which is mostly watched without sound ──

function captions() {
  if (WIDE) return () => {};
  const groups = [], during = t => scenes.findLast(s => s.from <= t + 0.05) ?? scenes[0];
  for (const b of voice.beats) {
    let g = [];
    b.words.forEach(([w, at], i) => {
      g.push([w, at]);
      const len = g.map(x => x[0]).join(' ').length, next = b.words[i + 1]?.[0] ?? '';
      if (!next || /[.?!]$/.test(w) || (/,$/.test(w) && len > 12) || len + next.length > 27) { groups.push({ words: g, voicemail: b.voicemail, end: next ? b.words[i + 1][1] : b.end + 0.12, look: during(g[0][1]).look }); g = []; }
    });
  }
  const box = el(root, 'captions');
  const els = groups.map(g => { const e = el(box, g.voicemail ? 'caption voicemail' : 'caption'); g.spans = g.words.map(([w]) => el(e, '', `${w} `, 'span')); return e; });
  // Scenes made of the words themselves don't need them twice.
  return t => {
    groups.forEach((g, i) => {
      const on = !/words|end/.test(g.look) && t >= g.words[0][1] - 0.08 && t < g.end - 0.08;
      els[i].style.display = on ? 'block' : 'none';
      if (on) g.spans.forEach((s, n) => s.classList.toggle('now', t >= g.words[n][1] - 0.05 && t < (g.words[n + 1]?.[1] ?? 1e9) - 0.05));
    });
  };
}

// ── Every frame ──

window.start = async () => {
  scenes.sort((a, b) => a.from - b.from);
  for (const s of scenes) { s.el = el(root, `scene ${s.look}`); s.draw = s.build(s.el, s.from); }
  const caption = captions();
  window.seek = t => {
    let current = 0;
    scenes.forEach((s, i) => { if (t >= s.from) current = i; });
    scenes.forEach((s, i) => {
      const live = i === current || (i === current - 1 && t < scenes[current].from + 0.45);
      s.el.style.display = live ? 'block' : 'none';
      if (!live) return;
      s.el.style.opacity = i === current && i > 0 ? ramp(t, s.from, 0.4) : 1;
      s.draw(t);
    });
    caption(t);
    // Fade in from the first scene's own color and out at the end.
    root.style.opacity = Math.min(ramp(t, 0, 0.25), 1 - ramp(t, voice.length - 0.35, 0.35));
  };
  await document.fonts.ready;
  await Promise.all([...document.images].map(i => i.decode().catch(() => { throw new Error(`can't load ${i.src}`); })));
  seek(0);
};
