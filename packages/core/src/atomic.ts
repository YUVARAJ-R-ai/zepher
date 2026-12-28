import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Node built-ins only: the key commands load this file on its own to start fast.

export interface StagedFile {
  tmp: string;
  /** Swaps the new file in. With keepPrevious, the old one stays next to it as `<file>.prev`. */
  commit(keepPrevious?: boolean): void;
  discard(): void;
}

function writeSynced(file: string, data: string | Buffer, mode: number): void {
  const fd = fs.openSync(file, 'wx', mode);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Writes the new content beside the target without touching it, so it can be checked before commit(). */
export function stageFile(file: string, data: string | Buffer, mode: number = 0o644): StagedFile {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const discard = (): void => fs.rmSync(tmp, { force: true });
  try {
    writeSynced(tmp, data, mode);
  } catch (err) {
    discard();
    throw err;
  }
  return {
    tmp,
    discard,
    commit(keepPrevious = false): void {
      try {
        if (keepPrevious && fs.existsSync(file)) {
          const prevTmp = `${tmp}.prev.tmp`;
          try {
            writeSynced(prevTmp, fs.readFileSync(file), mode);
            fs.renameSync(prevTmp, `${file}.prev`);
          } finally {
            fs.rmSync(prevTmp, { force: true });
          }
        }
        fs.renameSync(tmp, file);
      } catch (err) {
        discard();
        throw err;
      }
      try {
        const dir = fs.openSync(path.dirname(file), 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      } catch { /* Windows and some drives cannot sync a folder; the swap itself is done. */ }
    }
  };
}

export function atomicWrite(file: string, data: string | Buffer, mode: number = 0o644): void {
  stageFile(file, data, mode).commit();
}

export interface Lock {
  /** Throws if another program took over, so a program that slept too long cannot write old data. */
  assertHeld(): void;
  release(): void;
}

export class LockBusyError extends Error {}

const STALE_MS = 5 * 60_000;

function isStale(lockFile: string): boolean {
  try {
    const age = Date.now() - fs.statSync(lockFile).mtimeMs;
    const pid = parseInt(fs.readFileSync(lockFile, 'utf-8'), 10);
    if (age > STALE_MS) return true;
    if (!pid) return age > 10_000; // Being written right now, or left empty by a crash.
    try {
      process.kill(pid, 0);
      return false;
    } catch (err: any) {
      return err.code === 'ESRCH';
    }
  } catch {
    return false; // Gone already: the next attempt simply takes it.
  }
}

function tryCreate(file: string, content: string): boolean {
  try {
    fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err: any) {
    // Windows reports a file that is being deleted as EPERM.
    if (err.code === 'EEXIST' || (process.platform === 'win32' && err.code === 'EPERM')) return false;
    throw err;
  }
}

/** Waits for its turn, then holds the lock until release(). */
export function acquireLock(lockFile: string, timeoutMs: number = 10_000): Lock {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const token = `${process.pid} ${crypto.randomBytes(8).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  while (!tryCreate(lockFile, token)) {
    // A second lock makes sure only one waiting program clears a dead one.
    const steal = `${lockFile}.steal`;
    if (isStale(lockFile) && tryCreate(steal, token)) {
      try {
        if (isStale(lockFile)) fs.rmSync(lockFile, { force: true });
      } finally {
        fs.rmSync(steal, { force: true });
      }
      continue;
    }
    if (Date.now() > deadline) {
      throw new LockBusyError(`Another Zepher command is still saving. Try again. If no other one is running, delete ${lockFile} and ${steal}.`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  const held = (): boolean => {
    try { return fs.readFileSync(lockFile, 'utf-8') === token; } catch { return false; }
  };
  return {
    assertHeld(): void {
      if (!held()) throw new LockBusyError('This command was paused too long and another one took over. Nothing was saved. Run it again.');
    },
    release(): void {
      if (held()) fs.rmSync(lockFile, { force: true });
    }
  };
}
