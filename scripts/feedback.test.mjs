// Tests for the in-app feedback report: what gets scrubbed, what the log
// excerpt keeps, and that the GitHub link stays within its limit.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-feedback-test-'));

/**
 * Transpile a TS file to CommonJS in a temp dir, beside the same folders it has in the repo,
 * along with the files it imports by relative path, and require it.
 */
function load(rel) {
  const write = r => {
    const file = path.join(tmp, r.replace(/\.tsx?$/, '.js'));
    if (fs.existsSync(file)) return file;
    const src = fs.readFileSync(path.join(root, r), 'utf-8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out);
    for (const m of out.matchAll(/require\("(\.{1,2}\/[^"]+)"\)/g)) {
      const dep = path.join(path.dirname(r), m[1]);
      for (const ext of ['.ts', '.tsx']) if (fs.existsSync(path.join(root, dep + ext))) write(dep + ext);
    }
    return file;
  };
  return require(write(rel));
}

const main = load('electron/feedback.ts');
const lib = load('src/lib/feedback.ts');
const { PART_MISSING } = load('electron/sidecar.ts');

const secrets = new Map([
  ['/Users/jane', '~'],
  ['jane', '<user>'],
  ['/Users/jane/Library/Application Support/MobileSync/Backup/00008030-001A2B3C4D5E6F70', '<backup folder>'],
  ["Jane's iPhone", '<device name>'],
]);

test('scrubText replaces the backup folder before the home folder', () => {
  const out = main.scrubText(
    "No such file: '/Users/jane/Library/Application Support/MobileSync/Backup/00008030-001A2B3C4D5E6F70/Manifest.db'",
    secrets,
  );
  assert.equal(out, "No such file: '<backup folder>/Manifest.db'");
});

test('scrubText handles Windows paths, including escaped backslashes', () => {
  const win = new Map([['C:\\Users\\Jane', '~']]);
  assert.equal(main.scrubText('open C:\\Users\\Jane\\Desktop\\x', win), 'open ~\\Desktop\\x');
  assert.equal(main.scrubText("'C:\\\\Users\\\\Jane\\\\Desktop'", win), "'~\\\\Desktop'");
  assert.equal(main.scrubText('C:/Users/Jane/Desktop', win), '~/Desktop');
});

test('scrubText removes other home folders, emails, UDIDs, device names and phone numbers', () => {
  const out = main.scrubText(
    "Jane's iPhone: /home/bob/backups failed for bob@example.com, udid 3d0d7e5fb2ce288813306e4d4636395e047a3d28, call +1 (415) 555-0123",
    secrets,
  );
  assert.equal(out, '<device name>: ~/backups failed for <email>, udid <udid>, call <phone>');
});

test('scrubText only replaces a username as a whole word', () => {
  const s = new Map([['ann', '<user>']]);
  assert.equal(main.scrubText('ann ran annotate', s), '<user> ran annotate');
});

test('scrubText leaves dates, times, versions and sizes alone', () => {
  const text = '[12:34:56] 2026-11-02 10:15:00 iOS 17.4.1 size=123456789012 took 0.532s code -32000';
  assert.equal(main.scrubText(text, new Map()), text);
});

test('extractLogExcerpt keeps errors and crashes, drops timings, prints and normal exits', () => {
  const log = [
    '[TIMING 10:00:00] list_calls total=0.1s',
    '[STDERR] Hello from a stray print: secret message text',
    '[RPC ERROR] list_voicemails: Traceback (most recent call last):',
    '  File "voicemail.py", line 10, in list',
    "KeyError: 'ZDATE'",
    '[EXIT] code null',
    '[EXIT] code 0',
    '[EXIT] code 3221225477',
  ].join('\n');
  const out = main.extractLogExcerpt(log);
  assert.match(out, /RPC ERROR\] list_voicemails/);
  assert.match(out, /KeyError: 'ZDATE'/);
  assert.match(out, /\[EXIT\] code 3221225477/);
  assert.doesNotMatch(out, /TIMING|STDERR|secret message|code null|code 0\b/);
});

test('extractLogExcerpt trims long tracebacks but keeps the final error line', () => {
  const tb = ['[RPC ERROR] open_backup: Traceback (most recent call last):'];
  for (let i = 0; i < 40; i++) tb.push(`  File "x.py", line ${i}`);
  tb.push('ValueError: bad manifest');
  const out = main.extractLogExcerpt(tb.join('\n'));
  assert.ok(out.split('\n').length <= 18);
  assert.match(out, /ValueError: bad manifest$/);
});

test('extractLogExcerpt keeps the stderr traceback of a crash at startup', () => {
  const log = [
    '[STDERR] some stray print with message text',
    '[STDERR] Traceback (most recent call last):',
    '[STDERR] File "main.py", line 36, in <module>',
    '    from backup import BackupManager',
    "ModuleNotFoundError: No module named 'ios_backup_core'",
    '[EXIT] code 1',
  ].join('\n');
  const out = main.extractLogExcerpt(log);
  assert.match(out, /^\[STDERR\] Traceback/);
  assert.match(out, /ModuleNotFoundError/);
  assert.match(out, /\[EXIT\] code 1$/);
  assert.doesNotMatch(out, /stray print/);
});

// #169: the bootloader's summary line arrived in the same stderr chunk as the end of
// the traceback, and the report kept only "[EXIT] code 1".
test('extractLogExcerpt keeps the traceback when the bootloader error shares its chunk', () => {
  const log = [
    '[STDERR] Traceback (most recent call last):',
    '[STDERR] File "main.py", line 36, in <module>',
    '  File "Crypto\\Util\\_raw_api.py", line 319, in load_pycryptodome_raw_lib',
    "OSError: Cannot load native module 'Crypto.Util._cpuid_c': Cannot load '_cpuid_c.pyd': [WinError 4551] An Application Control policy has blocked this file",
    "[PYI-6512:ERROR] Failed to execute script 'main' due to unhandled exception!",
    '[EXIT] code 1',
  ].join('\r\n');
  const out = main.extractLogExcerpt(log);
  assert.match(out, /^\[STDERR\] Traceback/);
  assert.match(out, /WinError 4551/);
  assert.match(out, /\[PYI-6512:ERROR\] Failed to execute script/);
  assert.match(out, /\[EXIT\] code 1$/);
});

test('extractLogExcerpt keeps the bootloader error of a crash before Python started', () => {
  const log = [
    '[STDERR] [PYI-6512:ERROR] Failed to load Python DLL \'C:\\Users\\x\\AppData\\Local\\Temp\\_MEI2\\python311.dll\'.',
    'LoadLibrary: An Application Control policy has blocked this file.',
    '[EXIT] code 4294967295',
  ].join('\n');
  const out = main.extractLogExcerpt(log);
  assert.match(out, /Failed to load Python DLL/);
  assert.match(out, /LoadLibrary: An Application Control policy/);
  assert.match(out, /\[EXIT\] code 4294967295$/);
});

// ── Which errors a report takes from the engine log (#298) ──────────────────
//
// The log was one file that only grew, and a report took the last few errors in it. A
// report about a video, sent from 0.17.0, carried three backup.start errors from 0.15.0
// and an export_photos error from 0.14.0. Now the log starts over each time the app
// opens, the one before is kept beside it, and a report takes errors only from those two.

const ERR = (method, why) => `[RPC ERROR] ${method}: Traceback (most recent call last):\n  File "main.py", line 782, in handle_request\n${why}\n`;
const TIMING = '[TIMING 10:00:00] list_calls total=0.1s\n';
const LAST_TIME = 'The last time OpenExtract was open:';
const THIS_TIME = 'This time:';
// What a test needs of an excerpt: which errors, under which of the two headings.
const outline = excerpt => excerpt.split('\n').filter(l => l === LAST_TIME || l === THIS_TIME || /Error: /.test(l));
let logFolders = 0;

/** A fresh log folder, and `open(version, when)`: the app opening, as main.ts does it. */
function engineLog() {
  const folder = path.join(tmp, `sessions-${++logFolders}`);
  fs.mkdirSync(folder);
  const logPath = path.join(folder, 'python_log.txt');
  return {
    logPath,
    previousPath: path.join(folder, 'python_log.previous.txt'),
    files: () => fs.readdirSync(folder).sort(),
    write: text => fs.appendFileSync(logPath, text),
    open(version, when) {
      const rec = new main.FeedbackRecorder(logPath, version);
      rec.beginSession(new Date(when));
      return rec;
    },
  };
}

/** Run `fn` while the old log can't be moved aside, as when another OpenExtract has it open on Windows. */
function whileTheLogCannotBeMoved(fn) {
  const rename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
  try {
    return fn();
  } finally {
    fs.renameSync = rename;
  }
}

test('a report takes the errors from this time the app was opened, as it always read', () => {
  const log = engineLog();
  const rec = log.open('0.17.1', '2026-11-19T08:40:02.345Z');
  assert.equal(fs.readFileSync(log.logPath, 'utf-8'), '[START] OpenExtract 0.17.1 at 2026-11-19T08:40:02Z\n');
  log.write(TIMING + ERR('get_photo_path', "KeyError: 'ZFILENAME'") + TIMING);
  // No heading when every error is from this time, and never the [START] line or its date.
  assert.equal(rec.diagnostics().logExcerpt, [
    '[RPC ERROR] get_photo_path: Traceback (most recent call last):',
    '  File "main.py", line 782, in handle_request',
    "KeyError: 'ZFILENAME'",
  ].join('\n'));
});

test('errors an older version wrote are left out (the report in #297)', () => {
  const log = engineLog();
  log.open('0.14.0', '2026-11-12T09:00:00Z');
  log.write(ERR('export_photos', 'BrokenPipeError: [Errno 32] Broken pipe'));
  log.open('0.15.0', '2026-11-13T07:39:00Z');
  log.write(ERR('backup.start', 'RuntimeError: pymobiledevice3 is not installed. Run: pip install pymobiledevice3').repeat(3));
  const rec = log.open('0.17.0', '2026-11-18T08:30:00Z');
  log.write(TIMING.repeat(5));
  assert.equal(rec.diagnostics().logExcerpt, '', 'nothing failed this time, and the time before was another version');
  log.write(ERR('get_photo_path', "KeyError: 'ZFILENAME'"));
  assert.deepEqual(outline(rec.diagnostics().logExcerpt), ["KeyError: 'ZFILENAME'"]);
});

test('a crash that made someone reopen the app is still in the report, and says it was the time before', () => {
  const log = engineLog();
  log.open('0.17.1', '2026-11-18T21:03:11Z');
  log.write([
    TIMING.trim(),
    '[STDERR] Traceback (most recent call last):',
    '[STDERR] File "main.py", line 36, in <module>',
    "ModuleNotFoundError: No module named 'ios_backup_core'",
    '[EXIT] code 1',
    '',
  ].join('\n'));
  const rec = log.open('0.17.1', '2026-11-19T08:40:02Z');
  const crash = [
    LAST_TIME,
    '[STDERR] Traceback (most recent call last):',
    '[STDERR] File "main.py", line 36, in <module>',
    "ModuleNotFoundError: No module named 'ios_backup_core'",
    '[EXIT] code 1',
  ];
  assert.equal(rec.diagnostics().logExcerpt, crash.join('\n'), 'nothing has failed this time, and the heading says so');
  log.write(ERR('list_notes', "KeyError: 'ZNOTE'"));
  assert.equal(rec.diagnostics().logExcerpt, [
    ...crash,
    '',
    THIS_TIME,
    '[RPC ERROR] list_notes: Traceback (most recent call last):',
    '  File "main.py", line 782, in handle_request',
    "KeyError: 'ZNOTE'",
  ].join('\n'));
});

test('only this time and the time before: the log keeps two, and so does a report', () => {
  const log = engineLog();
  log.open('0.17.1', '2026-11-17T10:00:00Z');
  log.write(ERR('list_calls', 'KeyError: three times ago'));
  log.open('0.17.1', '2026-11-18T10:00:00Z');
  log.write(ERR('list_notes', 'KeyError: the time before'));
  const rec = log.open('0.17.1', '2026-11-19T10:00:00Z');
  log.write(ERR('list_photos', 'KeyError: this time'));
  assert.deepEqual(outline(rec.diagnostics().logExcerpt), [LAST_TIME, 'KeyError: the time before', THIS_TIME, 'KeyError: this time']);
  // The log can't grow without end: nothing older than the time before is kept on disk.
  assert.deepEqual(log.files(), ['python_log.previous.txt', 'python_log.txt']);
  assert.doesNotMatch(fs.readFileSync(log.previousPath, 'utf-8') + fs.readFileSync(log.logPath, 'utf-8'), /three times ago/);
});

test('a log from before the app marked each time it opened is set aside, not sent', () => {
  const log = engineLog();
  // What 0.17.0 and earlier leave behind: no [START] lines, whichever versions wrote it.
  const old = ERR('backup.start', 'RuntimeError: pymobiledevice3 is not installed. Run: pip install pymobiledevice3') + TIMING;
  log.write(old);
  const rec = log.open('0.17.1', '2026-11-19T08:40:02Z');
  assert.equal(rec.diagnostics().logExcerpt, '');
  assert.equal(fs.readFileSync(log.previousPath, 'utf-8'), old, 'moved, not lost');
  assert.match(fs.readFileSync(log.logPath, 'utf-8'), /^\[START\] OpenExtract 0\.17\.1 /);
  // And the next time, that old log is gone.
  log.open('0.17.1', '2026-11-20T08:00:00Z');
  assert.doesNotMatch(fs.readFileSync(log.previousPath, 'utf-8'), /pymobiledevice3/);
});

test('a long session still reports its latest errors, under the right heading', () => {
  const log = engineLog();
  log.open('0.17.1', '2026-11-18T21:03:11Z');
  log.write(TIMING.repeat(9000) + ERR('list_notes', 'KeyError: late the time before'));  // far more than a report reads
  const rec = log.open('0.17.1', '2026-11-19T08:40:02Z');
  log.write(ERR('list_calls', 'KeyError: early this time') + TIMING.repeat(9000) + ERR('list_photos', 'KeyError: late this time'));
  assert.ok(fs.statSync(log.logPath).size > 300_000 && fs.statSync(log.previousPath).size > 300_000);
  assert.deepEqual(outline(rec.diagnostics().logExcerpt),
    [LAST_TIME, 'KeyError: late the time before', THIS_TIME, 'KeyError: late this time']);
});

test('when the old log cannot be moved, this time\'s errors are still told apart from it', () => {
  const log = engineLog();
  log.open('0.17.1', '2026-11-18T21:03:11Z');
  log.write(ERR('list_notes', 'KeyError: the time before') + '[TIMING 21:05:00] cut off mid-li');
  const rec = whileTheLogCannotBeMoved(() => log.open('0.17.1', '2026-11-19T08:40:02Z'));
  assert.deepEqual(log.files(), ['python_log.txt'], 'one file, with both times in it');
  assert.match(fs.readFileSync(log.logPath, 'utf-8'), /cut off mid-li\n\[START\] OpenExtract 0\.17\.1 at 2026-11-19T08:40:02Z\n$/);
  assert.equal(rec.diagnostics().logExcerpt, '');
  log.write(ERR('list_photos', 'KeyError: this time'));
  assert.deepEqual(outline(rec.diagnostics().logExcerpt), ['KeyError: this time']);
});

