export {};
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { randomUUID } = require('crypto');

// A call stays here until the engine answers it, also after the app has given up on it
// (gaveUp): the engine is still working on it, and nothing after it can start till then.
interface PendingRequest {
  method: string;
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  // How long the engine may spend on this call without a progress report, and the
  // timer for that. The timer is null while the call waits behind earlier ones
  // (see startClock) and starts over at each progress report (see restartClock).
  timeoutMs: number;
  timeout: NodeJS.Timeout | null;
  // The app stopped waiting and rejected the call; any answer is ignored (giveUp).
  gaveUp: boolean;
  // The engine has been on this given-up call too long for others to wait for it (engineStuck).
  stuck: boolean;
  // The engine process the request went to. After a restart, the old engine's
  // exit must only reject the calls it was given, not the new engine's.
  proc: any;
}

/**
 * The `code` of a call's error when the engine, not the call, is why it failed. A PDF save of
 * many conversations (pdfExport.ts) goes on past one that timed out, and stops when the engine
 * can't take another call.
 */
export const TIMED_OUT = 'ENGINE_TIMED_OUT'; // the app stopped waiting; the engine is still on it
export const STILL_BUSY = 'ENGINE_STILL_BUSY'; // the engine is stuck on a call the app gave up on
export const NOT_RUNNING = 'ENGINE_NOT_RUNNING'; // there is no engine: it never started, or it stopped

function engineError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * What a call is told when the engine can't start because a file it needs isn't there: its
 * program, or the Python library beside it. An update that ran out of room left one out on a
 * drive with 0.1 GB free (OE-378), and security software can remove one. Reopening doesn't help,
 * and "Python sidecar is not running" said nothing anyone could act on.
 * src/lib/engineMissing.ts knows it by its first words.
 */
export const PART_MISSING = "Part of OpenExtract is missing from this computer, so it can't read backups. "
  + 'This can happen when the drive fills up while OpenExtract is being installed or updated, or when '
  + 'security software removes one of its files. Make sure the drive has a few GB free, then download '
  + 'OpenExtract from openextract.app and install it over this one.';

// PyInstaller's launcher, before any of the engine's own code runs. Windows can also refuse a
// file that is there (Smart App Control); installing again doesn't help with that.
const LIBRARY_NOT_LOADED = /Failed to load Python (?:DLL|shared library)/;
const BLOCKED_BY_WINDOWS = /Application Control policy/i;

/** What a call is told when the engine is stuck on an earlier one the app gave up on. */
function stillBusy(method: string): Error {
  const saving = method.startsWith('export_') || method === 'plan_pdf_parts';
  const what = saving ? 'a save' : 'something';
  return engineError(`OpenExtract is still busy with ${what} that took too long, so it can't do this yet. `
    + 'Try again in a few minutes, or quit and reopen OpenExtract to stop it.', STILL_BUSY);
}

/** Shape of a JSON-RPC notification (no id field). */
export interface SidecarNotification {
  jsonrpc: string;
  method: string;
  params: Record<string, any>;
}

export class PythonSidecar {
  private process: any = null;
  private pythonPath: string;
  private pythonArgs: string[];
  private pending: Map<string, PendingRequest> = new Map();
  private buffer: string = '';
  private readonly TIMEOUT_MS = 300000; // 5 min — backups can take a while
  // The most that calls behind a given-up one wait for the engine to finish it (startClock).
  private readonly MAX_WAIT_AFTER_TIMEOUT_MS = 300000;
  private logPath: string;
  // Engines stop() ended. Their exit isn't a crash, whatever its code (on Windows a killed
  // process exits with code 1), so the log says "stopped" and a report doesn't take it for one.
  private stopped = new WeakSet<object>();
  // What the latest engine first wrote to stderr, and whether its program was there to start at
  // all: why it isn't running, when a part of it is missing (notRunning).
  private firstWords = '';
  private programMissing = false;
  private readonly FIRST_WORDS_MAX = 4000;
  // The call the engine has said it's on, out of turn: a screen's, in the middle of a save (python/main.py,
  // _answer_meanwhile). Null when it's on the earliest.
  private outOfTurn: string | null = null;
  // The computer is asleep, or about to be (sleeping)
  private asleep = false;

  /**
   * Called for every JSON-RPC *notification* received from the sidecar.
   * Notifications are one-way messages that have no `id` field.
   * Set this before calling start() to receive backup.progress events.
   */
  public notificationHandler: ((notification: SidecarNotification) => void) | null = null;

  constructor(pythonPath: string, pythonArgs: string[], logPath: string) {
    this.pythonPath = pythonPath;
    this.pythonArgs = pythonArgs;
    this.logPath = logPath;
  }

