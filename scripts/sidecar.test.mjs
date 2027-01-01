// Tests for electron/sidecar.ts, the JSON-RPC client the main process uses to talk
// to the engine. Most run against a fake engine (test-helpers/fake-engine.cjs, run
// with this Node), and one against the real python/main.py when a Python with the
// engine's dependencies is around.
// Run with: node --test scripts/sidecar.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, freshDir, loadElectronModule, quietConsole, waitFor, isAlive } from './test-helpers/electron-env.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE_ENGINE = path.join(here, 'test-helpers', 'fake-engine.cjs');

const { module: sidecarModule, dir: sidecarDir } = loadElectronModule('sidecar');
const { PythonSidecar } = sidecarModule;

const quiet = quietConsole(['[Python]', 'Python sidecar exited', 'Failed to parse sidecar response', 'Failed to start Python sidecar']);
// Restored at exit, not in after(): an engine's exit can be reported after the last test.
process.on('exit', () => quiet.restore());

function fakeSidecar(mode = 'normal') {
  const logPath = path.join(freshDir('sidecar-log'), 'python_log.txt');
  const sidecar = new PythonSidecar(process.execPath, [FAKE_ENGINE, mode], logPath);
  return { sidecar, logPath };
}

const readLog = logPath => (fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf-8') : '');

describe('PythonSidecar with a running engine', () => {
  let sidecar;
  let logPath;
  before(async () => {
    ({ sidecar, logPath } = fakeSidecar());
    await sidecar.start();
  });
  after(() => sidecar.stop());

  test('passes the log path and unbuffered output to the engine', async () => {
    const env = await sidecar.call('env');
    assert.equal(env.OPENEXTRACT_LOG_PATH, logPath);
    assert.equal(env.PYTHONUNBUFFERED, '1');
  });

  test('each call tells the engine its time limit, for the stack it writes when stuck (OE-354)', async () => {
    const plain = await sidecar.call('request', { udid: 'x' });
    assert.deepEqual(Object.keys(plain).sort(), ['id', 'method', 'params', 'time_limit_ms']);
    assert.equal(plain.time_limit_ms, 300_000);
    assert.equal((await sidecar.call('request', {}, 7_200_000)).time_limit_ms, 7_200_000);
  });

  test('ids are unique and unguessable, and each of many concurrent calls gets its own answer', async () => {
    const first = await Promise.all(Array.from({ length: 200 }, (_, i) => sidecar.call('echo', { i })));
    first.forEach((r, i) => assert.equal(r.params.i, i, `call ${i} got another call's answer`));
    const ids = first.map(r => r.id);
    assert.equal(new Set(ids).size, ids.length, 'an id was used twice');
    // Random, not counted: whatever can write into the pipe could otherwise answer for the engine.
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // The engine saw them in the same order they were made.
    for (let i = 1; i < first.length; i++) assert.ok(first[i].seq > first[i - 1].seq);

    const second = await Promise.all(Array.from({ length: 50 }, () => sidecar.call('echo')));
    assert.ok(second.every(r => !ids.includes(r.id)), 'ids were reused');
  });

  test('answers arriving out of order resolve the right calls', async () => {
    const order = [];
    const held = [1, 2, 3, 4, 5].map(n => sidecar.call('hold', { n }).then(r => (order.push(n), r)));
    const released = await sidecar.call('release');
    assert.deepEqual(released, { released: 5 });
    const results = await Promise.all(held);
    assert.deepEqual(results.map(r => r.n), [1, 2, 3, 4, 5]);
    assert.deepEqual(order, [5, 4, 3, 2, 1]);
  });

  test('one answer split across several stdout chunks is put back together', async t => {
    const payload = { text: 'split '.repeat(20), nested: { list: [1, 2, 3] } };
    const chunks = [];
    const onData = d => chunks.push(d.length);
    sidecar.process.stdout.on('data', onData);
    try {
      const result = await sidecar.call('split', { payload, cuts: [1, 9, 40, 80], gap: 30 });
      assert.deepEqual(result, payload);
    } finally {
      sidecar.process.stdout.off('data', onData);
    }
    // Only informational: a busy machine can merge the pieces into fewer chunks.
    if (chunks.length < 2) t.diagnostic(`the split answer arrived in ${chunks.length} chunk(s)`);
  });

  test('a large answer that the pipe delivers in many chunks parses', async () => {
    const result = await sidecar.call('big', { size: 1_500_000 });
    assert.equal(result.length, 1_500_000);
  });

  test('a multi-byte UTF-8 character split between two chunks survives', async () => {
    const payload = 'Zoë 🙂 café';
    // Cut the answer line in the middle of "ë" and in the middle of the emoji.
    const id = '0'.repeat(36); // as long as the real one, so the cuts fall in the same places
    const line = Buffer.from(JSON.stringify({ id, result: payload }) + '\n', 'utf-8');
    const cuts = [line.indexOf(Buffer.from('ë')) + 1, line.indexOf(Buffer.from('🙂')) + 2];
    assert.equal(await sidecar.call('split', { payload, cuts, gap: 40 }), payload);
  });

  test('notifications go to notificationHandler, in order, and resolve nothing', async () => {
    const seen = [];
    sidecar.notificationHandler = n => seen.push(n);
    try {
      const pendingHold = sidecar.call('hold', { n: 'still waiting' });
      const result = await sidecar.call('notify', { count: 3 });
      assert.deepEqual(result, { notified: 3 });
      assert.deepEqual(
        seen.map(n => [n.method, n.params.percent]),
        [['backup.progress', 1], ['backup.progress', 2], ['backup.progress', 3]],
      );
      // The held call wasn't resolved by any of them.
      let settled = false;
      pendingHold.then(() => (settled = true), () => (settled = true));
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(settled, false);
      await sidecar.call('release');
      assert.deepEqual(await pendingHold, { n: 'still waiting' });
    } finally {
      sidecar.notificationHandler = null;
    }
  });

  test('notifications with no handler set are dropped without breaking anything', async () => {
    assert.equal(sidecar.notificationHandler, null);
    assert.deepEqual(await sidecar.call('notify', { count: 2 }), { notified: 2 });
  });

  test('an error answer rejects with the engine\'s message, and the engine keeps working', async () => {
    await assert.rejects(sidecar.call('error', { message: 'This backup is encrypted' }), err => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, 'This backup is encrypted');
      return true;
    });
    await assert.rejects(sidecar.call('error', {}), { message: 'Unknown error' });
    await assert.rejects(sidecar.call('no_such_method'), { message: 'Unknown method: no_such_method' });
    assert.equal((await sidecar.call('echo', { ok: 1 })).params.ok, 1);
  });

  test('lines that aren\'t JSON-RPC answers are skipped, and later calls still work', async () => {
    const before = quiet.lines.length;
    assert.equal(await sidecar.call('noise'), 'after the noise');
    const logged = quiet.lines.slice(before).join('\n');
    assert.match(logged, /Failed to parse sidecar response: WARN: decrypted/);
    assert.match(logged, /\{not json at all/);
    assert.equal((await sidecar.call('echo', { after: true })).params.after, true);
    assert.equal(sidecar.pending.size, 0);
  });

  test('a call that runs past its timeout rejects, and its late answer is ignored', async () => {
    const started = Date.now();
    await assert.rejects(sidecar.call('hold', { late: true }, 400), { message: 'Sidecar call timed out: hold' });
    assert.ok(Date.now() - started >= 395, 'timed out early');
    assert.equal(sidecar.pending.size, 1, 'the engine is still on it, so it stays first in line');

    // `release` answers the timed-out call (late) and this one; only this one may resolve.
    const waiting = sidecar.call('hold', { mine: true });
    assert.deepEqual(await sidecar.call('release'), { released: 2 });
    assert.deepEqual(await waiting, { mine: true });
    assert.equal(sidecar.pending.size, 0);
  });

  test('a call waiting behind a slow one doesn\'t time out while it waits its turn', async () => {
    // Like thumbnails asked for while a long export runs.
    const slow = sidecar.call('busy', { ms: 400 });
    const queued = sidecar.call('echo', { queued: true }, 150);
    assert.deepEqual(await slow, { busy: 400 });
    assert.equal((await queued).params.queued, true);
    assert.equal(sidecar.pending.size, 0);
  });

  test('a call behind one that timed out doesn\'t time out before the engine gets to it', async () => {
    // OE-132: a screen opened after a save timed out used to time out too, one limit later.
    const save = sidecar.call('busy', { ms: 700 }, 450);
    const next = sidecar.call('echo', { next: true }, 120);
    await assert.rejects(save, { message: 'Sidecar call timed out: busy' });
    // Up at 570 ms if its clock had started when the save gave up; the engine is free at 700.
    assert.equal((await next).params.next, true);
    assert.equal(sidecar.pending.size, 0);
  });

  test('a call behind one that timed out gets its own time limit once the engine gets to it', async () => {
    const started = Date.now();
    const save = sidecar.call('busy', { ms: 600 }, 400);
    const slow = sidecar.call('busy', { ms: 300 }, 100);
    await assert.rejects(save, { message: 'Sidecar call timed out: busy' });
    await assert.rejects(slow, { message: 'Sidecar call timed out: busy' });
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 680, `timed out after ${elapsed} ms, before the engine had it for its whole limit`);
    await waitFor(() => sidecar.pending.size === 0, { what: 'the engine to finish both' });
  });

  test('behind a call the engine never lets go of, calls are told why instead of timing out', async () => {
    const { seq } = await sidecar.call('echo');
    const started = Date.now();
    const save = sidecar.call('busy', { ms: 900 }, 150);
    const next = sidecar.call('echo', { sent: true }, 5000);
    // A save of many (pdfExport.ts) tells these apart by their code
    await assert.rejects(save, { message: 'Sidecar call timed out: busy', code: sidecarModule.TIMED_OUT });
    await assert.rejects(next, err => {
      assert.equal(err.code, sidecarModule.STILL_BUSY);
      assert.match(err.message, /^OpenExtract is still busy with something that took too long/);
      assert.match(err.message, /quit and reopen OpenExtract/);
      assert.doesNotMatch(err.message, /sidecar|engine|timed out/i);
      return true;
    });
    // As long again as the call's own limit (150 ms), then no more waiting.
    const waited = Date.now() - started;
    assert.ok(waited >= 290, `told after ${waited} ms`);
    assert.ok(waited < 850, `waited for the engine (${waited} ms)`);

    // A new call is told straight away, and never sent.
    const asked = Date.now();
    await assert.rejects(sidecar.call('echo', { refused: true }), { message: /still busy/, code: sidecarModule.STILL_BUSY });
    assert.ok(Date.now() - asked < 100);

    // Once the engine is free again, calls work.
    await waitFor(() => sidecar.pending.size === 0, { what: 'the engine to be free' });
    assert.equal((await sidecar.call('echo')).seq, seq + 2, 'the refused call reached the engine');
  });

  test('progress from a call that timed out isn\'t shown and doesn\'t lengthen the wait', async () => {
    const seen = [];
    sidecar.notificationHandler = n => seen.push(n);
    try {
      // Gives up at 150 ms, stops waiting at 300; reports from 230 ms until about 730.
      const save = sidecar.call('progress', { quiet: 200, count: 18, every: 28 }, 150);
      const next = sidecar.call('hold', { next: true });
      await assert.rejects(save, { message: 'Sidecar call timed out: progress' });
      await assert.rejects(next, /still busy/);
      assert.equal(sidecar.pending.size, 2, 'the save had already finished, so it proves nothing');
      assert.deepEqual(seen, []);
      await waitFor(() => sidecar.pending.size === 1, { what: 'the save to finish' });
      assert.deepEqual(await sidecar.call('release'), { released: 1 });
      assert.equal(sidecar.pending.size, 0);
      assert.deepEqual(seen, []);
    } finally {
      sidecar.notificationHandler = null;
    }
  });

  test("a call isn't timed while the computer sleeps, and has its whole limit again once it wakes", async () => {
    const call = sidecar.call('hold', { overnight: true }, 200);
    sidecar.sleeping(true);
    await new Promise(resolve => setTimeout(resolve, 450)); // the lid closed for longer than the limit
    sidecar.sleeping(false);
    await sidecar.call('release');
    assert.deepEqual(await call, { overnight: true });
    // Awake, it's timed as before
    const late = sidecar.call('hold', {}, 150);
    sidecar.sleeping(true);
    sidecar.sleeping(false);
    await assert.rejects(late, { message: 'Sidecar call timed out: hold' });
    await sidecar.call('release');
    assert.equal(sidecar.pending.size, 0);
  });

  test('a call that keeps reporting progress runs past its time limit', async () => {
    // Like a big backup over a slow connection: longer than its limit, but never
    // a whole limit between two progress reports.
    const seen = [];
    sidecar.notificationHandler = n => seen.push(n.params.percent);
    try {
      const started = Date.now();
      assert.deepEqual(await sidecar.call('progress', { count: 8, every: 50 }, 200), { reports: 8 });
      const elapsed = Date.now() - started;
      assert.ok(elapsed > 250, `finished in ${elapsed} ms, inside the limit, so it proves nothing`);
      assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.equal(sidecar.pending.size, 0);
    } finally {
      sidecar.notificationHandler = null;
    }
  });

  test('a call that stops reporting progress times out a whole limit after its last report', async () => {
    const started = Date.now();
    await assert.rejects(
      sidecar.call('progress', { count: 3, every: 50, stall: true }, 250),
      { message: 'Sidecar call timed out: progress' },
    );
    // The last report came at about 150 ms, so the limit ran out at about 400.
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 380, `timed out after ${elapsed} ms, counting from the start instead of the last report`);
    // Answer the stalled call (late, ignored) so later tests start with nothing held.
    assert.deepEqual(await sidecar.call('release'), { released: 1 });
    assert.equal(sidecar.pending.size, 0);
  });

  test('a screen is answered in the middle of a save, on its own time limit, and neither times the other out', async t => {
    const { sidecar } = fakeSidecar();
    t.after(() => sidecar.stop());
    await sidecar.start();
    const seen = [];
    sidecar.notificationHandler = n => seen.push(n.method);
    const order = [];
    // The save's limit is shorter than the screen's answer takes, and the screen's than the save does
    const save = sidecar.call('save', { count: 12, every: 60 }, 400).then(r => (order.push('save'), r));
    const screens = [1, 2].map(n => sidecar.call('screen', { n, ms: 550 }, 700).then(r => (order.push(n), r)));
    assert.deepEqual(await Promise.all(screens), [{ screen: 1 }, { screen: 2 }]);
    assert.equal(await save, 'saved');
    assert.deepEqual(order, [1, 2, 'save']);
    assert.ok(seen.length === 12 && seen.every(m => m === 'export.progress'), `the window isn't told which call it's on: ${seen}`);
  });

  test('a screen the engine never answers in the middle of a save times out by its own limit', async t => {
    const { sidecar } = fakeSidecar();
    t.after(() => sidecar.stop());
    await sidecar.start();
    const save = sidecar.call('save', { count: 50, every: 30 }, 60_000);
    save.catch(() => {});
    const t0 = Date.now();
    await assert.rejects(sidecar.call('screen', { n: 1, stall: true }, 300), /timed out: screen/);
    assert.ok(Date.now() - t0 < 5_000, 'not by the save\'s');
    // The engine is still on it, so the save is told so as well, once it has waited as long again
    await assert.rejects(save, /still busy with something/);
  });

  test('the engine\'s stderr is appended to the log file', async () => {
    await waitFor(() => readLog(logPath).includes('[STDERR] fake engine starting'), { what: 'startup stderr in the log' });
    await sidecar.call('stderr', { text: 'Traceback (most recent call last):\nValueError: bad manifest\n' });
    // A chunk boundary may fall between the two lines, so look for each on its own.
    await waitFor(
      () => readLog(logPath).includes('[STDERR] Traceback (most recent call last):') && readLog(logPath).includes('ValueError: bad manifest'),
      { what: 'the traceback in the log' },
    );
  });
});