test('a log that was deleted or replaced while the app was open is read from its start', () => {
  const log = engineLog();
  log.open('0.17.1', '2026-11-18T21:03:11Z');
  log.write(TIMING.repeat(50));
  const rec = whileTheLogCannotBeMoved(() => log.open('0.17.1', '2026-11-19T08:40:02Z'));  // this time starts partway into the file
  fs.writeFileSync(log.logPath, ERR('list_photos', 'KeyError: after it was replaced'));     // shorter than where this time began
  assert.deepEqual(outline(rec.diagnostics().logExcerpt), ['KeyError: after it was replaced']);
  fs.rmSync(log.logPath);
  assert.equal(rec.diagnostics().logExcerpt, '');
});

test('with no log from the time before, an older one left beside it is removed', () => {
  const log = engineLog();
  fs.writeFileSync(log.previousPath, '[START] OpenExtract 0.17.1 at 2026-11-10T08:00:00Z\n' + ERR('list_notes', 'KeyError: long ago'));
  const rec = log.open('0.17.1', '2026-11-19T08:40:02Z');
  assert.deepEqual(log.files(), ['python_log.txt']);
  assert.equal(rec.diagnostics().logExcerpt, '');
});

test('a log folder that cannot be written to stops nothing', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'no-such-folder', 'python_log.txt'), '0.17.1');
  assert.doesNotThrow(() => rec.beginSession(new Date('2026-11-19T08:40:02Z')));
  assert.equal(rec.diagnostics().logExcerpt, '');
});

test('extractLogExcerpt keeps the last four errors and says which are from an earlier time', () => {
  const session = n => `[START] OpenExtract 0.17.1 at 2026-11-1${n}T08:00:00Z\n`;
  const text = session(1) + ERR('a', 'KeyError: 1') + session(2) + TIMING + session(3)
    + ERR('b', 'KeyError: 2') + ERR('c', 'KeyError: 3') + ERR('d', 'KeyError: 4');
  assert.deepEqual(outline(main.extractLogExcerpt(text)),
    [LAST_TIME, 'KeyError: 1', THIS_TIME, 'KeyError: 2', 'KeyError: 3', 'KeyError: 4']);
  // One more error this time pushes the old one out, and the headings go with it.
  assert.deepEqual(outline(main.extractLogExcerpt(text + ERR('e', 'KeyError: 5'))),
    ['KeyError: 2', 'KeyError: 3', 'KeyError: 4', 'KeyError: 5']);
  // Errors, then the app opened again and nothing has failed since.
  assert.deepEqual(outline(main.extractLogExcerpt(session(1) + ERR('a', 'KeyError: 1') + session(2) + TIMING)), [LAST_TIME, 'KeyError: 1']);
  // A crash's traceback is looked for only in its own time.
  const crash = '[STDERR] Traceback (most recent call last):\n[STDERR] ValueError: the time before\n' + session(3) + '[EXIT] code 1\n';
  assert.equal(main.extractLogExcerpt(crash), '[EXIT] code 1');
  // Opened twice in the same second: two times all the same, though their lines read alike.
  assert.deepEqual(outline(main.extractLogExcerpt(session(1) + ERR('a', 'KeyError: 1') + session(1) + ERR('b', 'KeyError: 2'))),
    [LAST_TIME, 'KeyError: 1', THIS_TIME, 'KeyError: 2']);
  // The [START] lines and their dates never come out.
  assert.doesNotMatch(main.extractLogExcerpt(text), /START|2026/);
});

// ── Where the engine was when a call ran out of time (OE-354) ───────────────
//
// OE-354's report said a background read of one conversation never answered, for hours,
// and nothing more. The engine now writes its stack into the log when the app's time
// limit for a call is up (python/stuck_stack.py), in faulthandler's words.

const STUCK_FRAMES = [
  '  File "/Users/jane/Applications/OpenExtract.app/Contents/Resources/engine/ios_backup_core/text.py", line 120 in clean_message_text',
  '  File "ios_backup_core/extractors/messages.py", line 690 in get_messages',
  '  File "messages.py", line 415 in get_messages',
  '  File "main.py", line 436 in get_messages',
  '  File "main.py", line 1238 in handle_request',
  '  File "main.py", line 1310 in run',
  '  File "main.py", line 1345 in <module>',
];
/** faulthandler's dump: a helper thread first, then the engine's main thread. */
const stuckStack = (frames = STUCK_FRAMES) => [
  'Timeout (0:05:00)!',
  'Thread 0x000000016caab000 (most recent call first):',
  '  File "threading.py", line 324 in wait',
  '  File "device_backup.py", line 88 in _keep_alive',
  '',
  'Thread 0x00000001f0a96240 (most recent call first):',
  ...frames,
  '',
].join('\n');

test('extractLogExcerpt keeps where the engine was stuck: the main thread, innermost first (OE-354)', () => {
  const log = '[TIMING 10:00:00] list_conversations total=0.4s\n' + stuckStack() + '[TIMING 13:28:00] get_messages total=12000.1s\n';
  const expected = ['Timeout (0:05:00)!', 'Thread 0x00000001f0a96240 (most recent call first):', ...STUCK_FRAMES].join('\n');
  assert.equal(main.extractLogExcerpt(log), expected);
  // The engine's own text writes end lines with \r\n on Windows.
  assert.equal(main.extractLogExcerpt(log.replace(/\n/g, '\r\n')), expected);
});

test('a very deep stack keeps its innermost frames and the call it was on', () => {
  const frames = Array.from({ length: 60 }, (_, i) => `  File "lib.py", line ${i + 1} in level_${i + 1}`);
  const out = main.extractLogExcerpt(stuckStack(frames)).split('\n');
  assert.deepEqual(out.slice(0, 3), ['Timeout (0:05:00)!', 'Thread 0x00000001f0a96240 (most recent call first):', frames[0]]);
  assert.deepEqual(out.slice(-5), ['  …', ...frames.slice(-4)]);
  assert.equal(out.length, 2 + 24 + 1);
});

test('the stack stays in the report when more errors than are sent come after it', () => {
  const later = [1, 2, 3, 4, 5].map(n => ERR('get_photo_thumbnail', `KeyError: ${n}`)).join('');
  const out = main.extractLogExcerpt(ERR('list_notes', 'KeyError: before') + stuckStack() + later);
  assert.match(out, /^Timeout \(0:05:00\)!\n/);
  assert.deepEqual(outline(out), ['KeyError: 3', 'KeyError: 4', 'KeyError: 5']);
  // Several: the last one.
  const twice = stuckStack(['  File "photos.py", line 9 in first_time']) + stuckStack() + later;
  assert.doesNotMatch(main.extractLogExcerpt(twice), /first_time/);
});

test('a report sends the stack with the home folder taken out', () => {
  const log = engineLog();
  const rec = log.open('0.27.4', '2026-12-21T09:00:00Z');
  log.write(stuckStack().replace(/\/Users\/jane/g, os.homedir()));
  const excerpt = rec.diagnostics().logExcerpt;
  assert.match(excerpt, /^Timeout \(0:05:00\)!$/m);
  assert.match(excerpt, /line 120 in clean_message_text$/m);
  assert.ok(!excerpt.includes(os.homedir()), 'the home folder is in the report');
});

test('a crash\'s exit code is not mistaken for a phone number', () => {
  const out = main.scrubText('[EXIT] code 3221225477\nCall me on 415 555 0132', new Map());
  assert.match(out, /\[EXIT\] code 3221225477/);
  assert.match(out, /Call me on <phone>/);
});

test('the [START] line is not mistaken for a phone number or a known problem', () => {
  // scrubText replaces long runs of digits. "0.17.1 2026-11" was one, which is why the line says "at".
  for (const version of ['0.9.1', '0.17.1', '0.17.10', '1.0.0', '12.34.56']) {
    for (const when of ['2026-11-19T08:40:02Z', '2027-01-01T00:00:00Z', '2030-12-31T23:59:59.999Z']) {
      const mark = main.sessionMark(version, new Date(when));
      assert.equal(main.scrubText(mark, new Map()), mark);
      assert.match(mark, /^\[START\] OpenExtract \S+ at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    }
  }
  // Nor does a known fix's pattern match it: 0.15.0 has one, tied to "App: OpenExtract 0.15.0".
  const text = `${main.sessionMark('0.15.0', new Date('2026-11-13T07:39:00Z'))}\n[ERROR STARTING] nothing, this is a log line`;
  assert.deepEqual(site.matchKnownFixes({ kind: 'broken', details: 'Photos look wrong', diagnostics: text }).map(f => f.id), ['engine-did-not-start']);
});

test('FeedbackRecorder keeps backup facts but not names, and scrubs recorded errors', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.9.0');
  rec.recordCall('open_backup', { udid: 'abcd1234efgh', backup_dir: '/Volumes/Ext/MyBackups/abcd1234efgh' }, {
    ok: true,
    result: { status: 'open', info: { udid: 'abcd1234efgh', device_name: 'Kim Phone', product_type: 'iPhone14,2', product_version: '17.4', encrypted: true, size_gb: 54.23, backup_dir: '/Volumes/Ext/MyBackups/abcd1234efgh' } },
  });
  rec.recordCall('list_calls', {}, { ok: true, result: { calls: [] } });
  rec.recordCall('list_voicemails', {}, { ok: false, error: 'Kim Phone: cannot read /Volumes/Ext/MyBackups/abcd1234efgh/Manifest.db' });
  rec.recordCall('list_voicemails', {}, { ok: false, error: 'Kim Phone: cannot read /Volumes/Ext/MyBackups/abcd1234efgh/Manifest.db' });
  // An empty_reason is a legitimate empty state, not a failure.
  rec.recordCall('list_notes', {}, { ok: true, result: { error: 'needs encryption', empty_reason: 'requires_encryption' } });
  // Nor is a video, which has no thumbnail.
  rec.recordCall('get_photo_thumbnail', {}, { ok: true, result: { error: 'video', is_video: true } });

  const d = rec.diagnostics('Error for Kim Phone');
  assert.deepEqual(d.backup, { model: 'iPhone14,2', iosVersion: '17.4', encrypted: true, sizeGB: 54.2 });
  assert.deepEqual(d.loaded, ['get_photo_thumbnail', 'list_calls', 'list_notes', 'open_backup']);
  assert.deepEqual(d.failed, ['list_voicemails']);
  assert.equal(d.recentErrors.length, 1);
  assert.equal(d.recentErrors[0].count, 2);
  assert.equal(d.recentErrors[0].message, '<device name>: cannot read <backup folder>/Manifest.db');
  assert.equal(d.reportedError, 'Error for <device name>');
  assert.doesNotMatch(JSON.stringify(d), /Kim Phone|MyBackups|abcd1234efgh/);
});

test('a device name that is only the product name is not private (OE-235)', () => {
  for (const name of ['iPhone', 'iphone', ' IPHONE ', 'iPhone 15 Pro', 'iPhone15Pro', 'iPhone  15  Pro Max', 'iPhone 16e',
    'iPhone 6s Plus', 'iPhone SE (3rd generation)', 'iPhone XS Max', 'iPhone XR', 'iPhone Air', 'iPad',
    'iPad Air (5th generation)', 'iPad Pro (12.9-inch) (6th generation)', 'iPad Pro 11-inch (M4)', 'iPad mini 4',
    'iPad (10th generation)', 'iPod touch', 'iPod touch (7th generation)']) {
    assert.equal(main.isProductName(name), true, name);
  }
  for (const name of ["Kim's iPhone", 'Kim’s iPhone', 'iPhone de Kim', 'iPhone von Kim', 'iPhone Kim', 'iPhone Max',
    'iPhone 15 Pro Kim', 'Work phone', 'Kim', 'iPhone 1985']) {
    assert.equal(main.isProductName(name), false, name);
  }
});

test('a phone named "iPhone" leaves the word iPhone readable in a report (OE-235)', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.23.0');
  const info = { udid: 'abcd1234efgh', device_name: 'iPhone', product_type: 'iPhone14,2', product_version: '26.1', encrypted: false, size_gb: 12, backup_dir: '/b/abcd1234efgh' };
  rec.recordCall('list_backups', {}, {
    ok: true,
    result: { backups: [info, { udid: 'ijkl5678mnop', device_name: 'iPhone 15 Pro', backup_dir: '/b/ijkl5678mnop' }] },
  });
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, { ok: true, result: { status: 'open', info } });
  const error = "DEVICE_SERVICE_REQUIRED: To find your iPhone, OpenExtract needs Apple Devices, Apple's free iPhone app for Windows";
  rec.recordCall('list_devices', {}, { ok: false, error });

  const d = rec.diagnostics('My iPhone 15 Pro backup in /b/ijkl5678mnop');
  assert.equal(d.recentErrors[0].message, error);
  assert.equal(d.reportedError, 'My iPhone 15 Pro backup in <backup folder>');
  assert.doesNotMatch(JSON.stringify(d), /<device name>/);
});

test("a phone's own name is still replaced in full, and the word iPhone on its own is not", () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.23.0');
  rec.recordCall('list_backups', {}, {
    ok: true,
    result: { backups: [{ udid: 'abcd1234efgh', device_name: "Kim's iPhone", backup_dir: '/b/abcd1234efgh' }] },
  });
  rec.recordCall('list_devices', {}, { ok: false, error: "Kim's iPhone is locked. Unlock your iPhone, then search again" });

  const d = rec.diagnostics();
  assert.equal(d.recentErrors[0].message, '<device name> is locked. Unlock your iPhone, then search again');
  assert.doesNotMatch(JSON.stringify(d), /Kim/);
});

test('a backup that stopped partway is noted in the facts (OE-31)', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.9.0');
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, {
    ok: true,
    result: { status: 'open', info: { udid: 'abcd1234efgh', device_name: 'Kim Phone', product_type: 'iPhone13,4', product_version: '18.4.1', encrypted: false, size_gb: null, backup_dir: '/b', unfinished: true } },
  });
  const d = rec.diagnostics();
  assert.deepEqual(d.backup, { model: 'iPhone13,4', iosVersion: '18.4.1', encrypted: false, sizeGB: null, unfinished: true });
  assert.match(lib.formatDiagnostics(d), /Backup: iPhone13,4 · iOS 18\.4\.1 · not encrypted · didn't finish/);
});

test('files missing from the backup folder are noted in the facts (OE-102)', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.9.0');
  const open = { status: 'open', info: { udid: 'abcd1234efgh', product_type: 'iPhone14,4', product_version: '26.5.2', encrypted: false, size_gb: null, backup_dir: '/b' } };
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, { ok: true, result: open });
  rec.recordCall('check_backup_files', { udid: 'abcd1234efgh' }, {
    ok: true, result: { listed: 40000, missing: 1234, missing_by_area: { photos: 1200, messages: 0, other: 34 } },
  });
  const d = rec.diagnostics();
  assert.equal(d.backup.missingFiles, 1234);
  assert.match(lib.formatDiagnostics(d), /Backup: iPhone14,4 · iOS 26\.5\.2 · not encrypted · 1234 files missing from its folder/);
  assert.deepEqual(d.loaded, ['check_backup_files', 'open_backup']);

  // Opening a backup again starts over; nothing missing adds nothing.
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, { ok: true, result: open });
  rec.recordCall('check_backup_files', { udid: 'abcd1234efgh' }, { ok: true, result: { listed: 40000, missing: 0 } });
  assert.equal(rec.diagnostics().backup.missingFiles, undefined);
  assert.doesNotMatch(lib.formatDiagnostics(rec.diagnostics()), /missing from its folder/);
  assert.match(lib.formatDiagnostics({ ...rec.diagnostics(), backup: { missingFiles: 1 } }), /Backup: 1 file missing from its folder/);
});

