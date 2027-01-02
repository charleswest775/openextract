// Tests for the files the main process writes into a folder the person chose
// (electron/newFile.ts): Timeline files, Contacts, and every PDF. On a full drive
// (OE-329), a folder that's gone or one OpenExtract can't write in, a save says so
// in the engine's own words and leaves no file cut short. The drive is faked by
// answering newFile.ts's require('fs') with one that fills up part of the way.
// Run with: node --test scripts/new-file.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, createElectron, loadElectronModule, freshDir, quietConsole } from './test-helpers/electron-env.mjs';

const quiet = quietConsole(["[save] couldn't write a file"]);
process.on('exit', () => quiet.restore());

/** An error as Node gives it for a failed system call. */
function systemError(code, syscall = 'write') {
  return Object.assign(new Error(`${code}: system said no, ${syscall}`), { code, syscall, errno: -1 });
}

/**
 * Node's fs, but a drive that is full: writing a file there puts half of it on the
 * drive, then `fail` is thrown. `failOn` picks the calls that fail; `under`, the
 * folder they fail in (every folder when null).
 */
function fillingFs({ fail = systemError('ENOSPC'), failOn = ['writeFileSync'], under = null } = {}) {
  const fake = Object.create(fs);
  const state = { failed: 0 };
  const opened = new Map();
  const there = file => under === null
    || String(typeof file === 'number' ? opened.get(file) : file).startsWith(under + path.sep);
  const refuse = () => {
    state.failed++;
    throw fail;
  };
  fake.openSync = (file, ...rest) => {
    if (failOn.includes('openSync') && there(file)) refuse();
    const fd = fs.openSync(file, ...rest);
    opened.set(fd, String(file));
    return fd;
  };
  fake.writeFileSync = (file, data, options) => {
    if (!failOn.includes('writeFileSync') || !there(file)) return fs.writeFileSync(file, data, options);
    const half = Buffer.from(data).subarray(0, Math.max(1, Math.floor(Buffer.byteLength(data) / 2)));
    if (typeof file === 'number') fs.writeSync(file, half);
    else fs.writeFileSync(file, half, typeof options === 'object' ? { flag: options.flag } : undefined);
    refuse();
  };
  for (const name of failOn.filter(n => n !== 'openSync' && n !== 'writeFileSync')) {
    fake[name] = (file, ...rest) => (there(file) ? refuse() : fs[name](file, ...rest));
  }
  return { fs: fake, state };
}

function load(fsStub) {
  return loadElectronModule('newFile', fsStub ? { fs: fsStub } : {}).module;
}

const filesIn = dir => fs.readdirSync(dir).sort();

test("the words are the engine's (python/save_files.py), so every save says the same", () => {
  const python = fs.readFileSync(path.join(root, 'python', 'save_files.py'), 'utf-8');
  const newFile = load();
  for (const name of ['NO_ROOM', 'NO_ROOM_FOR_PDF', 'NOT_ALLOWED', 'UNFINISHED']) {
    const said = python.match(new RegExp(`^${name} = "(.*)"$`, 'm'));
    assert.ok(said, `${name} is in save_files.py`);
    assert.equal(newFile[name], said[1], name);
  }
});

test('writeError: the system\'s errors in words for people; words already for people pass through', () => {
  const { writeError, NO_ROOM, NO_ROOM_FOR_PDF, NOT_ALLOWED, UNFINISHED } = load();
  assert.equal(writeError(systemError('ENOSPC')).message, NO_ROOM);
  assert.equal(writeError(systemError('EDQUOT')).message, NO_ROOM);
  assert.equal(writeError(systemError('ENOSPC'), NO_ROOM_FOR_PDF).message, NO_ROOM_FOR_PDF);
  for (const code of ['EACCES', 'EPERM', 'EROFS']) assert.equal(writeError(systemError(code, 'open')).message, NOT_ALLOWED);
  for (const code of ['ENOENT', 'EIO', 'EBUSY']) assert.equal(writeError(systemError(code, 'open')).message, UNFINISHED);
  const plain = new Error('Choose a folder to save the PDF in.');
  assert.equal(writeError(plain), plain);
});

test('writeNewFile: a drive that fills up part of the way leaves no file, and says there\'s no room', () => {
  const { fs: full, state } = fillingFs();
  const { writeNewFile, NO_ROOM } = load(full);
  const dir = freshDir('new-file-full');
  assert.throws(() => writeNewFile(path.join(dir, 'Timeline.csv'), 'x'.repeat(10_000)), { message: NO_ROOM });
  assert.equal(state.failed, 1);
  assert.deepEqual(filesIn(dir), [], 'the half-written file is removed');
});

test('writeNewFile: a folder that can\'t be written in, or is gone, is said plainly', () => {
  const dir = freshDir('new-file-refused');
  const refused = load(fillingFs({ fail: systemError('EACCES', 'open'), failOn: ['openSync'] }).fs);
  assert.throws(() => refused.writeNewFile(path.join(dir, 'Timeline.csv'), 'x'), { message: refused.NOT_ALLOWED });
  const gone = load();
  assert.throws(() => gone.writeNewFile(path.join(dir, 'unplugged', 'Timeline.csv'), 'x'), { message: gone.UNFINISHED });
  assert.deepEqual(filesIn(dir), []);
});

test('replaceFile replaces the file chosen in the Save dialog, and leaves nothing beside it', () => {
  const { replaceFile } = load();
  const dir = freshDir('replace-file');
  const file = path.join(dir, 'Contacts.vcf');
  fs.writeFileSync(file, 'the old contacts, longer than the new ones');
  replaceFile(file, 'BEGIN:VCARD\r\nFN:Zoë\r\nEND:VCARD\r\n');
  assert.equal(fs.readFileSync(file, 'utf-8'), 'BEGIN:VCARD\r\nFN:Zoë\r\nEND:VCARD\r\n');
  replaceFile(path.join(dir, 'new.csv'), 'a,b');
  assert.deepEqual(filesIn(dir), ['Contacts.vcf', 'new.csv']);
});