// Not in the concurrent group below: it relies on the engine dying within start()'s 500 ms wait.
test('an engine that dies while starting fails start(), and calls fail straight away', async () => {
  const { sidecar, logPath } = fakeSidecar('crash-on-start');
  await assert.rejects(sidecar.start(), { message: 'Python sidecar failed to start' });
  await assert.rejects(sidecar.call('echo'), { message: 'Python sidecar is not running' });
  const log = readLog(logPath);
  assert.match(log, /\[EXIT\] code 7/);
  assert.match(log, /ModuleNotFoundError/);
});

// The same wait: these engines are gone within it too.
test('a part of the engine that is missing is said, with what to do (OE-378)', async () => {
  const [missing, blocked] = [fakeSidecar('library-missing'), fakeSidecar('library-blocked')];
  await Promise.all([missing, blocked].map(({ sidecar }) => assert.rejects(sidecar.start(), { message: 'Python sidecar failed to start' })));
  await assert.rejects(missing.sidecar.call('list_backups'), { message: sidecarModule.PART_MISSING, code: sidecarModule.NOT_RUNNING });
  // Windows refused a file that is there: installing again wouldn't help, so it isn't suggested.
  await assert.rejects(blocked.sidecar.call('list_backups'), { message: 'Python sidecar is not running', code: sidecarModule.NOT_RUNNING });
  // The log still has the launcher's own words, for a report.
  assert.match(readLog(missing.logPath), /Failed to load Python DLL/);
});