test('Voicemail counts go in the facts as numbers and extensions only (OE-342/343)', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'missing-log.txt'), '0.9.0');
  const open = { status: 'open', info: { udid: 'abcd1234efgh', product_type: 'iPhone12,1', product_version: '17.6.1', encrypted: false, size_gb: null, backup_dir: '/b' } };
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, { ok: true, result: open });
  rec.recordCall('check_voicemail', { udid: 'abcd1234efgh' }, {
    ok: true,
    result: {
      lists: { voicemail: 40, spam: 3, deleted: 1250 }, no_recording: { voicemail: 0, spam: 0, deleted: 180 },
      recordings: 1113, stores: 2, unlisted_stores: 1, deleted_table: 5,
      recording_only: 62, recording_only_named: 40,
      // Only short lower-case extensions (and "other") are names the engine gives; anything else is dropped
      other_files: { '.plist': 2, '.summary': 6, 'Jane Appleseed': 4, '.WAV': 1, '.m4a': -3 },
    },
  });
  const d = rec.diagnostics();
  assert.deepEqual(d.backup.voicemail, {
    lists: { voicemail: 40, spam: 3, deleted: 1250 }, noRecording: { voicemail: 0, spam: 0, deleted: 180 },
    recordings: 1113, stores: 2, unlistedStores: 1, deletedTable: 5,
    recordingOnly: 62, recordingOnlyNamed: 40, otherFiles: { '.plist': 2, '.summary': 6 },
  });
  const text = lib.formatDiagnostics(d);
  assert.match(text, /^Voicemail: 40 Voicemail, 3 Spam, 1250 Deleted · 180 with no recording in the backup \(Deleted 180\) · 1113 recordings · 2 voicemail\.db \(1 not read\) · 62 of the Deleted are only a recording \(40 with who and when\) · 5 in its deleted table · other files: 2 \.plist, 6 \.summary$/m);
  assert.doesNotMatch(text, /Jane/);
  // Left out with the rest of the backup's details
  assert.doesNotMatch(lib.formatDiagnostics(d, new Set(['backup'])), /Voicemail:/);

  // Every voicemail with its recording, nothing else in the folder
  rec.recordCall('check_voicemail', { udid: 'abcd1234efgh' }, {
    ok: true, result: { lists: { voicemail: 318, spam: 14, deleted: 205 }, no_recording: {}, recordings: 537, stores: 1, unlisted_stores: 0, deleted_table: 0, other_files: {} },
  });
  assert.match(lib.formatDiagnostics(rec.diagnostics()),
    /^Voicemail: 318 Voicemail, 14 Spam, 205 Deleted · every one has its recording · 537 recordings · 1 voicemail\.db$/m);

  // A new backup opened starts over; an answer that isn't counts adds nothing
  rec.recordCall('open_backup', { udid: 'abcd1234efgh' }, { ok: true, result: open });
  rec.recordCall('check_voicemail', { udid: 'abcd1234efgh' }, { ok: true, result: { error: 'Voicemail is in this backup but could not be read.' } });
  assert.equal(rec.diagnostics().backup.voicemail, undefined);
  assert.doesNotMatch(lib.formatDiagnostics(rec.diagnostics()), /Voicemail:/);
});

const diag = {
  appVersion: '0.9.0', os: 'macOS 14.3.0 (arm64)',
  backup: { model: 'iPhone14,2', iosVersion: '17.4', encrypted: false, sizeGB: 12.5 },
  loaded: ['list_calls'], failed: ['list_voicemails'],
  recentErrors: [{ at: '2026-11-02T10:15:00.000Z', method: 'list_voicemails', message: 'boom', count: 3 }],
  logExcerpt: "[RPC ERROR] list_voicemails: Traceback\nKeyError: '```'",
  reportedError: 'boom',
};

test('formatDiagnostics lists the facts and keeps code fences balanced', () => {
  const text = lib.formatDiagnostics(diag);
  assert.match(text, /OpenExtract 0\.9\.0 on macOS/);
  assert.match(text, /iPhone14,2 · iOS 17\.4 · not encrypted · 12\.5 GB/);
  assert.match(text, /list_voicemails \(×3\): boom/);
  assert.equal((text.match(/```/g) || []).length % 2, 0);
});

test('githubIssueUrl uses the in-app template and prefills its fields', () => {
  const form = { kind: 'missing', area: 'calls', details: 'Export came out empty', diagnostics: lib.formatDiagnostics(diag) };
  const { url, shortened } = lib.githubIssueUrl(form);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://github.com/charleswest775/openextract/issues/new');
  assert.equal(u.searchParams.get('template'), 'in_app_feedback.yml');
  assert.equal(u.searchParams.get('title'), '[Feedback] Calls: Export came out empty');
  assert.equal(u.searchParams.get('kind'), 'Something in my backup is missing or wrong');
  assert.equal(u.searchParams.get('area'), 'Calls');
  assert.equal(u.searchParams.get('details'), 'Export came out empty');
  assert.equal(shortened, false);
});

test('long reports are shortened to fit and say so', () => {
  const huge = 'line of log output with some detail\n'.repeat(2000);
  const form = { kind: 'broken', area: 'general', details: 'It crashed', diagnostics: 'App: x\n```\n' + huge + '```' };
  const gh = lib.githubIssueUrl(form);
  assert.ok(gh.url.length <= lib.GITHUB_URL_BUDGET, `github url ${gh.url.length}`);
  assert.equal(gh.shortened, true);
  const diagnostics = new URL(gh.url).searchParams.get('diagnostics');
  assert.match(diagnostics, /full report is on your clipboard/);
  assert.equal((diagnostics.match(/```/g) || []).length % 2, 0);

  assert.match(lib.fullReport(form), /What happened:\nIt crashed\n/);
});

test('a very long description still fits in the GitHub link', () => {
  const form = { kind: 'idea', area: 'export', details: 'please '.repeat(3000), diagnostics: 'App: x' };
  const gh = lib.githubIssueUrl(form);
  assert.ok(gh.url.length <= lib.GITHUB_URL_BUDGET);
  assert.equal(gh.shortened, true);
});

test('every area and kind in the app has a label the workflow maps', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/feedback-labels.yml'), 'utf-8');
  for (const a of lib.FEEDBACK_AREAS) assert.ok(wf.includes(`'${a.label}'`), `workflow is missing area "${a.label}"`);
  for (const k of lib.FEEDBACK_KINDS) assert.ok(wf.includes(JSON.stringify(k.label)), `workflow is missing kind "${k.label}"`);
});

// ── Sending reports: the site's API (website/static/api) and the app's side (electron/feedbackReports.ts) ──

const site = require(path.join(root, 'website/static/api/_lib/feedback.js'));
const reports = load('electron/feedbackReports.ts');

const TOKEN = 'a'.repeat(48);
const goodReport = (over = {}) => ({
  kind: 'broken',
  area: 'open_backup',
  details: 'It says the engine is not running',
  diagnostics: 'App: OpenExtract 0.9.0 on Windows 10.0.26300 (x64)\nFailed: list_backups\n- 18:16:09 list_backups: Python sidecar is not running',
  token: TOKEN,
  ...over,
});

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** Just enough of GitHub's issues API: create and get. */
function fakeGitHub() {
  const issues = new Map();
  const calls = [];
  let next = 1;
  return {
    issues,
    calls,
    fetch: async (url, init = {}) => {
      calls.push({ url, init });
      const m = url.match(/\/repos\/[^/]+\/[^/]+\/issues(?:\/(\d+))?$/);
      if (!m) return reply(404, {});
      if (!m[1] && init.method === 'POST') {
        const b = JSON.parse(init.body);
        const issue = { ...b, number: next++, state: 'open', labels: (b.labels || []).map(name => ({ name })) };
        issues.set(issue.number, issue);
        return reply(201, issue);
      }
      const issue = issues.get(Number(m[1]));
      return issue ? reply(200, issue) : reply(404, {});
    },
  };
}

const env = { GITHUB_FEEDBACK_TOKEN: 'ghp_test' };
let ipCounter = 0;
const jsonReq = (body, ip = `198.51.100.${++ipCounter}`) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
  body,
});

function memoryStore() {
  const data = {};
  return {
    data,
    get: (k, fallback) => (k in data ? data[k] : fallback),
    set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); },
  };
}

/** The app's fetch, answered by the site's functions instead of the network. */
function siteFetch(gh, ip = '192.0.2.1') {
  return async (url, init) => {
    const fn = new URL(url).pathname === '/api/feedback' ? site.receiveReport : site.lookUpReport;
    const out = await fn(jsonReq(JSON.parse(init.body), ip), env, gh.fetch);
    return reply(out.status, out.body);
  };
}

test('the site knows the same kinds and areas as the app, with the workflow\'s labels', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/feedback-labels.yml'), 'utf-8');
  const workflowLabels = (key) => {
    const m = wf.match(new RegExp(`${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: \\[([^\\]]*)\\]`));
    assert.ok(m, `workflow has no labels for ${key}`);
    return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  };
  assert.deepEqual(Object.keys(site.KINDS), lib.FEEDBACK_KINDS.map(k => k.id));
  assert.deepEqual(Object.keys(site.AREAS), lib.FEEDBACK_AREAS.map(a => a.id));
  for (const k of lib.FEEDBACK_KINDS) {
    assert.equal(site.KINDS[k.id].label, k.label);
    assert.deepEqual(site.KINDS[k.id].labels, workflowLabels(JSON.stringify(k.label)));
  }
  for (const a of lib.FEEDBACK_AREAS) {
    assert.equal(site.AREAS[a.id].label, a.label);
    assert.deepEqual(site.AREAS[a.id].labels, workflowLabels(`'${a.label}'`));
  }
});

test('the site rejects reports it can\'t file, with messages a user can act on', () => {
  assert.match(site.validateReport(goodReport({ kind: 'nope' })).error, /type/);
  assert.match(site.validateReport(goodReport({ details: '   ' })).error, /describe/);
  assert.match(site.validateReport(goodReport({ details: 'x'.repeat(8001) })).error, /too long/);
  assert.match(site.validateReport(goodReport({ email: 'not an email' })).error, /email/);
  assert.match(site.validateReport(goodReport({ token: 'short' })).error, /update/i);
  const ok = site.validateReport(goodReport({ email: '  pat@example.com ', details: '  spaced  ' }));
  assert.equal(ok.report.email, 'pat@example.com');
  assert.equal(ok.report.details, 'spaced');
});

test('a filed report has the issue form\'s headings, its labels, and the code\'s hash last', () => {
  const report = site.validateReport(goodReport({ email: 'pat@example.com', diagnostics: 'Backup: iPhone17,1 · iOS 27.0' })).report;
  assert.equal(site.issueTitle(report), lib.issueTitle({ ...report, diagnostics: '' }));
  const body = site.issueBody(report);
  for (const h of ['### Type', '### Part of the app', '### What happened?', '### Diagnostics', '### Reply to']) {
    assert.ok(body.includes(h), h);
  }
  assert.ok(body.includes('`pat@example.com`'));
  assert.ok(!body.includes(TOKEN), 'the code itself is never stored');
  assert.ok(site.tokenMatches(body, TOKEN));
  assert.ok(!site.tokenMatches(body, 'b'.repeat(48)));
  assert.deepEqual(site.issueLabels(report).sort(), ['feedback', 'bug', 'python-engine', 'ios-compat', 'has-email'].sort());
});

test('a lookalike code line in the user\'s text doesn\'t unlock the report', () => {
  const fake = site.issueBody(site.validateReport(goodReport({ token: 'b'.repeat(48) })).report).split('\n').pop();
  const report = site.validateReport(goodReport({ details: `hello\n${fake}` })).report;
  const body = site.issueBody(report);
  assert.ok(!site.tokenMatches(body, 'b'.repeat(48)));
  assert.ok(site.tokenMatches(body, TOKEN));
});

test('a thank-you needs no message, never carries diagnostics, and gets only its own labels', () => {
  const bare = site.validateReport(goodReport({ kind: 'thanks', area: 'messages', details: '  ', quote: true }));
  assert.equal(bare.error, undefined);
  assert.equal(bare.report.details, '');
  assert.equal(bare.report.diagnostics, '', 'dropped even if an app sends some');
  assert.equal(bare.report.quote, false, 'nothing to quote');
  assert.equal(site.issueTitle(bare.report), '[Thanks] Messages');
  assert.equal(site.issueTitle(bare.report), lib.issueTitle(bare.report));
  const body = site.issueBody(bare.report);
  for (const h of ['### Type', '### Part of the app', '### What happened?', '### OK to quote on openextract.app', '### Diagnostics', '### Reply to']) {
    assert.ok(body.includes(h), h);
  }
  assert.ok(body.includes('_No message, just a thank-you._'));
  assert.ok(body.includes('### OK to quote on openextract.app\n\nNo\n'));
  assert.ok(!body.includes('sidecar'));
  assert.ok(site.tokenMatches(body, TOKEN));
  // No area labels, so searching "messages" still finds only problems.
  assert.deepEqual(site.issueLabels(bare.report).sort(), ['feedback', 'thanks']);
  assert.deepEqual(site.matchKnownFixes({ ...bare.report, details: 'Python sidecar is not running' }), []);

  const worded = site.validateReport(goodReport({
    kind: 'thanks', area: 'voicemail', details: "Got my mum's voicemails back.\nThank you!", email: 'pat@example.com', quote: true,
  })).report;
  assert.equal(site.issueTitle(worded), "[Thanks] Voicemail: Got my mum's voicemails back.");
  assert.equal(site.issueTitle(worded), lib.issueTitle(worded));
  assert.ok(site.issueBody(worded).includes('### OK to quote on openextract.app\n\nYes, without their name'));
  assert.deepEqual(site.issueLabels(worded).sort(), ['feedback', 'has-email', 'ok-to-quote', 'thanks']);

  // Only an explicit true counts, and only on a thank-you.
  assert.equal(site.validateReport(goodReport({ kind: 'thanks', details: 'x', quote: 'yes' })).report.quote, false);
  assert.equal(site.validateReport(goodReport({ quote: true })).report.quote, false);
  assert.ok(!site.issueBody(site.validateReport(goodReport()).report).includes('OK to quote'));
});

test('known fixes match on the error text and, where given, the system', () => {
  const engine = site.matchKnownFixes(site.validateReport(goodReport()).report);
  assert.deepEqual(engine.map(f => f.id), ['engine-did-not-start']);
  const fda = (os) => site.matchKnownFixes(site.validateReport(goodReport({
    diagnostics: `App: OpenExtract 0.9.0 on ${os}\n- open_backup: PermissionError: Operation not permitted`,
  })).report).map(f => f.id);
  assert.deepEqual(fda('macOS 15.1 (arm64)'), ['mac-full-disk-access']);
  assert.deepEqual(fda('Windows 10.0.26300 (x64)'), []);
  assert.deepEqual(site.matchKnownFixes(site.validateReport(goodReport({ details: 'Photos look fine', diagnostics: '' })).report), []);
});