  /** True while there is an engine to send calls to (false before start() and after stop() or a crash). */
  get running(): boolean {
    return !!this.process && !this.process.killed;
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.pythonPath, this.pythonArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1', OPENEXTRACT_LOG_PATH: this.logPath },
      });
      this.process = proc;
      this.buffer = '';
      this.outOfTurn = null;
      this.firstWords = '';
      this.programMissing = false;

      // Each chunk can end partway through a multi-byte UTF-8 character; the
      // decoder holds those bytes back until the rest of the character arrives.
      const decoder = new StringDecoder('utf8');
      proc.stdout.on('data', (data: Buffer) => {
        if (proc !== this.process) return; // an old engine's last words after a restart
        this.buffer += decoder.write(data);
        this.processBuffer();
      });

      proc.stderr.on('data', (data: Buffer) => {
        const msg = data.toString().trim();
        // As it came, untrimmed: a chunk can end in the middle of the launcher's sentence.
        if (proc === this.process || !this.process) {
          this.firstWords = (this.firstWords + data.toString()).slice(0, this.FIRST_WORDS_MAX);
        }
        if (msg) {
          console.error(`[Python] ${msg}`);
          require('fs').appendFileSync(this.logPath, `[STDERR] ${msg}\n`);
        }
      });

      // Writing to an engine that has just closed its end (it's exiting) fails
      // with EPIPE. Without a listener that error is thrown in the main process;
      // the call that wrote is rejected by its write callback in call().
      proc.stdin.on('error', (err: Error) => {
        require('fs').appendFileSync(this.logPath, `[STDIN ERROR] ${err.message}\n`);
      });

      proc.on('error', (err: Error) => {
        console.error('Failed to start Python sidecar:', err);
        require('fs').appendFileSync(this.logPath, `[ERROR STARTING] ${err.message}\n`);
        // A failed spawn emits "error" but never "exit", so let go of it here,
        // or later calls would be written to nothing and wait for their timeout.
        this.programMissing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        this.forget(proc, err.message);
        reject(err);
      });

      proc.on('exit', (code: number) => {
        console.log(`Python sidecar exited with code ${code}`);
        require('fs').appendFileSync(this.logPath, this.stopped.has(proc) ? '[EXIT] stopped\n' : `[EXIT] code ${code}\n`);
        // `killed` stays false when the engine exits on its own (a crash), so
        // without this, later calls would be written to a dead process and
        // hang until their timeout instead of failing right away.
        this.forget(proc, `Sidecar exited with code ${code}`);
      });

      // Give the process a moment to start, then verify it's running
      setTimeout(() => {
        if (this.process === proc && !proc.killed) {
          resolve();
        } else {
          reject(new Error('Python sidecar failed to start'));
        }
      }, 500);
    });
  }

  /**
   * What a call is told when there is no engine. Worked out when it's asked, not when the engine
   * exits: its last words can arrive after that.
   */
  private notRunning(): Error {
    const missing = this.programMissing
      || (LIBRARY_NOT_LOADED.test(this.firstWords) && !BLOCKED_BY_WINDOWS.test(this.firstWords));
    return engineError(missing ? PART_MISSING : 'Python sidecar is not running', NOT_RUNNING);
  }

  /** The engine `proc` is gone: stop using it and reject the calls it was given. */
  private forget(proc: any, reason: string): void {
    if (this.process === proc) this.process = null;
    for (const [id, req] of this.pending) {
      if (req.proc !== proc) continue;
      if (req.timeout) clearTimeout(req.timeout);
      this.pending.delete(id);
      req.reject(engineError(reason, NOT_RUNNING));
    }
  }

  /**
   * The engine works on one call at a time, in the order they were sent, so a
   * call's time limit starts only when the engine has answered every call sent to
   * `proc` before it. Otherwise thumbnails asked for during a long export would time
   * out while they wait their turn. In the middle of a save it does answer the screens,
   * and says which call it's on then (onCall): that one is timed, and the save isn't.
   *
   * That holds for a call the app gave up on, too. The engine doesn't know, and is
   * still working on it: a screen opened after a save timed out used to time out
   * itself, 5 minutes later, without the engine ever having seen it. The ones behind
   * wait for that answer as long again as the call's own limit, and 5 minutes at
   * most, so a stuck engine can't keep them waiting forever (engineStuck).
   */
  private startClock(proc: any): void {
    const req = this.working(proc);
    if (!req || req.timeout || req.stuck || this.asleep) return;
    req.timeout = req.gaveUp
      ? setTimeout(() => this.engineStuck(req), Math.min(req.timeoutMs, this.MAX_WAIT_AFTER_TIMEOUT_MS))
      : setTimeout(() => this.giveUp(req), req.timeoutMs);
  }

  /** The engine is on call `id` now, out of turn, until it has answered it. */
  private onCall(id: string): void {
    const before = this.working(this.process);
    if (!this.pending.has(id)) return;
    if (before?.timeout) clearTimeout(before.timeout);
    if (before) before.timeout = null;
    this.outOfTurn = id;
    this.startClock(this.process);
  }

  /** The call `proc` is working on: the earliest it hasn't answered, unless it said it's on another (onCall). */
  private working(proc: any): PendingRequest | undefined {
    const now = this.outOfTurn === null ? undefined : this.pending.get(this.outOfTurn);
    if (now?.proc === proc) return now;
    for (const [, req] of this.pending) {
      if (req.proc === proc) return req;
    }
    return undefined;
  }

  /** A call's time is up: tell whoever asked, but remember the engine is still on it. */
  private giveUp(req: PendingRequest): void {
    req.timeout = null;
    req.gaveUp = true;
    req.reject(engineError(`Sidecar call timed out: ${req.method}`, TIMED_OUT));
    this.startClock(req.proc);
  }

  /**
   * The wait for a given-up call is over too. The calls behind it are told why they
   * can't run, and so is any new one (call) until the engine answers; then calls work
   * again. The engine isn't restarted: that would close the open backup (and need its
   * password again) and leave the decrypted copies it would have cleaned up.
   */
  private engineStuck(req: PendingRequest): void {
    req.timeout = null;
    req.stuck = true;
    for (const [, waiting] of this.pending) {
      if (waiting.proc !== req.proc || waiting.gaveUp) continue;
      waiting.gaveUp = true; // already sent, so the engine will still get to it
      waiting.reject(stillBusy(req.method));
    }
  }

  /**
   * The engine sent a progress report, so the call it is working on is still going:
   * that call's time limit starts over. A backup or save can then run for as long as
   * it keeps reporting progress, and times out only after a whole limit with none.
   * (A big backup over a slow connection can take longer than its 2-hour limit.)
   * Not for a call the app gave up on: the ones behind it wait only so long.
   */
  private restartClock(proc: any): void {
    const req = this.working(proc);
    if (!req || req.gaveUp) return;
    if (req.timeout) clearTimeout(req.timeout);
    req.timeout = null;
    this.startClock(proc);
  }

  /**
   * The computer is going to sleep, or has woken: nobody is timed meanwhile. The clock goes on in a
   * sleep, so a save started in the evening and a lid closed until morning came to its limit the
   * moment the lid opened, though the engine carries on where it was.
   */
  sleeping(asleep: boolean): void {
    this.asleep = asleep;
    const req = this.working(this.process);
    if (asleep && req?.timeout) {
      clearTimeout(req.timeout);
      req.timeout = null;
    }
    this.startClock(this.process);
  }

  /** The engine is done with call `id`: start the clock of the next one in line. */
  private finish(id: string): PendingRequest | undefined {
    const req = this.pending.get(id);
    if (!req) return undefined;
    if (req.timeout) clearTimeout(req.timeout);
    this.pending.delete(id);
    if (this.outOfTurn === id) this.outOfTurn = null;
    this.startClock(req.proc);
    return req.gaveUp ? undefined : req;
  }

  private processBuffer(): void {
    // Each JSON-RPC message is a single line terminated by \n
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || ''; // Keep the incomplete trailing line in buffer

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const message = JSON.parse(trimmed);

        // JSON-RPC *notifications* have no `id` field (or id === null/undefined)
        // and a `method` field.  Route them to notificationHandler rather than
        // trying to resolve a pending request.
        if (message.method === 'engine.on' && message.id === undefined) {
          this.onCall(message.params?.id);
          continue;
        }
        if (message.method !== undefined && message.id === undefined) {
          this.restartClock(this.process);
          // Progress of a call nobody waits for any more would show as the next save's.
          if (this.notificationHandler && !this.working(this.process)?.gaveUp) {
            this.notificationHandler(message as SidecarNotification);
          }
          continue;
        }

        // Normal response: match by id to a pending call.
        const pending = this.finish(message.id);
        if (pending) {
          if (message.error) {
            pending.reject(new Error(message.error.message || 'Unknown error'));
          } else {
            pending.resolve(message.result);
          }
        }
      } catch (e) {
        console.error('Failed to parse sidecar response:', trimmed);
      }
    }
  }

  async call(method: string, params: any = {}, timeoutMs?: number): Promise<any> {
    if (!this.running) throw this.notRunning();

    const proc = this.process;
    const busy = this.working(proc);
    if (busy?.stuck) throw stillBusy(busy.method);
    // Unguessable. The window can make the engine write lines on this pipe (write_file to
    // /dev/stdout), and with ids it could count it could answer its own calls in the engine's
    // place, backup.check_older's "allowed" included (olderBackups.ts).
    const id: string = randomUUID();
    const limit = timeoutMs ?? this.TIMEOUT_MS;
    // The engine is told the limit too: if it's still on the call when the limit is up, it
    // writes where it is into the log, for a report to show (python/stuck_stack.py, OE-354).
    const request = JSON.stringify({ id, method, params, time_limit_ms: limit }) + '\n';

    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject, timeoutMs: limit, timeout: null, gaveUp: false, stuck: false, proc });
      this.startClock(proc);
      proc.stdin.write(request, (err: Error | null | undefined) => {
        if (!err || !this.finish(id)) return;
        reject(this.notRunning());
      });
    });
  }

  stop(): void {
    if (this.process && !this.process.killed) {
      this.stopped.add(this.process);
      this.process.stdin.end();
      this.process.kill();
      this.process = null;
    }
  }
}