test('an engine that starts after one with a missing part works, and its crash is just a crash', async () => {
  const { sidecar } = fakeSidecar('library-missing');
  await sidecar.start().catch(() => {});
  sidecar.pythonArgs = [FAKE_ENGINE, 'normal']; // installed again
  await sidecar.start();
  await assert.rejects(sidecar.call('crash', { code: 3 }), { message: 'Sidecar exited with code 3' });
  await assert.rejects(sidecar.call('echo'), { message: 'Python sidecar is not running' });
});

// Each of these starts its own engine (start() waits 500 ms), so they run side by side.
describe('PythonSidecar engine lifecycle', { concurrency: true }, () => {
  test('Windows-style \\r\\n line endings parse, for answers and notifications', async () => {
    const { sidecar } = fakeSidecar('crlf');
    await sidecar.start();
    try {
      const seen = [];
      sidecar.notificationHandler = n => seen.push(n.params.percent);
      assert.deepEqual(await sidecar.call('notify', { count: 2 }), { notified: 2 });
      assert.deepEqual(seen, [1, 2]);
      assert.equal((await sidecar.call('echo', { s: 'crlf' })).params.s, 'crlf');
      await assert.rejects(sidecar.call('error', { message: 'boom' }), { message: 'boom' });
    } finally {
      sidecar.stop();
    }
  });

  test('an engine crash rejects every pending call, and later calls fail straight away', async () => {
    const { sidecar, logPath } = fakeSidecar();
    await sidecar.start();
    const pending = [1, 2, 3].map(n => sidecar.call('hold', { n }));
    const crash = sidecar.call('crash', { code: 3 });
    const results = await Promise.allSettled([...pending, crash]);
    for (const r of results) {
      assert.equal(r.status, 'rejected');
      assert.equal(r.reason.message, 'Sidecar exited with code 3');
      assert.equal(r.reason.code, sidecarModule.NOT_RUNNING);
    }
    assert.equal(sidecar.pending.size, 0);

    const started = Date.now();
    await assert.rejects(sidecar.call('echo'), { message: 'Python sidecar is not running', code: sidecarModule.NOT_RUNNING });
    assert.ok(Date.now() - started < 1000);
    assert.match(readLog(logPath), /\[EXIT\] code 3/);
    sidecar.stop(); // no-op once it's gone
  });

  test('after a save times out, calls wait 5 minutes at most, not the save\'s whole limit again', async () => {
    const { sidecar } = fakeSidecar();
    assert.equal(sidecar.MAX_WAIT_AFTER_TIMEOUT_MS, 5 * 60 * 1000);
    sidecar.MAX_WAIT_AFTER_TIMEOUT_MS = 60;
    await sidecar.start();
    try {
      const save = sidecar.call('hold', {}, 2000);
      const next = sidecar.call('hold', {});
      await assert.rejects(save, /timed out/);
      const gaveUp = Date.now();
      await assert.rejects(next, /still busy/);
      assert.ok(Date.now() - gaveUp < 1500, 'waited the save\'s whole limit again');
    } finally {
      sidecar.stop();
    }
  });

  test('stopping and starting the engine clears a call it was stuck on', async () => {
    const { sidecar } = fakeSidecar();
    await sidecar.start();
    const oldPid = await sidecar.call('pid');
    const save = sidecar.call('hold', {}, 60);
    const next = sidecar.call('hold', {});
    await assert.rejects(save, /timed out/);
    await assert.rejects(next, /still busy/);
    sidecar.stop();
    await sidecar.start();
    try {
      assert.notEqual(await sidecar.call('pid'), oldPid);
      await waitFor(() => sidecar.pending.size === 0, { what: 'the old engine\'s calls to be forgotten' });
    } finally {
      sidecar.stop();
    }
  });

  test('an engine that can\'t be launched fails start() and is logged', async () => {
    const logPath = path.join(freshDir('sidecar-log'), 'python_log.txt');
    const missing = path.join(freshDir('missing'), process.platform === 'win32' ? 'openextract-engine.exe' : 'openextract-engine');
    const sidecar = new PythonSidecar(missing, [], logPath);
    await assert.rejects(sidecar.start(), err => /ENOENT/.test(err.code || err.message));
    assert.match(readLog(logPath), /\[ERROR STARTING\]/);
  });

  test('after a failed launch, calls fail straight away instead of waiting for their timeout', async () => {
    const logPath = path.join(freshDir('sidecar-log'), 'python_log.txt');
    const missing = path.join(freshDir('missing'), 'openextract-engine');
    const sidecar = new PythonSidecar(missing, [], logPath);
    await sidecar.start().catch(() => {});
    // The engine's program isn't there at all, which is a missing part too.
    await assert.rejects(sidecar.call('ping', {}, 600), { message: sidecarModule.PART_MISSING });
  });

  test('stop() kills the engine, rejects what was pending, and later calls fail', async () => {
    const { sidecar } = fakeSidecar();
    await sidecar.start();
    const pid = await sidecar.call('pid');
    assert.equal(pid, sidecar.process.pid);
    const pending = sidecar.call('hold', {});
    sidecar.stop();
    // The fake engine ignores the end of stdin and stays up, so only a real kill stops it.
    await assert.rejects(pending, { message: /^Sidecar exited with code/ });
    await waitFor(() => !isAlive(pid), { what: `engine pid ${pid} to exit` });
    await assert.rejects(sidecar.call('echo'), { message: 'Python sidecar is not running' });
    sidecar.stop(); // twice is fine
  });

  test('starting again straight after stop() keeps the new engine and its calls', async () => {
    const { sidecar } = fakeSidecar();
    await sidecar.start();
    const oldPid = await sidecar.call('pid');
    const oldCall = sidecar.call('hold', {});
    sidecar.stop();
    const restarted = sidecar.start();
    // Sent before the old engine's exit arrives; that exit must not reject it.
    const newCall = sidecar.call('pid');
    try {
      await assert.rejects(oldCall, { message: /^Sidecar exited with code/ });
      const newPid = await newCall;
      assert.notEqual(newPid, oldPid);
      await restarted;
      await waitFor(() => !isAlive(oldPid), { what: `old engine pid ${oldPid} to exit` });
      assert.equal(sidecar.running, true);
      assert.equal(await sidecar.call('pid'), newPid);
    } finally {
      sidecar.stop();
    }
  });

  test('writing to an engine whose stdin has closed doesn\'t crash the main process', async () => {
    // Run in a separate Node so an uncaught exception can't take the test runner down.
    const driver = path.join(freshDir('epipe'), 'driver.cjs');
    fs.writeFileSync(
      driver,
      `const { PythonSidecar } = require(${JSON.stringify(path.join(sidecarDir, 'sidecar.js'))});
console.log = console.error = () => {};
const s = new PythonSidecar(process.execPath, [${JSON.stringify(FAKE_ENGINE)}, 'close-stdin'], ${JSON.stringify(path.join(path.dirname(driver), 'log.txt'))});
let uncaught = null;
const done = call => { process.stdout.write(JSON.stringify({ uncaught, call })); s.stop(); process.exit(0); };
process.on('uncaughtException', e => { uncaught = e.message; done('n/a'); });
s.start()
  .then(() => s.call('echo', {}, 1500))
  .then(() => done('resolved'), e => setTimeout(() => done('rejected: ' + e.message), 200));
`,
    );
    const child = spawn(process.execPath, [driver], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', d => (output += d));
    const guard = setTimeout(() => child.kill(), 15_000); // never hang the run
    await new Promise(resolve => child.on('close', resolve));
    clearTimeout(guard);
    const report = JSON.parse(output);
    assert.equal(report.uncaught, null, `uncaught exception: ${report.uncaught}`);
    assert.match(report.call, /^rejected/);
  });
});

// ── The real engine ─────────────────────────────────────────────────────────

function findEnginePython() {
  const venv = process.platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
  const candidates = [process.env.OPENEXTRACT_TEST_PYTHON, venv, 'python3', 'python'].filter(Boolean);
  const tried = [];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) {
      tried.push(`${candidate} (missing)`);
      continue;
    }
    const probe = spawnSync(candidate, ['-c', 'import ios_backup_core'], {
      cwd: path.join(root, 'python'),
      encoding: 'utf-8',
      timeout: 60_000,
    });
    if (probe.status === 0) return { python: candidate };
    tried.push(`${candidate} (${probe.error ? probe.error.code : 'no ios_backup_core'})`);
  }
  return { python: null, tried };
}