// #298: a report from 0.17.0 and earlier carries the last errors in the engine log, whichever
// version wrote them. An old traceback must not bring up "install 0.13.0" for someone on 0.17.0.
test('a fix for a bug that a version fixed is not shown to someone on that version or a later one', () => {
  const OLD_ERROR = '[RPC ERROR] list_photos: Traceback (most recent call last):\nTypeError: Object of type bytes is not JSON serializable';
  const from = app => site.matchKnownFixes({ kind: 'broken', details: "A video won't open", diagnostics: `${app}\n\nEngine log (errors only):\n${OLD_ERROR}` }).map(f => f.id);
  assert.deepEqual(from('App: OpenExtract 0.12.0 on macOS 15.1 (arm64)'), ['ios6-photos-stop-engine']);
  assert.deepEqual(from('App: OpenExtract 0.13.0 on macOS 15.1 (arm64)'), [], 'the version that fixed it');
  assert.deepEqual(from('App: OpenExtract 0.17.0 on macOS 27.2.1 (arm64)'), []);
  assert.deepEqual(from('App: OpenExtract 0.9.10 on Windows 10.0.26300 (x64)'), ['ios6-photos-stop-engine'], '0.9.10 is older than 0.13.0');
  // A report that doesn't say which version it came from still gets the answer.
  assert.deepEqual(from('Removed by the sender.'), ['ios6-photos-stop-engine']);

  // A fix without a fixed version is advice, good on every version.
  const report = { kind: 'broken', details: 'it broke', diagnostics: 'App: OpenExtract 9.0.0 on macOS 15.1 (arm64)\nPython sidecar is not running' };
  const fix = (id, extra = {}) => ({ id, title: id, text: id, match: /sidecar/, ...extra });
  const ids = fixes => site.matchKnownFixes(report, fixes).map(f => f.id);
  assert.deepEqual(ids([fix('advice'), fix('old-bug', { fixedIn: '0.13.0' }), fix('not-yet', { fixedIn: '9.0.1' })]), ['advice', 'not-yet']);
  // Every fix that names the version that fixed it reads as an older version's problem.
  for (const f of KNOWN_FIXES.filter(k => k.fixedIn)) {
    assert.match(f.text, /install the latest version/i, `${f.id} tells people to update, which is wrong once they have`);
  }
});

test('a known fix can hide a vaguer one whose advice would be wrong', () => {
  const report = site.validateReport(goodReport({ details: 'it broke', diagnostics: 'Python sidecar is not running' })).report;
  const fix = (id, extra = {}) => ({ id, title: id, text: id, match: /sidecar/, ...extra });
  const ids = fixes => site.matchKnownFixes(report, fixes).map(f => f.id);
  assert.deepEqual(ids([fix('vague'), fix('other')]), ['vague', 'other']);
  assert.deepEqual(ids([fix('specific', { hides: ['vague'] }), fix('vague'), fix('other')]), ['specific', 'other']);
  // Only a fix that matched hides anything.
  assert.deepEqual(ids([fix('specific', { match: /nope/, hides: ['vague'] }), fix('vague')]), ['vague']);
});

// Known fixes against what the app really says. Each error below is copied from the
// code that produces it, so a fix whose pattern drifts from the real wording fails
// here instead of quietly never showing.

const { KNOWN_FIXES } = require(path.join(root, 'website/static/api/_lib/known-fixes.js'));
const MAC = 'macOS 15.1 (arm64)';
const WINDOWS = 'Windows 10.0.26300 (x64)';
const LINUX = 'Linux 7.2.0 (x64)';
let fixReports = 0;
// Every report counts against the site's rate limit (60 per instance in 10 minutes), which the
// rate-limit tests further down rely on having to themselves. So each known-fix report is sent
// with a clock of its own, a 10-minute window apart and long ago.
const RATE_WINDOW = 10 * 60 * 1000;
const LONG_AGO = Date.now() - 100_000 * RATE_WINDOW;

/** Known fixes the site answers with, for a report built the way the app builds one. */
async function knownFixesFor({ kind = 'broken', area = 'open_backup', details = "Something isn't working", os = MAC, errors = [], appErrors = [], log = '', reportedError, version = '0.9.1' } = {}) {
  const logPath = path.join(tmp, `engine-log-${++fixReports}.txt`);
  const rec = new main.FeedbackRecorder(logPath, version);
  // As in the app: the log starts over when the app opens, then the engine writes to it.
  rec.beginSession();
  fs.appendFileSync(logPath, log);
  for (const [method, error] of errors) rec.recordCall(method, {}, { ok: false, error });
  // Errors in OpenExtract itself, as electron/main.ts logAppError records them (it also writes them to the log).
  for (const [where, message] of appErrors) {
    fs.appendFileSync(logPath, `[12:00:00] ${main.appErrorLine(where, message)}\n`);
    rec.recordAppError(where, message);
  }
  const diagnostics = lib.formatDiagnostics({ ...rec.diagnostics(reportedError), os });
  const report = goodReport({ kind, area, details, diagnostics, token: fixReports.toString(16).padStart(48, '7') });
  const out = await site.receiveReport(jsonReq(report), env, fakeGitHub().fetch, LONG_AGO + fixReports * RATE_WINDOW);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  return out.body.knownFixes.map(f => f.id);
}

// iphone_backup_decrypt's IncorrectPassphraseError, wrapped by open_local_backup() in
// ios-backup-core (src/ios_backup_core/backup.py) and passed on by python/backup.py.
const WRONG_PASSWORD = 'Failed to decrypt backup: Failed to decrypt keys: incorrect passphrase?';

test('the password fix shows for the engine\'s real wrong-password error', async () => {
  // What the unlock dialog shows, which the report lists under recent errors.
  assert.deepEqual(await knownFixesFor({ errors: [['open_backup', WRONG_PASSWORD]] }), ['backup-password']);
  assert.deepEqual(await knownFixesFor({ os: WINDOWS, errors: [['open_backup', WRONG_PASSWORD]] }), ['backup-password']);
  // The same failure in the engine log (python/main.py writes "[RPC ERROR] <method>: <traceback>").
  const log = [
    '[RPC ERROR] open_backup: Traceback (most recent call last):',
    '  File "ios_backup_core/backup.py", line 432, in open_local_backup',
    '  File "iphone_backup_decrypt/iphone_backup.py", line 126, in _read_and_unlock_keybag',
    'iphone_backup_decrypt.exceptions.IncorrectPassphraseError: Failed to decrypt keys: incorrect passphrase?',
    '',
    'The above exception was the direct cause of the following exception:',
    '',
    'Traceback (most recent call last):',
    '  File "main.py", line 508, in handle_request',
    '  File "backup.py", line 419, in open_backup',
    `ValueError: ${WRONG_PASSWORD}`,
  ].join('\n');
  assert.deepEqual(await knownFixesFor({ log }), ['backup-password']);
});

test('the password fix shows when people describe the problem in their own words', async () => {
  for (const details of [
    'It keeps saying wrong passphrase',
    'I forgot the password I used for the backup',
    "I can't remember my backup password",
    "I've forgotten the encryption password",
    'It says my password is incorrect',
  ]) {
    assert.deepEqual(await knownFixesFor({ details }), ['backup-password'], details);
  }
});

test('the password fix doesn\'t show for other decryption, passcode or password problems', async () => {
  // A damaged backup: iphone_backup_decrypt's _open_temp_database(), wrapped by ios-backup-core.
  assert.deepEqual(await knownFixesFor({ errors: [['open_backup', 'Failed to decrypt backup: Manifest.db file does not contain any data!']] }), []);
  // The iPhone's own lock while making a backup (python/device_backup.py).
  assert.deepEqual(await knownFixesFor({
    errors: [['backup.start', 'PASSCODE_REQUIRED: Your iPhone is locked. Unlock it with your passcode, keep it unlocked while the backup starts, then click Retry.']],
  }), []);
  assert.deepEqual(await knownFixesFor({ details: 'Could the app remember my password?' }), []);
  // Other passwords people forget. The fix tells them to Reset All Settings, which erases
  // the saved Wi-Fi passwords some of them are hoping to get back.
  for (const [kind, area, details] of [
    ['idea', 'general', 'I forgot my Wi-Fi password. Can OpenExtract show saved Wi-Fi passwords from my backup?'],
    ['other', 'general', "I don't remember my Apple ID password, can I still use this?"],
    ['idea', 'general', "I can't remember my Instagram password, does the backup have my saved passwords"],
    ['missing', 'notes', "Forgot my notes password and the locked notes don't show"],
    ['missing', 'general', 'Forgot to mention: passwords from Keychain are missing too'],
    ['other', 'general', "I can't remember my Screen Time passcode or password"],
  ]) {
    assert.deepEqual(await knownFixesFor({ kind, area, details }), [], details);
  }
});

// python/device_backup.py _device_service_error(), now and up to 0.10.0.
const WINDOWS_NO_DEVICE_SERVICE = "DEVICE_SERVICE_REQUIRED: To find your iPhone, OpenExtract needs Apple Devices, Apple's free iPhone app for Windows, and it isn't installed. Install it from the Microsoft Store, then search again.";
const OLD_NO_DEVICE_SERVICE = 'Cannot connect to Apple Mobile Device Service. On Windows, install iTunes or the Apple Devices app from the Microsoft Store, then make sure it is running before searching for devices.';

