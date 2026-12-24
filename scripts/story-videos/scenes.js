// What each video shows, timed to the words. stage.js has the tools: said('open', 'When') is the
// moment "When" is spoken in the beat called open.
'use strict';

const at = id => beat(id).start;
const ICON = {
  audio: '<svg width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="#f7e6d8"/><g stroke="#b4532f" stroke-width="3" stroke-linecap="round"><path d="M11 17v6M17 12v16M23 15v10M29 18v4"/></g></svg>',
  folder: '<svg width="46" height="40" viewBox="0 0 46 40"><path d="M3 8a5 5 0 0 1 5-5h9l5 6h16a5 5 0 0 1 5 5v18a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="#e39a5f"/><path d="M3 15h40v17a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="#f0b27c"/></svg>',
};
const photo = n => `${assets}/photos/IMG_${String(n).padStart(4, '0')}.JPG`;

/** The app with its short lines: beside it when wide, above it when tall. */
function appScene(from, end, lines, options) {
  scene(from, 'app', (s, start) => {
    el(s, 'mark', '<i class="orb"></i>OpenExtract');
    const win = appWindow(s, { ...options, from: start }), h = heads(el(s, 'heads'), lines, end);
    return t => { win(t); h(t); options.more?.(s, t); };
  });
}
/** A panel (files, a table, code) in the app's place, with the same short lines. */
function panelScene(from, end, lines, build, look = 'panel') {
  scene(from, look, (s, start) => {
    el(s, 'mark', '<i class="orb"></i>OpenExtract');
    const draw = build(s, start), h = heads(el(s, 'heads'), lines, end);
    return t => { draw(t); h(t); };
  });
}
const wordScene = (id, look, lines, options, behind) => scene(at(id) - 0.3, `words ${look}`, s => {
  const back = behind?.(s), text = spoken(s, id, lines, options);
  return t => { back?.(t); text(t); };
});
const PANEL = WIDE ? { x: 660, y: 130, w: 1180, h: 820 } : { x: 60, y: 460, w: 960, h: 980 };
const slideIn = (e, t, from, i = 0) => { const k = ramp(t, from + i * 0.07, 0.5, out); show(e, k, (1 - k) * 34); };

/** The voicemail player while it plays: the app's own controls, with the time and bar moved on. */
function playing(from, to) {
  const [px, py] = box('vm-open', 'play');
  return view => {
    const pause = el(view, '', '<svg width="40" height="40"><circle cx="20" cy="20" r="20" fill="#b4532f"/><path d="M15.5 13v14M24.5 13v14" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>');
    const time = el(view, '', '0:00'), bar = el(view, '');
    place(pause, px, py, 40, 40);
    place(time, px + 58, py + 9, 38, 22); Object.assign(time.style, { background: '#f2e9dd', font: "400 13.5px 'IBM Plex Mono'", lineHeight: '22px', color: '#655a4f', textAlign: 'center' });
    place(bar, px + 104, py + 16, 0, 8); Object.assign(bar.style, { background: '#b4532f', borderRadius: '4px' });
    return t => {
      const on = t >= from ? 1 : 0, s = clamp(t - from, 0, to - from);
      for (const e of [pause, time, bar]) e.style.opacity = on;
      time.textContent = `0:${String(Math.floor(s)).padStart(2, '0')}`;
      bar.style.width = `${268 * s / 41}px`;
    };
  };
}

/** A row of bars that moves like a voice while someone speaks. */
function waveform(s, y, color, height) {
  const n = WIDE ? 64 : 40, gap = W / n, bars = [];
  for (let i = 0; i < n; i++) { const b = el(s, ''); Object.assign(b.style, { width: `${gap * 0.36}px`, left: `${gap * (i + 0.32)}px`, background: color, borderRadius: '99px' }); bars.push(b); }
  return t => bars.forEach((b, i) => {
    const edge = Math.sin(Math.PI * (i + 0.5) / n) ** 1.5;
    const h = 10 + height * edge * Math.abs(Math.sin(i * 0.61 + t * 2.3) * Math.sin(i * 0.23 - t * 1.7) * 0.8 + Math.sin(i * 1.9 + t * 4.1) * 0.2);
    b.style.height = `${h}px`; b.style.top = `${y - h / 2}px`;
  });
}

