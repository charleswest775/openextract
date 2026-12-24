// Draws a story video frame by frame and joins it to its sound.
//
//   node scripts/story-videos/render.mjs <work folder> <video id> <wide|tall> [--at 3,12.5,40]
//
// With --subtitles it only writes the widescreen cut's .srt.
// With --at it only saves those moments as PNGs in <work folder>/check, to look at.
// CHROMIUM=<path> uses that browser instead of the one Playwright downloads.
// Needs what capture.mjs, voice.py and music.py leave in the work folder, and ffmpeg.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname, APP = path.resolve(HERE, '../..');
const require = createRequire(path.join(APP, 'package.json'));
const { chromium } = require('playwright-core');
const FPS = 30;

const [work, id, shape, flag, times] = process.argv.slice(2);
const W = path.resolve(work), size = shape === 'wide' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
const voice = JSON.parse(fs.readFileSync(path.join(W, 'voice', `${id}.json`)));
const read = f => fs.readFileSync(f, 'utf8');

// What OpenExtract really saved, for the scenes that show files.
const saved = path.join(W, 'saves/wide');
const photosDir = path.join(W, 'photos');
const months = [];
fs.mkdirSync(photosDir, { recursive: true });
for (const y of fs.readdirSync(path.join(saved, 'photos')).sort()) {
  for (const m of fs.readdirSync(path.join(saved, 'photos', y)).sort()) {
    const files = fs.readdirSync(path.join(saved, 'photos', y, m)).sort();
    for (const f of files) { const to = path.join(photosDir, f); if (!fs.existsSync(to)) fs.copyFileSync(path.join(saved, 'photos', y, m, f), to); }
    months.push({ folder: `${y}/${m}`, count: files.length, photos: files.map(f => Number(f.match(/\d+/)[0])) });
  }
}
fs.copyFileSync(path.join(APP, 'src/components/backup/story-photos/charles-workshop.jpg'), path.join(W, 'charles-workshop.jpg'));
function csv(text) {
  return text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(l => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(m => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')));
}
const csvFile = fs.readdirSync(path.join(saved, 'ray-csv')).find(f => f.endsWith('.csv'));
const rows = csv(read(path.join(saved, 'ray-csv', csvFile))).slice(1).map(r => ({ date: r[0].slice(0, 16).replace('T', '  '), sender: r[1], text: r[3], me: r[4] === 'True' }));
const code = read(path.join(APP, 'python/voicemail.py')).split('\n').slice(0, 90).map((l, i) => {
  const safe = l.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const line = /^\s*#/.test(l) ? `<i class="c">${safe}</i>`
    : safe.replace(/("[^"]*"|\b(?:def|class|return|import|from|if|not|or|and|try|with|as|except|self|None|True|False|for|in|else)\b|\b\w+(?=\())/g, m => `<i class="${m[0] === '"' ? 's' : /^(def|class|return|import|from|if|not|or|and|try|with|as|except|self|None|True|False|for|in|else)$/.test(m) ? 'k' : 'f'}">${m}</i>`);
  return `<i class="n">${i + 1}</i>${line}`;
}).join('\n');

// Subtitles for the widescreen cut (the vertical one has its captions drawn in): up to two lines at a time.
function subtitles(file) {
  const cues = [], clock = t => new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace('.', ',');
  const wrap = text => {
    if (text.length <= 42) return text;
    const spaces = [...text.matchAll(/ /g)].map(m => m.index), middle = spaces.reduce((a, b) => (Math.abs(b - text.length / 2) < Math.abs(a - text.length / 2) ? b : a));
    return `${text.slice(0, middle)}\n${text.slice(middle + 1)}`;
  };
  for (const b of voice.beats) {
    let part = [], first = true;
    b.words.forEach((w, i) => {
      part.push(w);
      const text = part.map(x => x[0]).join(' '), next = b.words[i + 1];
      if (next && !(/[.?!]$/.test(w[0]) && text.length > 24) && (text.length + next[0].length <= 80 || text.length + b.words.slice(i + 1).map(x => x[0]).join(' ').length <= 92)) return;
      cues.push(`${cues.length + 1}\n${clock(part[0][1])} --> ${clock(next ? next[1] - 0.04 : b.end + 0.2)}\n${wrap((b.voicemail && first ? '[Voicemail] ' : '') + text.replace(/openextract dot app/i, 'openextract.app'))}\n`);
      part = []; first = false;
    });
  }
  fs.writeFileSync(file, cues.join('\n'));
}

const DATA = {
  voice, shape, assets: pathToFileURL(W).href, shots: JSON.parse(read(path.join(W, 'shots', shape, 'shots.json'))),
  voicemails: fs.readdirSync(path.join(saved, 'voicemails/audio')).filter(f => f.endsWith('.amr')).sort((a, b) => b.match(/\d{4}-\d\d-\d\d/)[0].localeCompare(a.match(/\d{4}-\d\d-\d\d/)[0])),
  months: months.sort((a, b) => b.count - a.count).slice(0, 7).sort((a, b) => a.folder.localeCompare(b.folder)), rows, code,
};
const font = (f, weight, style = 'normal') => {
  const [family, file] = f;
  return `@font-face { font-family: ${family}; font-weight: ${weight}; font-style: ${style}; src: url(${pathToFileURL(path.join(APP, 'node_modules/@fontsource', file, 'files', `${file}-latin-${weight}-${style}.woff2`))}); }`;
};
const G = ['Geist', 'geist'], F = ['Fraunces', 'fraunces'];
const html = `<!doctype html><meta charset="utf-8"><style>${[400, 500, 600].map(w => font(G, w)).join('')}${font(F, 600)}${font(F, 600, 'italic')}${font(["'IBM Plex Mono'", 'ibm-plex-mono'], 400)}${read(path.join(HERE, 'stage.css')).replace('.code i', '.code i')} .code i { font-style: normal; }</style>
<div id="stage"></div><script>window.DATA = ${JSON.stringify(DATA).replace(/</g, '\\u003c')};</script>
<script>${read(path.join(HERE, 'stage.js'))}</script><script>${read(path.join(HERE, 'scenes.js'))}; VIDEOS[DATA.voice.id]();</script>`;
const pageFile = path.join(W, `stage-${id}-${shape}.html`);
fs.writeFileSync(pageFile, html);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--allow-file-access-from-files', '--force-color-profile=srgb'] });
const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
page.on('pageerror', e => { console.error(`${id} ${shape}: ${e.message}`); process.exitCode = 1; });
await page.goto(pathToFileURL(pageFile).href);
await page.evaluate(() => start());
const cdp = await page.context().newCDPSession(page);
const shot = async t => { await page.evaluate(t => seek(t), t); return Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true })).data, 'base64'); };