// One real error per known fix; the last test checks that every fix has one.
const REAL_ERRORS = [
  // python/device_backup.py in 0.15.0, whose engine was built without pyimg4's package metadata
  // (OE-50, OE-51, OE-54), and the end of the engine log's traceback.
  {
    fix: 'backups-fail-in-0-15-0',
    os: WINDOWS,
    area: 'create_backup',
    version: '0.15.0',
    errors: [['backup.start', 'pymobiledevice3 is not installed. Run: pip install pymobiledevice3']],
    log: [
      '[RPC ERROR] backup.start: Traceback (most recent call last):',
      '  File "pyimg4\\__init__.py", line 7, in <module>',
      '  File "importlib\\metadata\\__init__.py", line 565, in from_name',
      'importlib.metadata.PackageNotFoundError: No package metadata was found for pyimg4',
      'During handling of the above exception, another exception occurred:',
      'Traceback (most recent call last):',
      '  File "device_backup.py", line 687, in start_backup',
      'RuntimeError: pymobiledevice3 is not installed. Run: pip install pymobiledevice3',
    ].join('\n'),
  },
  // python/main.py in 0.12.0, exiting on list_photos' raw bytes from an iOS 6 backup (OE-26 to
  // OE-28): the engine log's traceback, then every call after it. Reinstalling (engine-did-not-start)
  // wouldn't help, so that fix is hidden.
  {
    fix: 'ios6-photos-stop-engine',
    errors: [['list_photos', 'Sidecar exited with code 1'], ['get_messages', 'Python sidecar is not running']],
    log: [
      '[STDERR] Traceback (most recent call last):',
      '  File "main.py", line 618, in <module>',
      '[STDERR] File "main.py", line 602, in run',
      '  File "json/__init__.py", line 231, in dumps',
      '  File "json/encoder.py", line 180, in default',
      'TypeError: Object of type bytes is not JSON serializable',
      "[PYI-53468:ERROR] Failed to execute script 'main' due to unhandled exception!",
      '[EXIT] code 1',
    ].join('\n'),
  },
  // electron/sidecar.ts call(), once the engine has stopped (#169).
  { fix: 'engine-did-not-start', os: WINDOWS, errors: [['list_backups', 'Python sidecar is not running']] },
  // PyInstaller's launcher, when a file of the engine's isn't there (OE-378), up to 0.27.6 ...
  {
    fix: 'engine-files-missing',
    os: WINDOWS,
    errors: [['list_backups', 'Python sidecar is not running']],
    log: "[STDERR] [PYI-4242:ERROR] Failed to load Python DLL 'C:\\Users\\jane\\AppData\\Local\\Programs\\openextract\\resources\\python\\\n[STDERR] _internal\\python311.dll'.\nLoadLibrary: The specified module could not be found.\n[EXIT] code 4294967295",
  },
  // ... and as electron/sidecar.ts PART_MISSING says it since.
  { fix: 'engine-files-missing', os: WINDOWS, errors: [['open_backup', PART_MISSING]] },
  // Windows refused the file, which is there: installing again wouldn't help.
  {
    fix: 'engine-did-not-start',
    os: WINDOWS,
    errors: [['list_backups', 'Python sidecar is not running']],
    log: "[STDERR] [PYI-4242:ERROR] Failed to load Python DLL 'C:\\Users\\jane\\AppData\\Local\\Programs\\openextract\\resources\\python\\_internal\\python311.dll'.\nLoadLibrary: An Application Control policy has blocked this file.\n[EXIT] code 4294967295",
  },
  // electron/sidecar.ts start(): the launch failed, written to the engine log.
  { fix: 'engine-did-not-start', log: '[ERROR STARTING] spawn /Applications/OpenExtract.app/Contents/Resources/engine/openextract-engine ENOENT' },
  // electron/main.ts: the window ended from Task Manager while Windows' folder picker was open
  // (OE-287, OE-311), as the time before's log says it, and a window that stopped responding then.
  {
    fix: 'windows-folder-window-stops-responding',
    os: WINDOWS,
    log: '[21:11:03] [APP ERROR] window-gone: killed (code 1), while a file picker was open (for 95 s)\n[EXIT] code 1\n',
  },
  { fix: 'windows-folder-window-stops-responding', os: WINDOWS, appErrors: [['not-responding', 'The window stopped responding, while a file picker was open (for 40 s).']] },
  // 0.26.0 said only that a picker was open.
  { fix: 'windows-folder-window-stops-responding', os: WINDOWS, log: '[21:11:03] [APP ERROR] window-gone: killed (code 1), while a file picker was open\n' },
  // electron/main.ts chooserDidNotOpen: a Linux desktop's file chooser answered without showing (OE-308).
  { fix: 'linux-file-chooser-does-not-open', os: LINUX, appErrors: [['picker', "The window for choosing a folder didn't open: the desktop's file chooser answered without showing it."]] },
  { fix: 'linux-file-chooser-does-not-open', os: LINUX, area: 'export', appErrors: [['picker', "The window for choosing where to save didn't open: the desktop's file chooser answered without showing it."]] },
  // 0.26.0 and earlier logged nothing: what someone might write.
  { fix: 'linux-file-chooser-does-not-open', os: LINUX, details: 'Clicking Open a backup folder does nothing, the folder picker never appears.' },
  // python/backup.py _permission_error() on macOS.
  {
    fix: 'mac-full-disk-access',
    errors: [['list_backups', 'FULL_DISK_ACCESS_REQUIRED: macOS is blocking OpenExtract from reading /Users/jane/Library/Application Support/MobileSync/Backup. Open System Settings → Privacy & Security → Full Disk Access, turn on OpenExtract, then quit and reopen OpenExtract.']],
  },
  // The same, for a folder whose long path pushes "Full Disk Access" past where the report cuts the line.
  {
    fix: 'mac-full-disk-access',
    errors: [['open_backup', `FULL_DISK_ACCESS_REQUIRED: macOS is blocking OpenExtract from reading /Volumes/Backups 2TB/${'Old Mac Migration/'.repeat(10)}MobileSync/Backup. Open System Settings → Privacy & Security → Full Disk Access, turn on OpenExtract, then quit and reopen OpenExtract.`]],
  },
  // Python's own error for a folder macOS blocks, in the engine log.
  {
    fix: 'mac-full-disk-access',
    log: "[RPC ERROR] get_backup_size: Traceback (most recent call last):\n  File \"backup.py\", line 505, in get_backup_size\nPermissionError: [Errno 1] Operation not permitted: '/Users/jane/Library/Application Support/MobileSync/Backup/00008030-001A2B3C4D5E6F70'",
  },
  // src/App.tsx, after browsing to a folder with no backup in it; sent with "Report this problem".
  {
    fix: 'no-backups-found',
    reportedError: 'No iPhone backups found in /Users/jane/Desktop/iPhone stuff. Pick the parent folder that contains a UDID-named subfolder (e.g. MobileSync/Backup).',
  },
  // The same after #191: the engine's words on what the folder held, then where to look.
  {
    fix: 'no-backups-found',
    reportedError: "No iPhone backups found in C:\\Users\\jane\\Desktop. OpenExtract looked 4 folders deep (12 folders and 30 files at the top) and found no backup. Choose the backup's own folder (the one with Manifest.db in it) or the folder it's in.",
  },
  { fix: 'backup-password', errors: [['open_backup', WRONG_PASSWORD]] },
  // The iPhone's own storage full, which 0.10.1 blamed on the drive (OE-10).
  {
    fix: 'iphone-full',
    area: 'create_backup',
    details: "its says 960 Gigs of free space isn't enough on my external drive??",
    errors: [['backup.start', 'Not enough free space for this backup. The drive you chose only has 961 GB free. Free up space or choose a folder on an external drive, then try again.']],
    log: [
      '[RPC ERROR] backup.start: Traceback (most recent call last):',
      '  File "device_backup.py", line 654, in _run_backup',
      "pymobiledevice3.exceptions.NotEnoughDiskSpaceError: Device refused the backup: {'ErrorCode': 105, 'ErrorDescription': 'Failed to create snapshot: No space left on device (28) at path \"/private/var\" (MBErrorDomain/105)', 'MessageName': 'Response'}. The device counts every hardlink and clone at full size, because each is stored as a separate file in the backup, so this can far exceed the data stored on the device.",
      '',
      'The above exception was the direct cause of the following exception:',
      '',
      'Traceback (most recent call last):',
      '  File "main.py", line 509, in backup_start',
      'RuntimeError: Not enough free space for this backup. The drive you chose only has 961 GB free. Free up space or choose a folder on an external drive, then try again.',
    ].join('\n'),
  },
  // python/device_backup.py _IPHONE_FULL, from the version after 0.10.1.
  {
    fix: 'iphone-full',
    area: 'create_backup',
    errors: [['backup.start', 'Your iPhone is too full to make a backup: it needs some free space of its own to prepare one. Free up space on the iPhone (Settings > General > iPhone Storage shows what takes the most), then try again.']],
  },
  // The iPhone filling up partway (OE-377): its own words, as the app showed them up to 0.27.6 ...
  {
    fix: 'iphone-full',
    os: LINUX,
    area: 'create_backup',
    errors: [['backup.start', "The device reported an error: {'ErrorCode': 1, 'ErrorDescription': 'The operation couldn’t be completed. (SqliteErrorDomain error 13 - database or disk is full) (SqliteErrorDomain/13). Underlying error: The operation couldn’t be completed. No space left on device (NSPOSIXErrorDomain/28).', 'MessageName': 'Response'}."]],
  },
  // ... and python/device_backup.py _IPHONE_FILLED_UP since.
  {
    fix: 'iphone-full',
    area: 'create_backup',
    errors: [['backup.start', "Your iPhone ran out of free space while it was making the backup. The drive the backup goes to isn't the problem. Free up a few GB on the iPhone (Settings > General > iPhone Storage shows what takes the most), then try again."]],
  },
  // python/device_backup.py _disk_full_message() when the iPhone said how much room it needs.
  {
    fix: 'backup-drive-full',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', 'Not enough free space for this backup. It needs more than 118 GB free, but the drive you chose has 62 GB free. Free up space or choose a folder on an external drive, then try again.']],
  },
  // The same with the folder in OneDrive (OE-212). Reports leave out the folder, so up to 0.21.0
  // only the person's words say so; later versions add electron/syncedFolder.ts's note.
  {
    fix: 'backup-folder-in-cloud-storage',
    os: WINDOWS,
    area: 'create_backup',
    details: 'I am trying to backup my phone to my OneDrive, which has 85% of 1 TB available. The backup keeps failing. How do I resolve this?',
    errors: [['backup.start', 'Not enough free space for this backup. It needs more than 229 GB free, but the drive you chose has 175 GB free. Free up space or choose a folder on an external drive, then try again.']],
  },
  {
    fix: 'backup-folder-in-cloud-storage',
    area: 'create_backup',
    errors: [['backup.start', "Not enough free space for this backup. It needs more than 120 GB free, but the drive you chose has 80 GB free. The folder you chose is in iCloud Drive, so the space in your iCloud Drive account doesn't count: the backup is saved on this computer's own drive. Free up space or choose a folder on an external drive, then try again."]],
  },
  // pymobiledevice3's MissingValueError for an iPhone that never made an encrypted backup (OE-12).
  { fix: 'encrypted-backup-no-such-value', os: WINDOWS, area: 'create_backup', errors: [['backup.start', 'No such value.']] },
  // MBErrorDomain/104 as 0.10.1 showed it (OE-6, OE-8), and as later versions word it.
  {
    fix: 'iphone-could-not-send-files',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', "The device reported an error: {'ErrorCode': 104, 'ErrorDescription': 'Multiple errors uploading files (MBErrorDomain/104)', 'MessageName': 'Response'}.\nPlease report it at https://github.com/doronz88/pymobiledevice3/issues, with the output of the same command run with -v (`pymobiledevice3 -v ...`), so support for it can be added."]],
  },
  {
    fix: 'iphone-could-not-send-files',
    area: 'create_backup',
    errors: [['backup.start', "Your iPhone couldn't send some of its files. Restart your iPhone, plug it back in, then try again."]],
  },
  // MBErrorDomain/207 from a work or school managed iPhone (OE-242), and the later wording.
  {
    fix: 'managed-iphone-needs-backup-password',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', "The device reported an error: {'ErrorCode': 207, 'ErrorDescription': 'No backup password set when required by device management (MBErrorDomain/207)', 'MessageName': 'Response'}.\nPlease report it at https://github.com/doronz88/pymobiledevice3/issues, with the output of the same command run with -v (`pymobiledevice3 -v ...`), so support for it can be added."]],
  },
  {
    fix: 'managed-iphone-needs-backup-password',
    area: 'create_backup',
    errors: [['backup.start', "Your iPhone is managed by a work or school, and its rules allow only backups with a password. Tick Encrypt backup, choose a password you'll remember (you'll need it to open the backup), then try again."]],
  },
  // MBErrorDomain/205 after an earlier try stopped partway (OE-6), and the later wording.
  {
    fix: 'unfinished-backup-folder',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', "The device reported an error: {'ErrorCode': 205, 'ErrorDescription': 'Error reading backup manifest properties (MBErrorDomain/205). Underlying error: Error deserializing properties: Cannot parse a NULL or zero-length data (MBErrorDomain/11).', 'MessageName': 'Response'}."]],
  },
  {
    fix: 'unfinished-backup-folder',
    area: 'create_backup',
    errors: [['backup.start', "The folder you chose has an unfinished backup of this iPhone from an earlier try, and the iPhone can't continue it. Choose a new, empty folder, then try again."]],
  },
  // Windows refusing to let the backup tidy up its own files (OE-11), and the later wording.
  {
    fix: 'backup-folder-access-denied',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', "[WinError 5] Access is denied: 'D:\\\\iPhone backups\\\\00008030-001A2B3C4D5E6F70\\\\Snapshot\\\\00'"]],
  },
  {
    fix: 'backup-folder-access-denied',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', "OpenExtract wasn't allowed to change a file in the backup folder. This can happen when another program, such as OneDrive or antivirus software, is using it. Choose a new, empty folder outside OneDrive or other synced folders, then try again."]],
  },
  // The connection dropping partway: as 0.12.0 worded it with the iPhone still listed (OE-29)
  // and with it gone (OE-31), then python/device_backup.py _CONNECTION_DROPPED and
  // electron/main.ts COMPUTER_SLEPT from the version after 0.12.0.
  {
    fix: 'backup-connection-dropped',
    os: MAC,
    area: 'create_backup',
    details: 'it keeps disconnecting partway through, and I never touch the cable',
    errors: [['backup.start', "The connection to your iPhone was terminated unexpectedly. Make sure you have tapped 'Trust' on the device when prompted, and that the cable is securely connected. Then try again."]],
  },
  {
    fix: 'backup-connection-dropped',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', 'DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished. Plug it back in, unlock it, then click Retry.']],
  },
  {
    fix: 'backup-connection-dropped',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', 'DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished. If it stayed plugged in, the computer may have gone to sleep or the USB connection dropped. Keep the computer plugged in and awake, plug the iPhone straight into it rather than into a hub, unlock it, then click Retry.']],
  },
  {
    fix: 'backup-connection-dropped',
    os: WINDOWS,
    area: 'create_backup',
    errors: [['backup.start', 'The connection to your iPhone dropped partway through the backup, after 3.2 GB. This usually means the computer went to sleep or the USB connection was interrupted. Keep the computer plugged in and awake, plug the iPhone straight into it rather than into a hub, then try again.']],
  },
  {
    fix: 'backup-connection-dropped',
    os: MAC,
    area: 'create_backup',
    errors: [['backup.start', 'DEVICE_DISCONNECTED: Your computer went to sleep during the backup, which disconnects the iPhone. Keep the computer plugged in with its lid open until the backup finishes, then click Retry.']],
  },
  // python/device_backup.py _device_service_error() on Windows without Apple Devices or iTunes.
  { fix: 'windows-apple-devices', os: WINDOWS, errors: [['backup.list_devices', WINDOWS_NO_DEVICE_SERVICE]] },
  // The same in 0.10.0, pasted into the report by hand (OE-4).
  {
    fix: 'windows-apple-devices',
    os: WINDOWS,
    area: 'general',
    details: OLD_NO_DEVICE_SERVICE,
    errors: [['backup.list_devices', OLD_NO_DEVICE_SERVICE]],
  },
  // electron/sidecar.ts call() giving up on the iPhone search after 5 minutes, when an iPhone never
  // answered (OE-37, OE-8, OE-31).
  {
    fix: 'iphone-search-timed-out',
    os: WINDOWS,
    area: 'create_backup',
    version: '0.13.0',
    errors: [['backup.list_devices', 'Sidecar call timed out: backup.list_devices']],
  },
  // electron/sidecar.ts call() giving up on a photo save after 5 minutes in 0.10.2, and the
  // thumbnails that waited behind it (OE-14).
  {
    fix: 'saving-timed-out',
    os: WINDOWS,
    area: 'photos',
    errors: [['export_photos', 'Sidecar call timed out: export_photos'], ['get_photo_thumbnail', 'Sidecar call timed out: get_photo_thumbnail']],
  },
  // electron/pdfExport.ts in 0.27.3: a Messages "Save all" as PDFs given up on at one conversation
  // after an hour without progress, five hours in (OE-351).
  {
    fix: 'pdf-save-stopped-on-one-conversation',
    os: WINDOWS,
    area: 'messages',
    version: '0.27.3',
    errors: [['pdf:export_conversations', 'Sidecar call timed out: export_conversation. The first 366 PDFs were saved before this happened.']],
  },
  // Later versions: one conversation of a "Save all" given up on, and the save stopped because the
  // engine was still busy with it, as electron/main.ts records them; and one conversation on its own.
  {
    fix: 'pdf-save-stopped-on-one-conversation',
    os: MAC,
    area: 'whatsapp',
    version: '0.28.0',
    errors: [
      ['pdf:export_whatsapp_chat', 'Sidecar call timed out: export_whatsapp_chat'],
      ['pdf:export_whatsapp_chats', "One chat went an hour without getting any further, so OpenExtract stopped waiting for it, but it's still busy with that one. Quit and reopen OpenExtract, then save the chats that weren't saved."],
    ],
  },
  {
    fix: 'pdf-save-stopped-on-one-conversation',
    os: WINDOWS,
    area: 'messages',
    version: '0.28.0',
    errors: [['pdf:export_conversation', 'Saving this PDF went an hour without getting any further, so OpenExtract stopped waiting. Quit and reopen OpenExtract, then save less at a time, or save it as a web page instead.']],
  },
  // electron/sidecar.ts call() giving up on a backup after 2 hours in all, still copying, in 0.12.0
  // (OE-17, OE-18, OE-31).
  {
    fix: 'backup-stopped-after-2-hours',
    os: WINDOWS,
    area: 'create_backup',
    version: '0.12.0',
    errors: [['backup.start', 'Sidecar call timed out: backup.start']],
  },
  // Photos the backup lists whose files aren't in its folder, as 0.17.0 reported them (OE-102),
  // and the line later diagnostics add (python/backup_files.py via check_backup_files).
  // SQLite's words reading an open backup whose drive dropped out (OE-337), and what python/backup.py
  // DRIVE_READ_ERROR says instead once the app has tried again.
  {
    fix: 'backup-drive-dropped-out',
    os: WINDOWS,
    area: 'messages',
    version: '0.27.0',
    details: 'All my messages say disk I/O error',
    errors: [['get_messages', 'disk I/O error'], ['get_messages', 'disk I/O error'], ['export_conversation', 'disk I/O error']],
  },
  {
    fix: 'backup-drive-dropped-out',
    os: WINDOWS,
    area: 'messages',
    errors: [['get_messages', "Your computer had trouble reading this backup from its drive (an input/output error). This can happen when an external drive is unplugged for a moment or goes to sleep. Check the drive is plugged straight into the computer (not a hub), keep the computer awake, and try again. If it keeps happening, or the backup is on the computer's own drive, restart the computer."]],
  },
  {
    fix: 'files-missing-from-backup-folder',
    os: WINDOWS,
    area: 'photos',
    version: '0.17.0',
    details: 'could not find the files',
    errors: [['get_photo_thumbnail', 'Photo not found'], ['get_photo_path', 'File not found'], ['get_photo', 'Photo not found']],
  },
  {
    fix: 'files-missing-from-backup-folder',
    os: WINDOWS,
    area: 'photos',
    details: "It says 1,234 of this backup's files are missing from its folder",
  },
  // Questions about WhatsApp, in people's own words: its chats in an encrypted backup (WhatsApp's
  // end-to-end encrypted chat backup leaves them out), and deleted WhatsApp messages.
  {
    fix: 'whatsapp-chats-not-in-backup',
    os: WINDOWS,
    area: 'whatsapp',
    details: 'How can I open my encrypted WhatsApp messages?',
  },
  {
    fix: 'whatsapp-files-not-in-backup',
    os: WINDOWS,
    area: 'whatsapp',
    details: 'Most pictures in our WhatsApp group say Photo not in this backup',
  },
  {
    fix: 'deleted-whatsapp-messages',
    os: MAC,
    area: 'record_recovery',
    details: 'Can I get back WhatsApp messages I deleted?',
  },
  // An iPhone that already has a backup password keeps Encrypt backup ticked (src/components/backup/
  // BackupFlow.tsx), and people ask why encryption became compulsory.
  {
    fix: 'iphone-already-has-backup-password',
    os: WINDOWS,
    area: 'create_backup',
    details: "Encrypt backup stays ticked and I can't untick it. Why is encryption compulsory now?",
  },
  // python/device_backup.py _DRIVE_GONE and _DRIVE_IO_ERROR, and the ENXIO that 0.24.0 showed as it was.
  {
    fix: 'backup-drive-stopped',
    area: 'create_backup',
    version: '0.24.0',
    errors: [['backup.start', '[Errno 6] Device not configured']],
  },
  {
    fix: 'backup-drive-stopped',
    area: 'create_backup',
    errors: [['backup.start', "The drive the backup was being written to stopped answering, as happens when an external drive is unplugged, loses power or goes to sleep. Plug it straight into the computer (not a hub), keep the computer awake, then try again with a new, empty folder. If the backup was going to the computer's own drive, restart the computer first."]],
  },
  {
    fix: 'backup-drive-stopped',
    area: 'create_backup',
    errors: [['backup.start', "Your computer had trouble writing the backup to its drive (an input/output error). If the backup goes to an external drive, plug it straight into the computer (not a hub) and keep the computer awake. Then try again with a new, empty folder. If it happened on the computer's own drive, restart the computer first."]],
  },
  // Things that aren't in a backup, in people's own words (made up, as every phrase here is).
  {
    fix: 'pictures-only-in-icloud',
    os: WINDOWS,
    kind: 'missing',
    area: 'photos',
    details: 'Lots of our older pictures are missing, only the recent ones are there',
  },
  {
    fix: 'pictures-only-in-icloud',
    os: WINDOWS,
    area: 'messages',
    details: 'Older photos in this thread will not open. I can only download pictures in it from the last month',
  },
  {
    fix: 'messages-start-later',
    kind: 'missing',
    area: 'messages',
    details: 'My texts with my brother only go back to last spring',
  },
  {
    fix: 'voicemails-differ-from-iphone',
    kind: 'missing',
    area: 'voicemail',
    details: 'The phone has dozens of voicemails but only 4 show up here',
  },
  {
    fix: 'voicemails-differ-from-iphone',
    kind: 'missing',
    area: 'voicemail',
    details: 'I can see around half of my voicemails, where is the rest?',
  },
  {
    fix: 'voicemails-differ-from-iphone',
    kind: 'missing',
    area: 'voicemail',
    details: 'Voicemail shows only half as many as the phone',
  },
  {
    fix: 'voicemails-differ-from-iphone',
    kind: 'missing',
    area: 'voicemail',
    details: 'the latest voicemails on my iPhone are not in here',
  },
  {
    fix: 'voicemails-differ-from-iphone',
    kind: 'missing',
    area: 'voicemail',
    details: 'Voicemails in the list are not the same ones my phone shows',
  },
  {
    fix: 'heic-photos-wont-open',
    os: 'Linux 6.8.0 (x64)',
    kind: 'missing',
    area: 'photos',
    details: 'A few saved .HEIC photos will not open in my image viewer, they look fine in the app',
  },
  {
    fix: 'heic-photos-wont-open',
    os: WINDOWS,
    kind: 'broken',
    area: 'photos',
    details: "I can't open the HEIC files it saved",
  },
  {
    fix: 'hidden-photos',
    os: WINDOWS,
    kind: 'missing',
    area: 'photos',
    details: "I can't find the pictures I hid on my phone",
  },
  {
    fix: 'hidden-photos',
    kind: 'missing',
    area: 'photos',
    details: 'My hidden fotos and videos dont show up',
  },
  {
    fix: 'other-chat-apps',
    kind: 'idea',
    area: 'messages',
    details: 'Could it also save my Telegram chats?',
  },
  {
    fix: 'put-back-on-iphone',
    kind: 'other',
    area: 'general',
    details: 'Can I copy the contacts I saved back onto my new iPhone?',
  },
  {
    fix: 'contacts-vcf-first-card-only',
    os: WINDOWS,
    kind: 'missing',
    area: 'contacts',
    details: 'Only one address was saved as a vCard',
  },
  {
    fix: 'contacts-vcf-first-card-only',
    os: WINDOWS,
    kind: 'broken',
    area: 'contacts',
    details: 'I saved my contacts but Outlook only imported the first one',
  },
  {
    fix: 'contacts-vcf-first-card-only',
    kind: 'missing',
    area: 'contacts',
    details: 'The vcf file only has 1 contact in it',
  },
  {
    fix: 'contacts-vcf-first-card-only',
    os: WINDOWS,
    kind: 'missing',
    area: 'contacts',
    details: 'Only 1 of my 500 contacts saved',
  },
  {
    fix: 'contacts-vcf-first-card-only',
    kind: 'missing',
    area: 'contacts',
    details: 'I exported my contacts and only one came through',
  },
];