const VIDEOS = {
  '1-voicemail'() {
    wordScene('hook', 'dark', WIDE ? ["There's a voice on your phone", "you'd give anything to *keep.*"] : ["There's a voice", 'on your phone', "you'd give", 'anything', 'to *keep.*'], {},
      s => waveform(s, WIDE ? 860 : 1500, 'rgba(240,163,127,0.32)', WIDE ? 190 : 260));

    const row = box('vm-list', 'ingrid'), open = box('vm-open', 'row'), play = box('vm-open', 'play');
    const pick = said('who', 'delete') - 0.35, listen = at('grandma') - 0.12;
    scene(at('who') - 0.3, 'app', (s, from) => {
      el(s, 'mark', '<i class="orb"></i>OpenExtract');
      const win = appWindow(s, {
        from, states: [[0, 'vm-list'], [pick, 'vm-open']],
        moves: [[pick, row, true], [listen, play, true]],
        rings: [[said('who', 'Forty') - 0.1, pick - 0.1, [row[0] + 8, row[1] + 3, row[2] - 18, row[3] - 6], 0]],
        extra: playing(listen, beat('grandma').end),
      });
      const h = heads(el(s, 'heads'), [
        [at('who') + 0.2, 'A birthday message from *Grandma*'], [said('who', 'Forty'), '*41 seconds* you never deleted'],
        ...(WIDE ? [] : [[at('grandma') - 0.1, '“Happy birthday, *Maren!*”']]),
      ], WIDE ? at('grandma') - 0.5 : at('risk'));
      // Wide: her words come in beside the player.
      const quote = WIDE && spoken(el(s, 'heads'), 'grandma', ['“Happy birthday, Maren!', "It's Grandma.", 'Thirty-two!', 'I remember when you were small enough to sit in the wheelbarrow.”'], { cls: 'quote' });
      return t => { win(t); h(t); if (quote) quote(t); };
    });

    wordScene('risk', 'dark', WIDE ? ['But phones *break.*', 'They get *lost.*', 'They get *traded in.*', 'And a voice can disappear with them.'] : ['But phones *break.*', 'They get *lost.*', 'They get *traded in.*', 'And a voice can', 'disappear with them.'], { dim: true });

    const found = box('start', 'found'), vm = box('home', 'Voicemail'), save = box('vm-open', 'save');
    const c1 = said('open', 'backup') + 0.1, c2 = said('open', 'shows') + 0.35, c3 = said('open', 'inside') + 0.2, c4 = said('save', 'save') + 0.25;
    const files = said('save', 'each') + 0.5;
    appScene(at('open') - 0.3, files, [
      [at('open') + 0.1, 'Open an iPhone *backup*'], [said('open', 'voicemails') - 0.2, 'See the *voicemails* inside'], [said('open', 'Who'), 'Who called.'], [said('open', 'When'), 'When.'],
      [said('open', 'what') - 0.1, 'What they *said.*'], [at('save'), 'Click *Save*'],
    ], {
      states: [[0, 'start'], [c1, 'home'], [c2, 'vm-list'], [c3, 'vm-open'], [c4, 'vm-saved']],
      moves: [[c1, found, true], [c2, vm, true], [c3, row, true], [c4, save, true]],
      rings: [
        [said('open', 'Who'), said('open', 'When') - 0.05, [80, open[1] + 15, 116, 22], 3], [said('open', 'When'), said('open', 'And', 1) + 0.1, [80, open[1] + 39, 190, 22], 3],
        [said('open', 'what') - 0.1, at('save') - 0.45, [94, play[1] + 72, WIDE ? 1000 : 640, WIDE ? 52 : 72]],
      ],
    });
    panelScene(files, at('copies') - 0.3, [[files + 0.1, 'An audio file *you own*'], [said('save', 'named'), 'Named by caller and date']], (s, from) => {
      const p = el(s, 'files'); place(p, PANEL.x, PANEL.y + (WIDE ? 20 : 60), PANEL.w);
      el(p, 'title', `${ICON.folder} audio`);
      const rows = DATA.voicemails.map(n => [n, el(p, 'file', `${ICON.audio} ${n}`)]);
      return t => {
        slideIn(p, t, from);
        rows.forEach(([n, r], i) => { r.style.opacity = ramp(t, from + 0.15 + i * 0.05, 0.3, out); r.classList.toggle('pick', n.startsWith('Ingrid') && t > said('save', 'named') - 0.1); });
      };
    });
    scene(at('copies') - 0.3, 'words', s => {
      const text = spoken(s, 'copies', WIDE ? ['Keep a copy on a *drive.*', 'Give one to your *brother.*'] : ['Keep a copy', 'on a *drive.*', 'Give one to', 'your *brother.*'], { cls: 'top' });
      const cw = WIDE ? 470 : 620, y = WIDE ? 520 : 880, cx = (W - cw) / 2;
      const cards = [['With your brother', said('copies', 'brother') - 0.3, 1], ['On a drive', said('copies', 'drive') - 0.3, -1], ['On your computer', 0, 0]].map(([label, from, side]) => {
        const c = el(s, 'copy', `${ICON.audio}<b>Ingrid Lindqvist</b><span>October 22, 2024</span><i>${label}</i>`); place(c, cx, y, cw);
        return t => { const k = ramp(t, from, 0.7); c.style.opacity = side ? ramp(t, from, 0.2) : 1; c.style.transform = WIDE ? `translateX(${side * k * 530}px)` : `translateY(${(side ? (side < 0 ? 1 : 2) : 0) * k * 235}px)`; };
      });
      return t => { text(t); cards.forEach(c => c(t)); };
    });
    endCard(WIDE ? ['Some voices only come once.', 'Hold on to them.'] : ['Some voices', 'only come once.', 'Hold on to them.'], { at: said('end', 'OpenExtract') });
  },

  '2-the-record'() {
    wordScene('hook', '', WIDE ? ['Sooner or later, somebody needs', 'to see your *text messages.*', 'A lawyer.', 'A landlord.', 'An insurance company.'] : ['Sooner or later,', 'somebody needs', 'to see your', '*text messages.*', 'A lawyer.', 'A landlord.', 'An insurance', 'company.'], {});

    // The pile of screenshots, made of the same conversation.
    panelScene(at('shots') - 0.3, at('turn') - 0.3, [
      [at('shots'), 'So you take screenshots'], [said('shots', 'Ten') - 0.05, '<b>*10*</b>'], [said('shots', 'Thirty') - 0.05, '<b>*30*</b>'], [said('shots', 'Sixty') - 0.05, '<b>*60*</b>'],
      [said('shots', 'dates') - 0.1, 'The dates get *cut off*'], [said('shots', 'lost') - 0.2, 'You’ve *lost your place*'],
    ], (s, from) => {
      const texts = DATA.rows.map(r => [r.me, r.text]), cards = [], n = 22, cw = WIDE ? 330 : 350, ch = WIDE ? 600 : 620;
      const last = said('shots', 'Sixty') + 0.9;
      for (let i = 0; i < n; i++) {
        const c = el(s, 'phone-shot'), wob = k => Math.sin(i * k * 12.9898) * 0.5;
        let html = '';
        for (let j = 0; j < 7; j++) { const [me, text] = texts[(i * 3 + j) % texts.length]; html += `<div class="${me ? 'me' : 'them'}">${text}</div>`; }
        c.innerHTML = `<div class="inner" style="margin-top:${-20 - 40 * Math.abs(wob(3.1))}px">${html}</div>`;
        place(c, (WIDE ? 1080 : W / 2 - cw / 2) + wob(1.7) * (WIDE ? 760 : 560), (WIDE ? 230 : 640) + wob(2.3) * (WIDE ? 260 : 330), cw, ch);
        const drop = from + 0.35 + (last - from - 0.5) * (i / n) ** 0.72, turn = wob(4.7) * 30;
        cards.push(t => { const k = ramp(t, drop, 0.35, out); c.style.opacity = k > 0 ? Math.min(1, k * 3) : 0; c.style.transform = `translateY(${(1 - k) * (WIDE ? -160 : 70)}px) rotate(${turn}deg) scale(${lerp(WIDE ? 1.25 : 1.06, 1, k)})`; });
      }
      return t => cards.forEach(c => c(t));
    });

    wordScene('turn', 'dark', WIDE ? ['Put the phone down.', "There's an *easier way.*"] : ['Put the', 'phone down.', "There's an", '*easier way.*'], {});

    const c1 = said('find', 'backup') + 0.05, c2 = said('find', 'OpenExtract') + 0.55, c3 = said('find', 'conversation') + 0.1;
    const c4 = said('save', 'conversation') + 0.1, c5 = said('save', 'PDF') + 0.05, c6 = said('save', 'whole') - 0.1;
    const dialog = [box('ray-dialog', 'pdf')[0], box('ray-dialog', 'pdf')[1] - 60, 398, 470];
    appScene(at('find') - 0.3, at('pdf') - 0.3, [
      [at('find') + 0.05, "Open your *iPhone's backup*"], [said('find', 'click') - 0.1, 'Click the *conversation*'], [at('save'), 'Save it as a *PDF*'], [said('save', 'whole') - 0.05, 'The whole thing.\n*One document.*'],
    ], {
      states: [[0, 'start'], [c1, 'home'], [c2, 'msg-list-ray'], [c3, 'ray'], [c4, 'ray-dialog'], [c6, 'ray-saved']],
      camera: [[c4 + 0.1, dialog, WIDE ? 1.38 : 1.28], [c6 + 0.1, null, 1]],
      moves: [[c1, box('start', 'found'), true], [c2, box('home', 'Messages'), true], [c3, box('msg-list-ray', 'ray'), true], [c4, box('ray', 'save'), true], [c5, box('ray-dialog', 'pdf'), true], [c6, box('ray-dialog', 'save'), true]],
    });

    const p = 'pdf', pageW = WIDE ? 1000 : 940, k = pageW / 935, print = said(p, 'Ready');
    panelScene(at(p) - 0.3, at('sheet') - 0.3, [
      [at(p) - 0.05, 'Every message, *in order*'], [said(p, 'date') - 0.1, 'The *date*'], [said(p, 'time') - 0.1, 'The *time*'], [said(p, 'who') - 0.1, '*Who* sent it'], [print, 'Ready to print, or *email*'],
    ], (s, from) => {
      const pages = [3, 2, 1].map(n => { const e = el(s, 'paper', `<img src="${assets}/ray-${n}.png">`); place(e, WIDE ? 740 : 70, WIDE ? 90 : PANEL.y, pageW, WIDE ? undefined : PANEL.h); e.style.transformOrigin = '50% 0'; return [e, n]; });
      const first = pages[2][0];
      const rings = [[said(p, 'date'), said(p, 'time'), [418, 163, 98, 22]], [said(p, 'time'), said(p, 'who'), [436, 194, 62, 21]], [said(p, 'who'), print, [70, 215, 80, 21]]].map(([a, b, r]) => {
        const e = el(first, 'ring'); e.style.position = 'absolute'; place(e, r[0] * k - 5, r[1] * k - 5, r[2] * k + 10, r[3] * k + 10); return t => { e.style.opacity = ramp(t, a - 0.1, 0.25, out) * (1 - ramp(t, b - 0.1, 0.2, out)); };
      });
      return t => {
        const inn = ramp(t, from, 0.6, out), fan = ramp(t, print - 0.1, 0.8);
        for (const [e, n] of pages) { const o = n - 1; show(e, n === 1 ? inn : inn * fan, (1 - inn) * 90 + fan * (WIDE ? 40 : 30), lerp(1, WIDE ? 0.66 : 0.74, fan), ` translateX(${fan * (o - 1) * (WIDE ? 330 : 230)}px) rotate(${fan * (o - 1) * 5}deg)`); }
        rings.forEach(r => r(t));
      };
    });

    panelScene(at('sheet') - 0.3, at('honest') - 0.3, [[at('sheet') - 0.05, 'Or a *spreadsheet*']], (s, from) => {
      const e = el(s, 'files sheet'); place(e, PANEL.x, PANEL.y + (WIDE ? 40 : 60), PANEL.w);
      const show2 = v => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      e.innerHTML = `<table><tr><th>Date</th><th>Sender</th><th>Text</th></tr>${DATA.rows.slice(0, 11).map(r => `<tr><td>${r.date}</td><td>${r.sender}</td><td>${show2(r.text)}</td></tr>`).join('')}</table>`;
      const rows = [...e.querySelectorAll('tr')];
      return t => { slideIn(e, t, from); rows.forEach((r, i) => { r.style.opacity = ramp(t, from + 0.1 + i * 0.05, 0.25, out); }); };
    });

    wordScene('honest', '', WIDE ? ["It won't give you legal advice,", "and it doesn't certify anything.", 'What it gives you is', 'a *clear, readable record.*'] : ["It won't give you", 'legal advice,', "and it doesn't", 'certify anything.', 'What it gives you', 'is a *clear,*', '*readable record.*'], { dim: true });
    endCard(WIDE ? ['No trial.', 'No limit on what you save.'] : ['No trial.', 'No limit on', 'what you save.'], { at: said('end', 'Get') });
  },

  '3-new-phone'() {
    wordScene('hook', 'dark', WIDE ? ['A new phone is *exciting.*', 'Right up until you remember', "what's on the *old one.*"] : ['A new phone', 'is *exciting.*', 'Right up until', 'you remember', "what's on", 'the *old one.*'], { dim: true });

    scene(at('wall') - 0.3, 'words photos', s => {
      const list = [[0, 19, '50% 22%', 'The mountains you got up<br>at four in the morning for'], [said('wall', 'desert') - 0.35, 135, '40% 50%', 'The desert<br>at sunset'], [said('wall', 'summer') - 0.35, 78, '45% 50%', 'The summer you finally<br>saw Yellowstone'], [said('wall', 'finally') - 0.1, 97, '60% 50%', '']];
      const layers = list.map(([from, n, focus]) => { const i = el(s, 'photo', undefined, 'img'); i.src = photo(n); place(i, 0, 0, W, H); i.style.objectPosition = focus; return [i, from]; });
      const shade = el(s, 'shade'), texts = list.filter(l => l[3]).map(l => [el(s, 'over', l[3]), l[0]]);
      place(shade, 0, 0, W, H);
      return t => {
        layers.forEach(([i, from], n) => { i.style.opacity = n ? ramp(t, from, 0.6) : 1; i.style.transform = `scale(${1.04 + 0.022 * Math.max(0, t - Math.max(from, at('wall') - 0.3))})`; });
        texts.forEach(([e, from], n) => { const a = ramp(t, Math.max(from, at('wall') - 0.25) + 0.15, 0.5, out), b = ramp(t, (texts[n + 1]?.[1] ?? 99) - 0.1, 0.3); show(e, a * (1 - b), (1 - a) * 30); });
      };
    });

    const c1 = said('copy', 'photos') + 0.15, back = said('copy', 'ordinary') - 0.5, c2 = said('copy', 'computer') - 0.1;
    const long = shots.shots['photos-long'].box, ph = shots.size.height - long[1];
    appScene(at('copy') - 0.3, at('folders') - 0.3, [
      [at('copy'), 'Your *photos and videos*'], [said('copy', 'ordinary') - 0.1, 'In ordinary *folders*'], [said('copy', 'original') - 0.3, 'The *original files*<small>Not smaller copies</small>'],
    ], {
      states: [[0, 'home'], [c1, 'photos'], [c2, 'photos-saved']],
      moves: [[c1, box('home', 'Photos'), true], [c2, box('photos', 'save'), true]],
      extra: view => {
        const clip = el(view, ''); place(clip, long[0], long[1], long[2] - 6, ph); clip.style.overflow = 'hidden';
        const i = el(clip, '', undefined, 'img'); i.src = `${assets}/shots/${shape}/photos-long.jpg`; Object.assign(i.style, { position: 'absolute', left: 0, top: 0, width: `${long[2]}px` });
        return t => { clip.style.opacity = t > c1 + 0.4 ? 1 - ramp(t, back + 0.25, 0.25) : 0; i.style.transform = `translateY(${-ramp(t, c1 + 0.55, back - c1 - 0.5) * 1500}px)`; };
      },
    });

    panelScene(at('folders') - 0.3, at('album') - 0.3, [[at('folders'), 'A folder for *every month*'], [said('folders', 'each') - 0.1, 'Dated the day it was *taken*']], (s, from) => {
      const e = el(s, 'files'); place(e, PANEL.x, PANEL.y - (WIDE ? 10 : 0), PANEL.w);
      el(e, 'title', `${ICON.folder} Photos from Maren's iPhone`);
      const rows = DATA.months.map(m => { const r = el(e, 'file month', `${ICON.folder} ${m.folder.replace('/', ' / ')} <span class="n">${m.count} ${m.count === 1 ? 'photo' : 'photos'}</span><span class="thumbs">${m.photos.slice(0, WIDE ? 6 : 4).map(n => `<img src="${photo(n)}">`).join('')}</span>`); return r; });
      return t => { slideIn(e, t, from); rows.forEach((r, i) => { r.style.opacity = ramp(t, from + 0.15 + i * 0.09, 0.35, out); }); };
    });

    const a1 = said('album', 'Pick') + 0.35, a2 = said('album', 'save') + 0.25;
    appScene(at('album') - 0.3, at('icloud') - 0.3, [[at('album'), 'Only want *one trip?*'], [said('album', 'Pick'), 'Pick the *album*']], {
      states: [[0, 'photos'], [a1, 'album']],
      moves: [[a1, box('photos', 'yellowstone'), true], [a2, box('album', 'save'), true]],
      rings: [[a2 - 0.3, a2 + 1.5, box('album', 'save'), 4]],
    });

    wordScene('icloud', '', WIDE ? ['And if some of your photos', 'live only in *iCloud,*', 'it tells you *how many,*', "so you'll know before", 'the old phone is gone.'] : ['And if some of', 'your photos live', 'only in *iCloud,*', 'it tells you', '*how many,*', "so you'll know", 'before the old', 'phone is gone.'], { cls: 'smaller' });
    endCard(WIDE ? ['Look through the folders.', 'Then go enjoy the new phone.'] : ['Look through', 'the folders.', 'Then go enjoy', 'the new phone.'], { at: said('end', 'OpenExtract') });
  },

  '4-broken-phone'() {
    const off = said('hook', 'black') - 0.12;
    scene(at('hook') - 0.6, 'words dark', s => {
      const pw = WIDE ? 300 : 420, ph = pw * 2.06, phone = el(s, 'iphone'); place(phone, (W - pw) / 2, WIDE ? 84 : 210, pw, ph);
      const screen = el(phone, 'photo', undefined, 'img'); screen.src = photo(19);
      const clock = el(phone, 'clock', '9:41'), glass = el(phone, 'glass');
      const one = spoken(s, 'hook', WIDE ? ["The screen went *black,* and it isn't coming back."] : ['The screen went', "*black,* and it isn't", 'coming back.'], { cls: 'low' });
      const oneEl = s.lastChild, two = spoken(s, 'loss', WIDE ? ['Your texts were on there. Your notes.', '*Two years* of photos.'] : ['Your texts were', 'on there. Your notes.', '*Two years* of photos.'], { cls: 'low' });
      return t => {
        const lit = t < off ? 1 : t < off + 0.07 ? 0.15 : t < off + 0.16 ? 0.7 : 0;
        screen.style.opacity = clock.style.opacity = lit; glass.style.opacity = 1 - lit * 0.6;
        phone.style.boxShadow = `0 0 ${lerp(10, 120, lit)}px rgba(150, 190, 255, ${lerp(0.05, 0.35, lit)}), 0 0 0 3px #4a4038`;
        one(t); oneEl.style.opacity = 1 - ramp(t, at('loss') - 0.35, 0.25); two(t);
      };
    });

    wordScene('think', '', WIDE ? ['Before you give up on them, think back.', 'Did you ever back that phone up', 'to a *computer?*'] : ['Before you give', 'up on them,', 'think back.', 'Did you ever', 'back that phone', 'up to a', '*computer?*'], { cls: 'smaller' });

    scene(at('maybe') - 0.3, 'words', s => {
      const text = spoken(s, 'maybe', WIDE ? ['Then a copy could still be *sitting there.*', "Even if it's years old."] : ['Then a copy', 'could still be', '*sitting there.*', "Even if it's", 'years old.'], { cls: 'top' });
      const lw = WIDE ? 760 : 900, l = el(s, 'laptop', `<div class="lid"><div class="desk"><span>${ICON.folder}<b>Backup</b></span></div></div><div class="base"></div>`); place(l, (W - lw) / 2, WIDE ? 470 : 960, lw);
      const icon = l.querySelector('span'), from = at('maybe') - 0.3;
      return t => { text(t); slideIn(l, t, from); const k = ramp(t, said('maybe', 'sitting') - 0.2, 0.6, out); icon.style.transform = `scale(${lerp(0.7, 1, k)})`; icon.style.opacity = k; };
    });

    const found = box('start', 'found'), c1 = said('open', 'opens') + 0.15;
    const m = w => said('inside', w) - 0.12, back = said('inside', 'What') - 0.15;
    const tap = said('search', 'one') + 0.2, type = said('search', 'Type') + 0.15, search = box('home', 'search');
    appScene(at('open') - 0.3, at('honest') - 0.3, [
      [at('open'), 'Finds the backups on your *computer*'], [said('open', 'You') - 0.05, '*No phone* needed'], [m('Messages'), 'Messages'], [m('Photos'), 'Photos'], [m('Voicemails'), 'Voicemails'], [m('Notes'), 'Notes'],
      [back, 'What was in *that backup*'], [at('search'), 'Looking for *one thing?*'], [said('search', 'search') - 0.1, 'Search them *together*'],
    ], {
      states: [[0, 'start'], [c1, 'home'], [m('Messages'), 'msg-list'], [m('Photos'), 'photos'], [m('Voicemails'), 'vm-open'], [m('Notes'), 'notes'], [back, 'home'], [type, 'search-1'], [type + 0.55, 'search-2']],
      camera: [[at('open') + 0.2, [found[0], found[1] - 60, found[2], 260], WIDE ? 1.3 : 1.15], [c1 + 0.1, null, 1], [tap - 0.2, [search[0], 0, search[2], 60], 1.25], [type + 0.9, [0, 0, shots.size.width * 0.8, 500], WIDE ? 1.25 : 1.12]],
      moves: [[c1, found, true], [tap, search, true]],
      rings: [[said('open', 'looks'), c1 - 0.1, found, 4]],
    });

    wordScene('honest', '', WIDE ? ["It can't bring back a backup", 'that was never made.', 'And if yours is encrypted,', "you'll need its *password.*"] : ["It can't bring", 'back a backup', 'that was', 'never made.', 'And if yours', 'is encrypted,', "you'll need", 'its *password.*'], {});
    endCard(WIDE ? ["But if there's an old laptop", 'in a drawer, go plug it in.'] : ["But if there's", 'an old laptop', 'in a drawer,', 'go plug it in.'], { at: said('end', 'OpenExtract') });
  },

  '5-trust'() {
    wordScene('hook', 'dark', WIDE ? ['A free app that reads', 'the messages on your iPhone.', 'You should be *suspicious.*'] : ['A free app', 'that reads', 'the messages', 'on your iPhone.', 'You should be', '*suspicious.*'], { dim: true });

    const c1 = said('does', 'opens') + 0.6, c2 = said('does', 'inside') - 0.45, c3 = said('does', 'saves') + 0.1;
    appScene(at('does') - 0.3, at('never') - 0.3, [
      [at('does'), "Here's what it *does*"], [said('does', 'opens') - 0.1, 'Opens the backup on *your computer*'], [said('does', 'shows') - 0.1, "Shows you what's *inside*"], [said('does', 'saves') - 0.1, 'Saves what *you choose*'],
    ], {
      states: [[0, 'start'], [c1, 'home'], [c2, 'ray'], [c3, 'ray-dialog']],
      camera: [[c3 + 0.1, [box('ray-dialog', 'pdf')[0], box('ray-dialog', 'pdf')[1] - 60, 398, 470], WIDE ? 1.38 : 1.28]],
      moves: [[c1, box('start', 'found'), true], [c2, box('home', 'Messages'), true], [c3, box('ray', 'save'), true], [said('does', 'where') + 0.4, box('ray-dialog', 'save')]],
    });

    panelScene(at('never') - 0.3, at('code') - 0.3, [[at('never') - 0.05, 'What gets *sent*']], (s, from) => {
      const e = el(s, 'sent'); place(e, PANEL.x, PANEL.y + (WIDE ? 90 : 110), PANEL.w);
      const rows = [['Your messages and photos', 'Never', at('never') - 0.1, said('never', 'Never')], ['Your backup password', 'Never', said('never', 'Your', 1) - 0.15, said('never', 'Never', 1)], ['Who you are', 'No account', said('never', 'There') - 0.15, said('never', 'account')]]
        .map(([what, answer, a, b]) => { const r = el(e, 'fact', `<span>${what}</span><b>${answer}</b>`); return [r, r.lastChild, a, b]; });
      return t => { for (const [r, b, x, y] of rows) { slideIn(r, t, x); const k = ramp(t, y - 0.08, 0.35, out); b.style.opacity = k; b.style.transform = `scale(${lerp(1.5, 1, k)})`; } };
    });

    panelScene(at('code') - 0.3, at('locked') - 0.3, [[at('code') + 0.2, "Don't take it on *faith*"], [said('code', 'code') - 0.1, 'The code is *public*'], [said('code', 'line') - 0.1, 'Read it *line by line*']], (s, from) => {
      const e = el(s, 'code'); place(e, PANEL.x, PANEL.y, PANEL.w, PANEL.h);
      const bar = el(e, 'bar', 'github.com/charleswest775/openextract <span>python/voicemail.py</span>'), body = el(e, 'body', DATA.code);
      return t => { slideIn(e, t, from); body.style.transform = `translateY(${-Math.max(0, t - from) * 92}px)`; bar.style.opacity = 1; };
    });

    wordScene('locked', '', WIDE ? ['Nothing is *locked,* either.', 'No trial running out.', 'No upgrade button standing between', 'you and your *own photos.*'] : ['Nothing is', '*locked,* either.', 'No trial', 'running out.', 'No upgrade button', 'standing between', 'you and your', '*own photos.*'], { cls: 'smaller' });

    if (WIDE) {
      scene(at('who') - 0.3, 'photos', (s, from) => {
        const i = el(s, 'photo', undefined, 'img'); i.src = `${assets}/charles-workshop.jpg`; place(i, 0, 0, W, H); i.style.objectPosition = '50% 60%';
        const shade = el(s, 'shade'), name = el(s, 'name', 'Charles West<small>makes OpenExtract</small>'); place(shade, 0, 0, W, H);
        return t => { i.style.transform = `scale(${1.02 + 0.012 * (t - from)})`; const k = ramp(t, said('who', 'Charles') - 0.1, 0.5, out); show(name, k, (1 - k) * 30); };
      });
    } else {
      panelScene(at('who') - 0.3, at('end') - 0.3, [[at('who') - 0.05, 'Made by *Charles West*']], (s, from) => {
        const e = el(s, 'files'), i = el(e, 'photo', undefined, 'img'); i.src = `${assets}/charles-workshop.jpg`; place(e, PANEL.x, PANEL.y, PANEL.w, 900); Object.assign(i.style, { width: '100%', height: '100%', objectPosition: '34% 50%' });
        return t => { slideIn(e, t, from); i.style.transform = `scale(${1 + 0.01 * (t - from)})`; };
      });
    }
    endCard(['Your phone.', 'Your memories.', 'Your computer.'], { at: said('end', 'See') });
  },
};