test('replaceFile on a full drive: the file that was there is kept as it was, and nothing cut short is left', () => {
  const { fs: full } = fillingFs();
  const { replaceFile, NO_ROOM } = load(full);
  const dir = freshDir('replace-file-full');
  const file = path.join(dir, 'Contacts.csv');
  fs.writeFileSync(file, 'the contacts saved last week');
  assert.throws(() => replaceFile(file, 'x'.repeat(10_000)), { message: NO_ROOM });
  assert.equal(fs.readFileSync(file, 'utf-8'), 'the contacts saved last week');
  assert.deepEqual(filesIn(dir), ['Contacts.csv']);
});

test('replaceFile: a file that can\'t be replaced (Windows: open in another program) leaves no partial', () => {
  const { replaceFile, NOT_ALLOWED } = load(fillingFs({ fail: systemError('EPERM', 'rename'), failOn: ['renameSync'] }).fs);
  const dir = freshDir('replace-file-held');
  const file = path.join(dir, 'Contacts.csv');
  fs.writeFileSync(file, 'open in a spreadsheet');
  assert.throws(() => replaceFile(file, 'new'), { message: NOT_ALLOWED });
  assert.deepEqual(filesIn(dir), ['Contacts.csv']);
  assert.equal(fs.readFileSync(file, 'utf-8'), 'open in a spreadsheet');
});

// ── PDFs: the page is put in this computer's temp folder, the PDF in the chosen one ──

function loadPdf(fill) {
  const temp = freshDir('pdf-temp');
  const out = freshDir('pdf-out');
  const env = createElectron({ paths: { temp } });
  const pdf = loadElectronModule('pdfExport', { electron: env.electron, fs: fillingFs(fill({ temp, out })).fs }).module;
  return { pdf, temp, out };
}

test('nameNewFolder: a folder another program holds a file of (a virus scan) gets its name once it lets go', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const dir = freshDir('name-folder');
    fs.mkdirSync(path.join(dir, 'Mom.partial'));
    const fake = Object.create(fs);
    let held = 2;
    fake.renameSync = (...args) => { if (held-- > 0) throw systemError(code, 'rename'); return fs.renameSync(...args); };
    const newFile = load(fake);
    newFile.RENAME.retryMs = 1;
    assert.equal(await newFile.nameNewFolder(path.join(dir, 'Mom.partial'), path.join(dir, 'Mom')), path.join(dir, 'Mom'));
    assert.deepEqual(filesIn(dir), ['Mom']);
  }
});

test('nameNewFolder: one that stays held, a folder gone, or a name taken by then is an error in plain words', async () => {
  const dir = freshDir('name-folder');
  const from = path.join(dir, 'Mom.partial');
  fs.mkdirSync(from);
  const held = load(Object.assign(Object.create(fs), { renameSync: () => { throw systemError('EPERM', 'rename'); } }));
  Object.assign(held.RENAME, { waitMs: 5, retryMs: 1 });
  await assert.rejects(held.nameNewFolder(from, path.join(dir, 'Mom')), { message: held.NOT_ALLOWED });
  const newFile = load();
  await assert.rejects(newFile.nameNewFolder(path.join(dir, 'nothing'), path.join(dir, 'Mom')), { message: newFile.UNFINISHED });
  // Even an empty folder, which a rename would take the place of
  fs.mkdirSync(path.join(dir, 'Mom'));
  await assert.rejects(newFile.nameNewFolder(from, path.join(dir, 'Mom')), { message: newFile.UNFINISHED });
  assert.deepEqual(filesIn(dir), ['Mom', 'Mom.partial']);
});

test('a PDF with no room in the temp folder to make it says so, and nothing is saved', async () => {
  const { NO_ROOM_FOR_PDF } = load();
  for (const failOn of [['mkdtempSync'], ['writeFileSync']]) {
    const { pdf, temp, out } = loadPdf(({ temp }) => ({ failOn, under: temp }));
    await assert.rejects(pdf.exportHtmlToPdf('<p>Timeline</p>', out, 'Timeline'), { message: NO_ROOM_FOR_PDF }, failOn[0]);
    assert.deepEqual(filesIn(out), []);
    assert.deepEqual(filesIn(temp), [], 'its temporary folder is removed');
  }
});

test('a PDF the chosen folder has no room for: no PDF cut short is left, and it says so', async () => {
  const { NO_ROOM } = load();
  const { pdf, temp, out } = loadPdf(({ out }) => ({ under: out }));
  await assert.rejects(pdf.exportHtmlToPdf('<p>Timeline</p>', out, 'Timeline'), { message: NO_ROOM });
  assert.deepEqual(filesIn(out), []);
  assert.deepEqual(filesIn(temp), []);
});

// ── preload.ts: what the main process threw reaches the window in its own words ──

test("the window gets the save's message, without Electron's \"Error invoking remote method\"", async () => {
  const { NO_ROOM } = load();
  let api;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, exposed) => { api = exposed; } },
    ipcRenderer: {
      invoke: async channel => {
        throw new Error(`Error invoking remote method '${channel}': Error: ${NO_ROOM}`);
      },
      on() {},
      send() {},
      removeListener() {},
      removeAllListeners() {},
    },
  };
  loadElectronModule('preload', { electron });
  await assert.rejects(api.writeFile('/tmp/Contacts.csv', 'x'), { message: NO_ROOM });
  await assert.rejects(api.writeNewFile('/tmp', 'Timeline', 'csv', 'x'), { message: NO_ROOM });
});