test('each known fix shows for the app\'s real error, and only that fix', async () => {
  for (const [i, c] of REAL_ERRORS.entries()) {
    assert.deepEqual(await knownFixesFor(c), [c.fix], `REAL_ERRORS[${i}]`);
  }
  assert.deepEqual([...new Set(REAL_ERRORS.map(c => c.fix))].sort(), KNOWN_FIXES.map(f => f.id).sort());
});

test('reports about something else get no known fix', async () => {
  // electron/sidecar.ts call() timing out, and an engine error from python/main.py, on both systems.
  for (const os of [MAC, WINDOWS]) {
    assert.deepEqual(await knownFixesFor({
      os,
      errors: [['list_photos', 'Sidecar call timed out: list_photos'], ['list_voicemails', "'ZDATE'"]],
      log: "[RPC ERROR] list_voicemails: Traceback (most recent call last):\n  File \"voicemail.py\", line 10, in list\nKeyError: 'ZDATE'",
    }), []);
  }
  // Full Disk Access is only a macOS setting.
  assert.deepEqual(await knownFixesFor({ ...REAL_ERRORS.find(c => c.fix === 'mac-full-disk-access'), os: WINDOWS }), []);
  // From 0.13.0 a backup times out only after 2 hours with nothing from the iPhone, which "update to
  // 0.13.0" doesn't help; 0.9.x and 0.1x.x versions still get it.
  const twoHours = REAL_ERRORS.find(c => c.fix === 'backup-stopped-after-2-hours');
  for (const version of ['0.13.0', '0.13.2', '1.0.0', '0.20.1']) {
    assert.deepEqual(await knownFixesFor({ ...twoHours, version }), [], version);
  }
  for (const version of ['0.9.1', '0.10.2', '0.11.0', '0.12.0']) {
    assert.deepEqual(await knownFixesFor({ ...twoHours, version }), ['backup-stopped-after-2-hours'], version);
  }
  // A window that went with no picker open is something else, and each picker fix is for its own system.
  assert.deepEqual(await knownFixesFor({ os: WINDOWS, log: '[21:11:03] [APP ERROR] window-gone: killed (code 1)\n[EXIT] code 1\n' }), []);
  const winPicker = REAL_ERRORS.find(c => c.fix === 'windows-folder-window-stops-responding');
  const linuxPicker = REAL_ERRORS.find(c => c.fix === 'linux-file-chooser-does-not-open');
  for (const os of [MAC, LINUX]) assert.deepEqual(await knownFixesFor({ ...winPicker, os }), [], os);
  for (const os of [MAC, WINDOWS]) assert.deepEqual(await knownFixesFor({ ...linuxPicker, os }), [], os);
  assert.deepEqual(await knownFixesFor({ os: LINUX, details: 'The folder I chose does not open in my file manager' }), []);
  // Up to 0.17.0 one silent iPhone held the search for 5 minutes. Later versions stop waiting
  // sooner and say why, so the 5-minute answer doesn't fit them (OE-37).
  const search = REAL_ERRORS.find(c => c.fix === 'iphone-search-timed-out');
  for (const version of ['0.10.0', '0.12.0', '0.13.0', '0.17.0']) {
    assert.deepEqual(await knownFixesFor({ ...search, version }), ['iphone-search-timed-out'], version);
  }
  for (const version of ['0.17.1', '0.18.0', '1.0.0']) {
    assert.deepEqual(await knownFixesFor({ ...search, version }), [], version);
  }
  // 0.11.0 and later give saving far longer, so a save that times out there (OE-132) has another
  // cause, and "update" is no answer. Nor is it for a report that doesn't say its version. A PDF of
  // chats that times out there stopped at one chat, most often a photo (OE-351), which has its own.
  const saveTimedOut = { os: WINDOWS, area: 'whatsapp', errors: [['pdf:export_whatsapp_chats', 'Sidecar call timed out: export_whatsapp_chats']] };
  for (const version of ['0.9.1', '0.10.0', '0.10.2']) {
    assert.deepEqual(await knownFixesFor({ ...saveTimedOut, version }), ['saving-timed-out'], version);
  }
  for (const version of ['0.11.0', '0.17.0', '0.27.3', '1.0.0']) {
    assert.deepEqual(await knownFixesFor({ ...saveTimedOut, version }), ['pdf-save-stopped-on-one-conversation'], version);
  }
  // Not for a web page of them, nor for other saves, that time out
  const htmlTimedOut = { os: WINDOWS, area: 'messages', version: '0.27.3', errors: [['export_conversations', 'Sidecar call timed out: export_conversations']] };
  assert.deepEqual(await knownFixesFor(htmlTimedOut), []);
  assert.deepEqual(await knownFixesFor({ ...htmlTimedOut, errors: [['pdf:export_notes', 'Sidecar call timed out: export_notes']] }), []);
  assert.deepEqual(await knownFixesFor({ ...htmlTimedOut, errors: [['export_photos', 'Sidecar call timed out: export_photos']] }), []);
  const { matchKnownFixes } = require(path.join(root, 'website/static/api/_lib/feedback.js'));
  const typed = { kind: 'broken', details: 'Sidecar call timed out: export_photos', diagnostics: '' };
  assert.deepEqual(matchKnownFixes(typed).map(f => f.id), []);
  // Only 0.15.0's engine was built without pyimg4's metadata. Another version saying pymobiledevice3
  // is missing is a source checkout without it, where pip install is the right answer.
  const notInstalled = REAL_ERRORS.find(c => c.fix === 'backups-fail-in-0-15-0');
  for (const version of ['0.14.0', '0.15.1', '0.16.0']) {
    assert.deepEqual(await knownFixesFor({ ...notInstalled, version }), [], version);
  }
  // OneDrive in the app's own advice isn't the person's OneDrive folder, and OneDrive without a
  // drive that's too small is something else (OE-212's fix is about space).
  const noSpace = REAL_ERRORS.find(c => c.fix === 'backup-drive-full');
  const folderInUse = REAL_ERRORS.filter(c => c.fix === 'backup-folder-access-denied').at(-1).errors[0];
  assert.deepEqual(await knownFixesFor({ ...noSpace, errors: [...noSpace.errors, folderInUse] }),
    ['backup-drive-full', 'backup-folder-access-denied']);
  assert.deepEqual(await knownFixesFor({ ...noSpace, details: 'Some of that backup is only online, for example in OneDrive or iCloud Drive' }),
    ['backup-drive-full']);
  assert.deepEqual(await knownFixesFor({ area: 'create_backup', details: 'Can I back up straight to my OneDrive?' }), []);
  // Only one card in the address book itself, or one photo saved, isn't a multi-card file opened
  // in a program that adds only the first card.
  assert.deepEqual(await knownFixesFor({ area: 'contacts', details: 'Only one contact shows in the Address book' }), []);
  assert.deepEqual(await knownFixesFor({ area: 'photos', details: 'Only one photo was saved' }), []);
  // A Messages save of one person's chat, or "only one" counting something that isn't a card, isn't
  // a contacts file either, even with a contact or save word on the line.
  for (const details of [
    'Saved messages only from one contact',
    'I only have one iPhone and want to save contacts',
    'The address book only shows one contact after saving messages',
    'I saved messages for only one contact',
  ]) assert.deepEqual(await knownFixesFor({ area: 'contacts', details }), [], details);
  // People who count their iCloud storage get it too.
  assert.deepEqual(await knownFixesFor({ ...noSpace, details: 'I pay for 2 TB of iCloud storage, why is there not enough space?' }),
    ['backup-folder-in-cloud-storage']);
  // A Mac without usbmuxd needs a restart, not Apple Devices.
  assert.deepEqual(await knownFixesFor({
    errors: [['backup.list_devices', "DEVICE_SERVICE_REQUIRED: OpenExtract can't reach the part of macOS that talks to iPhones (usbmuxd). Restart your Mac, then search again."]],
  }), []);
});

test('WhatsApp questions get the WhatsApp fixes, and WhatsApp in the diagnostics alone gets none', () => {
  const { matchKnownFixes } = require(path.join(root, 'website/static/api/_lib/feedback.js'));
  // What a report from an encrypted backup that read WhatsApp looks like (src/lib/feedback.ts).
  const diagnostics = [
    'App: OpenExtract 0.17.0 on Windows 10.0.26200 (x64)',
    'Backup: iPhone12,1 · iOS 27.0.1 · encrypted',
    'Loaded OK: get_backup_stats, get_whatsapp_messages, list_whatsapp_chats, recover_messages',
    'Failed: export_whatsapp_chat',
    '',
    'Recent errors:',
    '12:00:00 list_whatsapp_chats: WhatsApp is in this backup but could not be read. The backup may be incomplete or damaged.',
  ].join('\n');
  const fixes = details => matchKnownFixes({ kind: 'broken', details, diagnostics }).map(f => f.id);
  assert.deepEqual(fixes('The photos are blurry'), []);
  // Voicemail gets its own fix, not WhatsApp's.
  assert.deepEqual(fixes('Voicemail is missing'), ['voicemails-differ-from-iphone']);
  for (const details of [
    'How to see encrypted whatsapp chats',
    "WhatsApp's end-to-end backup is on, can I still read it?",
    'WhatsApp is not showing',
    "Whatsapp doesn't appear for my backup",
    'There is no WhatsApp in the list',
    'WhatsApp chats are missing from my backup',
    'My WhatsApp backup is encrypted end to end',
    'whatsapp encrypted backup is turned on',
    'Is there a way to read an encrypted WhatsApp backup?',
    "WhatsApp's chats aren't in this backup",
    "WhatsApp chats aren't showing, even though I gave the backup's password",
  ]) {
    assert.deepEqual(fixes(details), ['whatsapp-chats-not-in-backup'], details);
  }
  // An encrypted iPhone backup mentioned beside WhatsApp is the backup's own password, and WhatsApp's
  // photos, videos or documents that aren't in the backup are another problem than its chats left out.
  for (const details of [
    'I opened an encrypted iPhone backup and the WhatsApp chats have odd names',
    'My iPhone backup is encrypted\nWhatsApp chats have odd names',
  ]) {
    assert.deepEqual(fixes(details), [], details);
  }
  for (const details of [
    'Every picture in the book club WhatsApp group says it isn\'t in the backup, and the iPhone backup is encrypted.',
    'WhatsApp photos and videos are missing from my encrypted backup',
    "Voice notes and PDFs from WhatsApp don't appear anywhere; the backup is encrypted.",
    'WhatsApp documents are marked missing',
    'videos in WhatsApp are missing',
    'The backup is encrypted with a password.\nWhatsApp photos are not showing',
    'Every picture in the WhatsApp group is missing',
    'Dozens of voice notes from the WhatsApp choir group and none of these is in the backup',
    "I can't find the old spreadsheets and PDF files from our WhatsApp chat",
    'Photo not in this backup, on every picture in WhatsApp',
    'The documents are missing in WhatsApp',
  ]) {
    assert.deepEqual(fixes(details), ['whatsapp-files-not-in-backup'], details);
  }
  for (const details of ['recover deleted whatsapp messages', 'WhatsApp chat I deleted last week']) {
    assert.deepEqual(fixes(details), ['deleted-whatsapp-messages'], details);
  }
  assert.deepEqual(fixes('deleted WhatsApp messages are missing'), ['whatsapp-chats-not-in-backup', 'deleted-whatsapp-messages']);
  assert.deepEqual(matchKnownFixes({ kind: 'thanks', details: 'encrypted WhatsApp worked!', diagnostics: '' }), []);
});