if (flag === '--at') {
  fs.mkdirSync(path.join(W, 'check'), { recursive: true });
  for (const t of times.split(',').map(Number)) fs.writeFileSync(path.join(W, 'check', `${id}-${shape}-${t.toFixed(1).padStart(4, '0')}.jpg`), await shot(t));
  await browser.close();
  process.exit();
}

const out = path.join(W, 'videos'), frames = Math.round(voice.length * FPS);
fs.mkdirSync(out, { recursive: true });
const file = path.join(out, `openextract-${id}-${shape === 'wide' ? 'widescreen' : 'vertical'}.mp4`);
if (shape === 'wide') subtitles(file.replace('.mp4', '.srt'));
if (flag === '--subtitles') { await browser.close(); process.exit(); }
// Written under another name until it's whole, so a stopped render never leaves a cut-off video behind.
const part = file.replace('.mp4', '.part.mp4');
const ff = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-i', path.join(W, 'voice', `${id}-mix.wav`),
  '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-threads', '2', '-g', '60',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', part], { stdio: ['pipe', 'inherit', 'inherit'] });
const done = new Promise((ok, no) => ff.on('close', c => (c ? no(new Error(`ffmpeg stopped with ${c}`)) : ok())));
for (let i = 0; i < frames; i++) {
  if (!ff.stdin.write(await shot(i / FPS))) await new Promise(r => ff.stdin.once('drain', r));
}
ff.stdin.end();
await done;
fs.renameSync(part, file);
await browser.close();
console.log(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim(), path.basename(file));