const engine = findEnginePython();
const noEngine = engine.python
  ? false
  : `no Python with the engine's dependencies found; set OPENEXTRACT_TEST_PYTHON to one. Tried: ${engine.tried.join(', ')}`;

describe('PythonSidecar with the real engine (python/main.py)', { skip: noEngine }, () => {
  let sidecar;
  let logPath;
  before(async () => {
    logPath = path.join(freshDir('real-engine'), 'python_log.txt');
    sidecar = new PythonSidecar(engine.python, [path.join(root, 'python', 'main.py')], logPath);
    await sidecar.start();
  });
  after(() => sidecar?.stop());

  test('ping answers', async () => {
    const result = await sidecar.call('ping', {}, 60_000);
    assert.equal(result.status, 'ok');
    assert.equal(typeof result.version, 'string');
  });

  test('an unknown method rejects with the engine\'s message', async () => {
    await assert.rejects(sidecar.call('definitely_not_a_method', {}, 60_000), {
      message: 'Unknown method: definitely_not_a_method',
    });
  });

  test('non-ASCII text in a request reaches the engine intact', async () => {
    // The engine echoes an unknown method's name in its error, so the name makes a round trip.
    const name = 'zoë_café_🙂';
    await assert.rejects(sidecar.call(name, {}, 60_000), { message: `Unknown method: ${name}` });
  });

  test('stop() ends the engine', async () => {
    const pid = sidecar.process.pid;
    sidecar.stop();
    await waitFor(() => !isAlive(pid), { what: 'the engine to exit' });
    await assert.rejects(sidecar.call('ping'), { message: 'Python sidecar is not running' });
  });
});