test('fixes for what isn\'t in a backup show only for that, and stand aside for a known cause', async () => {
  // Things that sound alike but have other causes: a viewer that won't show, part of one day missing
  // (not a cut-off date), voice memos, a choice of dates to save, a weak signal, an
  // encrypted backup that opened fine, and getting things back from a backup (not onto the iPhone).
  for (const details of [
    'I am unable to view the photos',
    'A few texts from last Tuesday are missing in one chat',
    'Voice memos are missing',
    'I want to save the conversation only from last week',
    'The USB signal keeps dropping',
    'The backup is encrypted with a password and opened fine',
    'How do I get back my photos from the backup?',
    'Encrypt backup worked, thank you',
  ]) {
    assert.deepEqual(await knownFixesFor({ kind: 'missing', area: 'general', details }), [], details);
  }
  // Photo files gone from the backup's folder are the reason, so iCloud isn't offered as well.
  const missingFiles = REAL_ERRORS.find(c => c.fix === 'files-missing-from-backup-folder');
  assert.deepEqual(await knownFixesFor({ ...missingFiles, details: 'Some photos are missing' }), ['files-missing-from-backup-folder']);
  assert.deepEqual(await knownFixesFor({ area: 'photos', details: 'Some photos are missing' }), ['pictures-only-in-icloud']);
  // Python's own I/O error while saving has other causes than a backup's drive.
  assert.deepEqual(await knownFixesFor({ area: 'photos', version: '0.24.0', errors: [['export_photos', '[Errno 5] Input/output error']] }), []);
  // SQLite's "disk I/O error" while a backup is being made isn't an open backup's drive dropping out.
  assert.deepEqual(await knownFixesFor({ area: 'create_backup', errors: [['backup.start', 'disk I/O error']] }), []);
  assert.deepEqual(await knownFixesFor({ area: 'create_backup', errors: [['backup.start', 'disk I/O error'], ['backup.start', 'disk I/O error']] }), []);
});

test('a report\'s status comes from its labels, then open or closed', () => {
  assert.deepEqual(site.reportStatus({ state: 'open', labels: [] }), { status: 'open' });
  assert.deepEqual(site.reportStatus({ state: 'closed', labels: [{ name: 'duplicate' }] }), { status: 'closed' });
  assert.deepEqual(site.reportStatus({ state: 'closed', labels: [{ name: 'bug' }, { name: 'fixed-in:0.9.2' }] }), { status: 'fixed', fixedIn: '0.9.2' });
  assert.deepEqual(site.reportStatus({ state: 'open', labels: ['Fixed in v1.0.0'] }), { status: 'fixed', fixedIn: '1.0.0' });
});

test('POST /api/feedback files a private issue and answers with a reference', async () => {
  const gh = fakeGitHub();
  assert.equal((await site.receiveReport({ method: 'GET', headers: {} }, env, gh.fetch)).status, 405);
  assert.equal((await site.receiveReport({ method: 'POST', headers: { 'content-type': 'text/plain' }, body: '' }, env, gh.fetch)).status, 415);
  assert.equal((await site.receiveReport(jsonReq(goodReport()), {}, gh.fetch)).status, 503);
  assert.equal((await site.receiveReport(jsonReq(goodReport({ area: 'x' })), env, gh.fetch)).status, 400);
  assert.equal(gh.calls.length, 0);

  const report = goodReport({ token: 'c'.repeat(48) });
  const out = await site.receiveReport(jsonReq(report), env, gh.fetch);
  assert.equal(out.status, 200);
  assert.equal(out.body.reference, 'OE-1');
  assert.deepEqual(out.body.knownFixes.map(f => f.id), ['engine-did-not-start']);
  const call = gh.calls[0];
  assert.equal(call.url, 'https://api.github.com/repos/charleswest775/openextract-feedback/issues');
  assert.equal(call.init.headers.Authorization, 'Bearer ghp_test');
  assert.ok(JSON.parse(call.init.body).labels.includes('feedback'));

  // Pressing Send again on the same form gets the same answer, not a second issue.
  const again = await site.receiveReport(jsonReq(report), env, gh.fetch);
  assert.deepEqual(again.body, out.body);
  assert.equal(gh.issues.size, 1);
});

test('POST /api/feedback keeps the report when labels fail, and says so when GitHub fails', async () => {
  const calls = [];
  const labelsRejected = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return calls.length === 1 ? reply(422, {}) : reply(201, { number: 9 });
  };
  const out = await site.receiveReport(jsonReq(goodReport({ token: 'd'.repeat(48) })), env, labelsRejected);
  assert.equal(out.body.reference, 'OE-9');
  assert.equal(calls[1].labels, undefined);

  const down = await site.receiveReport(jsonReq(goodReport({ token: 'e'.repeat(48) })), env, async () => reply(500, {}));
  assert.equal(down.status, 502);
});

test('POST /api/feedback limits how often one network can send', async () => {
  const gh = fakeGitHub();
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const out = await site.receiveReport(jsonReq(goodReport({ token: String(i).repeat(48) }), '203.0.113.50'), env, gh.fetch);
    statuses.push(out.status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  const other = await site.receiveReport(jsonReq(goodReport({ token: 'f'.repeat(48) }), '203.0.113.51'), env, gh.fetch);
  assert.equal(other.status, 200);
});

test('POST /api/feedback-status answers only to the code the report was sent with', async () => {
  const gh = fakeGitHub();
  const sent = await site.receiveReport(jsonReq(goodReport({ token: '1a'.repeat(24) })), env, gh.fetch);
  const ask = (token, number = sent.body.number) => site.lookUpReport(jsonReq({ number, token }), env, gh.fetch);
  assert.deepEqual((await ask('1a'.repeat(24))).body, { status: 'open' });
  assert.equal((await ask('2b'.repeat(24))).status, 404);
  assert.equal((await ask('1a'.repeat(24), 999)).status, 404);
  assert.equal((await ask('not-hex')).status, 404);

  const issue = gh.issues.get(sent.body.number);
  issue.state = 'closed';
  issue.labels.push({ name: 'fixed-in:0.9.2' });
  assert.deepEqual((await ask('1a'.repeat(24))).body, { status: 'fixed', fixedIn: '0.9.2' });
});

test('compareVersions orders dotted versions numerically', () => {
  assert.equal(reports.compareVersions('0.9.10', '0.9.2'), 1);
  assert.equal(reports.compareVersions('0.9.1', '0.9.1'), 0);
  assert.equal(reports.compareVersions('0.9', '0.9.1'), -1);
});

test("the Ask edition's version (0.28.0-ask.1) comes after 0.27.x and before 0.28.0", async () => {
  assert.equal(reports.compareVersions('0.28.0-ask.1', '0.27.4'), 1);
  assert.equal(reports.compareVersions('0.28.0-ask.1', '0.28.0'), -1);
  assert.equal(reports.compareVersions('0.28.0', '0.28.0-ask.1'), 1);
  assert.equal(reports.compareVersions('0.28.0-ask.1', '0.28.1'), -1);

  // The app: a report fixed in 0.28.0 isn't fixed in it, one fixed in 0.27.4 is.
  for (const [fixedIn, inThisVersion] of [['0.28.0', false], ['0.27.4', true]]) {
    const store = memoryStore();
    store.set('feedbackReports', [{ number: 1, reference: 'OE-1', token: 'a', summary: 's', sentAt: 't', status: 'fixed', fixedIn }]);
    const app = new reports.FeedbackReports(store, async () => { throw new Error('not asked'); }, '0.28.0-ask.1');
    assert.equal(app.fixedToAnnounce()[0].inThisVersion, inThisVersion, `fixed in ${fixedIn}`);
  }

  // The site: the same for the known fixes it answers with.
  const report = { kind: 'broken', details: 'it broke', diagnostics: 'App: OpenExtract 0.28.0-ask.1 on macOS 15.1 (arm64)\nPython sidecar is not running' };
  const fix = (id, fixedIn) => ({ id, title: id, text: id, match: /sidecar/, fixedIn });
  assert.deepEqual(site.matchKnownFixes(report, [fix('has-it', '0.27.4'), fix('not-yet', '0.28.0')]).map(f => f.id), ['not-yet']);
});

test("the Ask edition says a fix is in it only up to the regular release it was made from", () => {
  const { fixesUpTo } = reports;
  assert.equal(fixesUpTo('0.27.4', { version: '0.27.4' }), '0.27.4');
  assert.equal(fixesUpTo('0.27.4', null), '0.27.4');
  assert.equal(fixesUpTo('0.28.0-ask.1', { openextractFixesUpTo: 'soon' }), '0.28.0-ask.1');
  const made = fixesUpTo('0.28.0-ask.1', { openextractFixesUpTo: '0.27.4' });
  for (const [fixedIn, inThisVersion] of [['0.27.4', true], ['0.27.5', false], ['0.28.0', false]]) {
    const store = memoryStore();
    store.set('feedbackReports', [{ number: 1, reference: 'OE-1', token: 'a', summary: 's', sentAt: 't', status: 'fixed', fixedIn }]);
    const app = new reports.FeedbackReports(store, async () => { throw new Error('not asked'); }, made);
    assert.equal(app.fixedToAnnounce()[0].inThisVersion, inThisVersion, `fixed in ${fixedIn}`);
  }
});

test('the app turns failures into plain messages and keeps nothing', async () => {
  const offline = new reports.FeedbackReports(memoryStore(), async () => { throw new Error('ENOTFOUND'); }, '0.9.1');
  assert.match((await offline.send(goodReport())).error, /internet connection/);

  const busy = new reports.FeedbackReports(memoryStore(), async () => reply(429, { error: 'Too many reports were sent.' }), '0.9.1');
  assert.equal((await busy.send(goodReport())).error, 'Too many reports were sent.');

  const store = memoryStore();
  const down = new reports.FeedbackReports(store, async () => reply(503, { error: 'internal detail' }), '0.9.1');
  const res = await down.send(goodReport());
  assert.match(res.error, /couldn't be sent right now/);
  assert.equal(store.data.feedbackReports, undefined);
});

test('the app keeps the reference, and drops links in known fixes that point elsewhere', async () => {
  const store = memoryStore();
  const app = new reports.FeedbackReports(store, async () => reply(200, {
    number: 12,
    reference: 'OE-12',
    knownFixes: [
      { id: 'a', title: 'A', text: 'Do this', url: 'https://evil.example/x' },
      { id: 'b', title: 'B', text: 'Do that', url: 'https://www.openextract.app/help' },
    ],
  }), '0.9.1');
  const res = await app.send(goodReport({ email: ' pat@example.com ' }));
  assert.equal(res.reference, 'OE-12');
  assert.equal(res.knownFixes[0].url, undefined);
  assert.equal(res.knownFixes[1].url, 'https://www.openextract.app/help');
  assert.equal(store.data.feedbackEmail, 'pat@example.com');
  assert.equal(store.data.feedbackReports.length, 1);
  assert.equal(store.data.feedbackReports[0].token, TOKEN);
  assert.equal(store.data.feedbackReports[0].summary, 'It says the engine is not running');
});

test('the app sends a thank-you without diagnostics, keeps nothing to check on, and stops asking', async () => {
  const gh = fakeGitHub();
  const store = memoryStore();
  const app = new reports.FeedbackReports(store, siteFetch(gh, '192.0.2.77'), '0.10.3');
  const sent = await app.send(goodReport({ kind: 'thanks', area: 'export', details: 'Thank you!', quote: true, token: '4d'.repeat(24) }));
  assert.ok(sent.ok, sent.error);
  assert.deepEqual(sent.knownFixes, []);
  const [issue] = [...gh.issues.values()];
  assert.equal(issue.title, '[Thanks] Exporting: Thank you!');
  assert.ok(!issue.body.includes('sidecar'), 'no diagnostics');
  assert.deepEqual(issue.labels.map(l => l.name).sort(), ['feedback', 'ok-to-quote', 'thanks']);
  assert.equal(store.data.thanksSent, true);
  assert.equal(store.data.feedbackReports, undefined);
  assert.equal(store.data.feedbackLastCheck, undefined);

  const calls = gh.calls.length;
  assert.equal(await app.checkIfDue(Date.now() + 30 * 24 * 60 * 60 * 1000), false);
  assert.equal(gh.calls.length, calls, 'a thank-you is never looked up');

  // Failures don't point at Copy or GitHub, which the thank-you form doesn't have.
  const offline = new reports.FeedbackReports(memoryStore(), async () => { throw new Error('ENOTFOUND'); }, '0.10.3');
  const off = await offline.send(goodReport({ kind: 'thanks' }));
  assert.match(off.error, /internet connection/);
  assert.doesNotMatch(off.error, /copy|GitHub/i);
  const downStore = memoryStore();
  const down = new reports.FeedbackReports(downStore, async () => reply(503, {}), '0.10.3');
  assert.match((await down.send(goodReport({ kind: 'thanks' }))).error, /thanks couldn't be sent/);
  assert.equal(downStore.data.thanksSent, undefined);
});

test('send, fix, and the app finds out: the whole loop', async () => {
  const gh = fakeGitHub();
  const store = memoryStore();
  const app = new reports.FeedbackReports(store, siteFetch(gh), '0.9.1');

  const sent = await app.send(goodReport({ token: '3c'.repeat(24) }));
  assert.ok(sent.ok, sent.error);
  const day = 24 * 60 * 60 * 1000;

  // Nothing is asked for a few days after sending.
  const before = gh.calls.length;
  assert.equal(await app.checkIfDue(Date.now() + day), false);
  assert.equal(gh.calls.length, before);

  // Still open: asked once, nothing to tell.
  assert.equal(await app.checkIfDue(Date.now() + 4 * day), false);
  assert.equal(gh.calls.length, before + 1);
  assert.deepEqual(app.fixedToAnnounce(), []);

  // The maintainer ships the fix and labels the report.
  const issue = [...gh.issues.values()][0];
  issue.state = 'closed';
  issue.labels.push({ name: 'fixed-in:0.9.2' });

  assert.equal(await app.checkIfDue(Date.now() + 8 * day), true);
  const [fixed] = app.fixedToAnnounce();
  assert.equal(fixed.reference, sent.reference);
  assert.equal(fixed.fixedIn, '0.9.2');
  assert.equal(fixed.inThisVersion, false);

  // On 0.9.2 the same report reads as fixed in this version; once shown, it isn't shown again.
  assert.equal(new reports.FeedbackReports(store, siteFetch(gh), '0.9.2').fixedToAnnounce()[0].inThisVersion, true);
  app.markAnnounced(sent.reference);
  assert.deepEqual(app.fixedToAnnounce(), []);

  // A fixed report isn't asked about again.
  const calls = gh.calls.length;
  await app.checkIfDue(Date.now() + 20 * day);
  assert.equal(gh.calls.length, calls);
});

// ── Errors in the app itself, crashes, slowness, the computer (phase 1) ────

test('errors in the app itself go in the log excerpt, one line each', () => {
  const line = main.appErrorLine('window', 'TypeError: x is undefined\n    at Photos (index.js:1:2)');
  assert.equal(line, '[APP ERROR] window: TypeError: x is undefined at Photos (index.js:1:2)');
  const excerpt = main.extractLogExcerpt([
    '[START] OpenExtract 0.23.0 at 2026-11-29T10:00:00Z',
    '[10:00:01] [Electron] open_backup → status=ok',
    line,
    '[APP ERROR] window-gone: crashed (code 5)',
  ].join('\n'));
  assert.match(excerpt, /\[APP ERROR\] window: TypeError/);
  assert.match(excerpt, /\[APP ERROR\] window-gone: crashed/);
  assert.doesNotMatch(excerpt, /open_backup/);
});

test('crashIn tells a crash from a normal quit', () => {
  assert.equal(main.crashIn('[START] x\n[EXIT] code null\n'), null);
  assert.equal(main.crashIn('[EXIT] code 0\n[EXIT] stopped\n'), null);
  assert.equal(main.crashIn('[APP ERROR] window: TypeError\n[APP ERROR] promise: x\n[APP ERROR] not-responding: y'), null,
    'an error the app went on from is for a report, not a "closed unexpectedly"');
  assert.equal(main.crashIn('[EXIT] code 3221225477\n'), 'engine');
  assert.equal(main.crashIn('[EXIT] code 1\n[APP ERROR] window-gone: crashed (code 5)\n'), 'window');
  assert.equal(main.crashIn('[APP ERROR] window-gone: oom\n[APP ERROR] main: Error: boom\n'), 'app');
});

test('app errors as the main process writes them, with the time in front, reach the report (OE-287)', () => {
  // main.ts appendLog writes "[HH:MM:SS] " before every line. Matching only the bare line left
  // OE-287's window crash out of its report, and the next start blamed the engine instead.
  const main_ts = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf-8');
  assert.match(main_ts, /appendFileSync\(logPath, `\[\$\{new Date\(\)\.toTimeString\(\)\.slice\(0, 8\)\}\] \$\{line\}\\n`\)/,
    'the main process still writes the time in front; if that changes, change LOG_TIME in feedback.ts');
  const log = [
    '[START] OpenExtract 0.24.0 at 2026-12-09T05:07:00Z',
    '[RPC ERROR] backup.list_devices: Traceback (most recent call last):',
    'RuntimeError: DEVICE_SERVICE_REQUIRED: To find your iPhone, OpenExtract needs Apple Devices',
    '[21:10:40] [APP ERROR] not-responding: The window stopped responding.',
    '[21:11:03] [APP ERROR] window-gone: killed (code 1), while a file picker was open',
    '[EXIT] code 1',
  ].join('\n');
  const excerpt = main.extractLogExcerpt(log);
  assert.match(excerpt, /\[21:11:03\] \[APP ERROR\] window-gone: killed \(code 1\), while a file picker was open/);
  assert.match(excerpt, /\[APP ERROR\] not-responding/);
  assert.match(excerpt, /DEVICE_SERVICE_REQUIRED/);
  assert.equal(main.crashIn(log), 'window', 'the window went; the engine stopping after it is not the cause');
  assert.equal(main.crashIn('[09:00:00] [APP ERROR] main: Error: boom\n[EXIT] code 1\n'), 'app');
  assert.equal(main.crashIn('[09:00:00] [APP ERROR] not-responding: y\n'), null, 'a hang the window came back from is no crash');
});

test('an engine the app stopped (code 1 on Windows) is not a crash, in the log or a report', () => {
  const sidecar = fs.readFileSync(path.join(root, 'electron/sidecar.ts'), 'utf-8');
  assert.match(sidecar, /'\[EXIT\] stopped\\n'/);
  assert.equal(main.extractLogExcerpt('[START] OpenExtract 0.23.0 at 2026-11-29T10:00:00Z\n[EXIT] stopped\n'), '');
});

test('the crash notice is asked once, about the time before, and only for this version', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'crash-'));
  const logPath = path.join(dir, 'python_log.txt');
  const run = (version, lines) => {
    const rec = new main.FeedbackRecorder(logPath, version);
    rec.beginSession(new Date('2026-11-29T10:00:00Z'));
    for (const l of lines) fs.appendFileSync(logPath, `${l}\n`);
    return rec;
  };
  run('0.23.0', ['[EXIT] code 3221225477']);
  assert.equal(run('0.23.0', []).lastTimeCrashed(), 'engine');
  assert.equal(run('0.23.0', []).lastTimeCrashed(), null, 'the run after that was fine');
  run('0.22.0', ['[APP ERROR] main: Error: boom']);
  assert.equal(run('0.23.0', []).lastTimeCrashed(), null, 'an older version crashed: an update may have fixed it');
});

