import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { acquireLock, atomicWrite, LockBusyError, stageFile } from './atomic.js';

describe('safe writing', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-atomic-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps the previous version and does not touch the target before commit', () => {
    const file = path.join(dir, 'a');
    atomicWrite(file, 'one');
    const staged = stageFile(file, 'two');
    expect(fs.readFileSync(file, 'utf-8')).toBe('one');
    staged.commit(true);
    expect(fs.readFileSync(file, 'utf-8')).toBe('two');
    expect(fs.readFileSync(`${file}.prev`, 'utf-8')).toBe('one');
    expect(fs.readdirSync(dir).sort()).toEqual(['a', 'a.prev']);
  });

  it('waits for a live lock, clears a dead or old one, and notices when it was taken over', () => {
    const file = path.join(dir, 'lock');
    const mine = acquireLock(file);
    expect(() => acquireLock(file, 100)).toThrow(LockBusyError);
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(file, old, old);
    const next = acquireLock(file, 100);
    expect(() => mine.assertHeld()).toThrow(LockBusyError);
    mine.release();
    next.assertHeld();
    next.release();
    fs.writeFileSync(file, '999999999 dead');
    acquireLock(file, 100).release();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