test('a report lists slow calls, slowest first, with how many times', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'slow-log.txt'), '0.23.0');
  rec.recordCall('list_calls', {}, { ok: true, result: [] }, 200);
  rec.recordCall('list_photos', {}, { ok: true, result: [] }, 12_400);
  rec.recordCall('get_backup_stats', {}, { ok: true, result: {} }, 5_100);
  rec.recordCall('get_backup_stats', {}, { ok: true, result: {} }, 3_200);
  const d = rec.diagnostics();
  assert.deepEqual(d.slowCalls, [
    { method: 'list_photos', ms: 12_400, count: 1, area: 'Photos' },
    { method: 'get_backup_stats', ms: 5_100, count: 2, area: 'Backup details' },
  ]);
  assert.match(lib.formatDiagnostics(d), /^Slow: list_photos 12\.4 s, get_backup_stats 5\.1 s \(×2\)$/m);
});

test('app errors show in the report\'s recent errors, scrubbed', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'apperr-log.txt'), '0.23.0');
  rec.recordAppError('window', `TypeError at ${os.homedir()}/app.asar/index.js`);
  const [err] = rec.diagnostics().recentErrors;
  assert.equal(err.method, 'app:window');
  assert.ok(!err.message.includes(os.homedir()));
});

test('where a backup is, said without its name', () => {
  assert.equal(main.backupLocation('/Users/jane/Library/Application Support/MobileSync/Backup/x', 'darwin'), "this computer's drive");
  assert.equal(main.backupLocation('/Volumes/Passport/Backups/x', 'darwin'), 'another drive');
  assert.equal(main.backupLocation('C:\\Users\\jane\\Apple\\MobileSync\\Backup\\x', 'win32', 'C:'), "this computer's drive");
  assert.equal(main.backupLocation('E:\\Backups\\x', 'win32', 'C:'), 'another drive');
  assert.equal(main.backupLocation('\\\\nas\\share\\x', 'win32', 'C:'), 'a network folder');
  assert.equal(main.backupLocation('/media/jane/disk/x', 'linux'), 'another drive');
  assert.equal(main.backupLocation('/home/jane/x', 'linux'), "this computer's drive");
});

test('a report says how much memory and space there is, and where the backup is', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'env-log.txt'), '0.23.0');
  rec.recordCall('open_backup', { udid: 'abcd1234efgh', backup_dir: tmp }, {
    ok: true, result: { status: 'ok', info: { product_type: 'iPhone14,2', product_version: '18.1', backup_dir: tmp } },
  });
  const env = rec.environment(tmp, () => 'OneDrive');
  assert.equal(typeof env.memoryGB, 'number');
  assert.equal(typeof env.freeGBBackupDrive, 'number');
  assert.equal(typeof env.freeGBAppDrive, 'number');
  assert.equal(env.backupLocation, 'OneDrive');
  const text = lib.formatDiagnostics(rec.diagnostics(undefined, env));
  assert.match(text, /^Computer: \d+ GB memory · [\d.]+ GB free for OpenExtract's copies$/m);
  assert.match(text, /^Backup folder: on OneDrive · [\d.]+ GB free there$/m);
  assert.ok(!text.includes(tmp));
  assert.equal(rec.environment(tmp, () => null).backupLocation, "this computer's drive");
});

// ── The activity log in reports and thank-yous (phase 2) ──────────────────

const STEPS = '- 10:02 Opened a backup (iPhone14,2, iOS 18, encrypted, 64 GB)\n- 10:04 Saved conversations as PDF: 3 chosen, 0 saved';

test('a report carries the activity section under its own heading, after the diagnostics', () => {
  const d = lib.formatDiagnostics(diag);
  assert.equal(lib.diagnosticsWithActivity(d, null), d);
  assert.equal(lib.diagnosticsWithActivity(d, '  '), d);
  const both = lib.diagnosticsWithActivity(d, STEPS);
  assert.ok(both.startsWith(d.trim()));
  assert.ok(both.includes(`${lib.ACTIVITY_HEADING}\n\`\`\`\n${STEPS}\n\`\`\``));
  assert.equal((both.match(/```/g) || []).length % 2, 0);
});

test('activity lines bring up no known fix by themselves', () => {
  const lines = [
    STEPS,
    '- 10:05 Something failed (list_photos)', '- 10:06 Something failed (backup.start)', '- 10:07 Something failed (list_whatsapp_chats)',
    '- 10:08 OpenExtract hit an error (window-gone)', '- 10:09 Looked for iPhones to back up: 0 iPhones found (40.1 s)',
    '- 10:10 Entered a backup password that was wrong',
    '- 10:12 Tried to save WhatsApp chats as PDF, and it failed', '- 10:13 Saved photos: 0 saved, 1,200 not in the backup',
    '- 10:14 Saved voicemails: 3 saved, 2 were missing from the backup',
  ].join('\n');
  const report = site.validateReport(goodReport({
    details: 'It went wrong',
    diagnostics: lib.diagnosticsWithActivity('App: OpenExtract 0.23.0 on macOS 15.1 (arm64)\nBackup: none open', lines),
  })).report;
  assert.deepEqual(site.matchKnownFixes(report).map(f => f.id), []);
  // Files missing from the backup folder do bring up their fix, as the diagnostics' own line does.
  const missing = site.validateReport(goodReport({
    details: 'It went wrong',
    diagnostics: lib.diagnosticsWithActivity('App: OpenExtract 0.23.0 on macOS 15.1 (arm64)', "- 10:11 Checked the backup's files: 3,200 files missing from its folder"),
  })).report;
  assert.deepEqual(site.matchKnownFixes(missing).map(f => f.id), ['files-missing-from-backup-folder']);
});

test('a thank-you carries what it was used for only when sent, under its own heading after "OK to quote"', () => {
  const used = 'Over 2 days:\n- Opened a backup (iOS 18)\n- Saved conversations as PDF ×2';
  const plain = site.validateReport(goodReport({ kind: 'thanks', details: 'Thank you!' })).report;
  assert.equal(plain.activity, '');
  assert.ok(!site.issueBody(plain).includes('What they used'));

  const withUse = site.validateReport(goodReport({ kind: 'thanks', details: 'Thank you!\n### not a heading', quote: true, activity: `  ${used}  ` })).report;
  const body = site.issueBody(withUse);
  const quoteAt = body.indexOf('### OK to quote on openextract.app');
  const usedAt = body.indexOf('### What they used OpenExtract for');
  assert.ok(quoteAt > 0 && usedAt > quoteAt && usedAt < body.indexOf('### Diagnostics'));
  assert.ok(body.includes(`\`\`\`\n${used}\n\`\`\``));
  // The quote on the site is still only what they wrote.
  const thanksApi = require(path.join(root, 'website/static/api/_lib/thanks.js'));
  assert.equal(thanksApi.thanksMessage({ body }), 'Thank you!\n### not a heading');

  // A report never has one: it carries the steps in its diagnostics.
  assert.equal(site.validateReport(goodReport({ activity: used })).report.activity, '');
  assert.match(site.validateReport(goodReport({ kind: 'thanks', activity: 'x'.repeat(6001) })).error, /too long/);
});

test('the app sends the thank-you\'s activity only as the form left it', async () => {
  const sentBodies = [];
  const app = new reports.FeedbackReports(memoryStore(), async (_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    return reply(200, { number: 3, reference: 'OE-3', knownFixes: [] });
  }, '0.23.0');
  await app.send(goodReport({ kind: 'thanks', details: 'x', activity: ' Over 1 day:\n- Searched ' }));
  await app.send(goodReport({ kind: 'thanks', details: 'x', activity: '   ' }));
  await app.send(goodReport({ activity: 'Over 1 day' }));
  assert.equal(sentBodies[0].activity, 'Over 1 day:\n- Searched');
  assert.equal('activity' in sentBodies[1], false);
  assert.equal('activity' in sentBodies[2], false);
});

// ── The same details in everyday words, and leaving parts out ─────────────

test('the computer and the backup, in a sentence', () => {
  assert.equal(lib.systemWords('macOS 26.7.3 (arm64)'), 'a Mac with macOS 26.7.3 and an Apple chip');
  assert.equal(lib.systemWords('macOS 15.1 (x64)'), 'a Mac with macOS 15.1 and an Intel chip');
  assert.equal(lib.systemWords('Windows 10.0.26300 (x64)'), 'a Windows 11 PC');
  assert.equal(lib.systemWords('Windows 10.0.19045 (x64)'), 'a Windows 10 PC');
  assert.equal(lib.systemWords('Linux 6.8.0 (x64)'), 'a computer with Linux 6.8.0');
  const d = {
    ...diag, os: 'macOS 26.7.3 (arm64)',
    environment: { memoryGB: 16, freeGBAppDrive: 21.2, backupLocation: 'OneDrive', freeGBBackupDrive: 3.5 },
    backup: { model: 'iPhone17,1', iosVersion: '26.5', encrypted: false, sizeGB: 12.5, missingFiles: 3200 },
  };
  assert.equal(lib.computerWords(d), 'A Mac with macOS 26.7.3 and an Apple chip, 16 GB of memory and 21.2 GB of free space');
  assert.equal(lib.backupWords(d),
    "An iPhone (iPhone17,1), on iOS 26.5, not encrypted, 12.5 GB. It's on OneDrive, with 3.5 GB free there. 3,200 of its files aren't in its folder.");
  assert.equal(lib.backupWords({ ...d, backup: null }), null);
  assert.equal(lib.howLong(12_400), 'about 12 seconds');
  assert.equal(lib.howLong(150_000), 'about 3 minutes');
});

test('a report\'s details leave out the parts the person left out, never the app line', () => {
  const d = {
    ...diag,
    environment: { memoryGB: 16, freeGBAppDrive: 21.2 },
    slowCalls: [{ method: 'list_photos', ms: 12_400, count: 1 }],
  };
  const all = lib.formatDiagnostics(d);
  for (const line of [/^App: /m, /^Computer: /m, /^Backup: /m, /^Loaded OK: /m, /^Failed: /m, /^Slow: /m, /Error shown:/, /Recent errors:/, /Engine log/]) {
    assert.match(all, line);
  }
  const none = lib.formatDiagnostics(d, new Set(['computer', 'backup', 'shown', 'trouble', 'slow', 'worked', 'log']));
  assert.equal(none, 'App: OpenExtract 0.9.0 on macOS 14.3.0 (arm64)');
  const some = lib.formatDiagnostics(d, new Set(['log', 'shown']));
  assert.doesNotMatch(some, /Engine log|Error shown/);
  assert.match(some, /Recent errors:/);
});

test('reports name the parts of the app people know', () => {
  const rec = new main.FeedbackRecorder(path.join(tmp, 'areas-log.txt'), '0.23.0');
  rec.recordCall('list_photos', {}, { ok: true, result: [] });
  rec.recordCall('get_photo_thumbnail', {}, { ok: true, result: {} });
  rec.recordCall('export_calls', {}, { ok: true, result: {} });
  rec.recordCall('list_voicemails', {}, { ok: false, error: 'boom' });
  const d = rec.diagnostics();
  assert.deepEqual(d.loadedAreas, ['Photos'], 'saving is not a part of the app that "opened fine"');
  assert.deepEqual(d.failedAreas, ['Voicemail']);
  assert.equal(d.recentErrors[0].area, 'Voicemail');
});

test('the form names Charles and never "the developer"', () => {
  for (const rel of ['src/components/shared/Feedback.tsx', 'src/components/shared/ReportPreview.tsx', 'src/components/shared/CrashNotice.tsx', 'src/components/shared/SettingsDialog.tsx']) {
    const src = fs.readFileSync(path.join(root, rel), 'utf-8');
    assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\bthe developer\b|OpenExtract's developer/i, rel);
  }
});
