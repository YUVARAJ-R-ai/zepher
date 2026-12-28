import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { trackAsset, restoreLocalAsset, loadAssetsLockfile, saveAssetsLockfile, getAssetStatuses, stashLocalAsset } from './assets.js';

const CONTENT = 'hello blob';

describe('restoreLocalAsset cloud download', () => {
  let root: string;
  let binDir: string;
  let argsLog: string;
  const savedEnv = { ...process.env };

  const fakeTool = (name: string, body: string): void => {
    const p = path.join(binDir, name);
    fs.writeFileSync(p, `#!/bin/sh\necho "$@" > "${argsLog}"\n${body}\n`, { mode: 0o755 });
  };
  const writeDest = `for last; do :; done; printf '${CONTENT}' > "$last"`;
  const setup = (storage: 's3' | 'r2' | 'local'): string => {
    fs.writeFileSync(path.join(root, 'data.bin'), CONTENT);
    trackAsset(root, 'data.bin', { storage });
    fs.rmSync(path.join(root, 'data.bin'));
    return loadAssetsLockfile(root).assets['data.bin'].location;
  };
  const blobsDir = (): string => path.join(root, '.zepher/assets/blobs');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-assets-test-'));
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-bin-'));
    argsLog = path.join(binDir, 'args.log');
    process.env.PATH = `${binDir}:${savedEnv.PATH}`;
    for (const k of ['ZEPHER_S3_BUCKET', 'AWS_S3_BUCKET', 'R2_BUCKET']) delete process.env[k];
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  it('downloads a missing s3 blob with aws and restores', () => {
    const loc = setup('s3');
    process.env.AWS_S3_BUCKET = 'my-bucket';
    fakeTool('aws', writeDest);
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(true);
    expect(fs.readFileSync(path.join(root, 'data.bin'), 'utf-8')).toBe(CONTENT);
    const args = fs.readFileSync(argsLog, 'utf-8').trim();
    expect(args).toBe(`s3 cp --no-progress s3://my-bucket/blobs/${path.basename(loc)} ${path.join(root, loc)}.tmp`);
    expect(fs.readdirSync(blobsDir())).toEqual([path.basename(loc)]);
  });

  it('does not write through a planted <blob>.tmp symlink and tolerates large output', () => {
    const loc = setup('s3');
    process.env.ZEPHER_S3_BUCKET = 'b';
    const victim = path.join(binDir, 'victim');
    fs.writeFileSync(victim, 'keep');
    fs.mkdirSync(blobsDir(), { recursive: true });
    fs.symlinkSync(victim, path.join(root, `${loc}.tmp`));
    fakeTool('aws', `head -c 2000000 /dev/zero | tr '\\0' x >&2\n${writeDest}`);
    expect(restoreLocalAsset(root, 'data.bin').success).toBe(true);
    expect(fs.readFileSync(victim, 'utf-8')).toBe('keep');
  });

  it('uses rclone for r2', () => {
    const loc = setup('r2');
    process.env.R2_BUCKET = 'r2b';
    fakeTool('rclone', writeDest);
    expect(restoreLocalAsset(root, 'data.bin').success).toBe(true);
    expect(fs.readFileSync(argsLog, 'utf-8')).toContain(`copyto r2:r2b/blobs/${path.basename(loc)} `);
  });

  it('prints an actionable command when no bucket is set and runs nothing', () => {
    const loc = setup('s3');
    fakeTool('aws', writeDest);
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(false);
    expect(res.message).toBe(
      `Missing blob at ${loc}. Set ZEPHER_S3_BUCKET or AWS_S3_BUCKET, or download with:\n  aws s3 cp s3://<bucket>/blobs/${path.basename(loc)} ${loc}`
    );
    expect(fs.existsSync(argsLog)).toBe(false);
  });

  it('reports the manual command when the tool is not installed', () => {
    const loc = setup('r2');
    process.env.R2_BUCKET = 'r2b';
    process.env.PATH = binDir; // no rclone anywhere
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(false);
    expect(res.message).toContain('"rclone" is not installed');
    expect(res.message).toContain(`rclone copyto r2:r2b/blobs/${path.basename(loc)} ${loc}`);
  });

  it('fails and leaves no temp file when the tool exits non-zero', () => {
    setup('s3');
    process.env.ZEPHER_S3_BUCKET = 'b';
    fakeTool('aws', `for last; do :; done; printf partial > "$last"; echo "AccessDenied" >&2; echo more >&2; exit 1`);
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(false);
    expect(res.message).toContain('aws failed: AccessDenied');
    expect(res.message).not.toContain('more');
    expect(fs.readdirSync(blobsDir())).toEqual([]);
  });

  it('rejects a download with the wrong checksum and leaves nothing behind', () => {
    setup('s3');
    process.env.ZEPHER_S3_BUCKET = 'b';
    fakeTool('aws', `for last; do :; done; printf tampered > "$last"`);
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(false);
    expect(res.message).toContain('SHA-256');
    expect(fs.readdirSync(blobsDir())).toEqual([]);
    expect(fs.existsSync(path.join(root, 'data.bin'))).toBe(false);
  });

  it('refuses a malicious lockfile location without running the tool', () => {
    setup('s3');
    process.env.ZEPHER_S3_BUCKET = 'b';
    fakeTool('aws', writeDest);
    const lock = loadAssetsLockfile(root);
    lock.assets['data.bin'].location = '../../evil';
    lock.assets['data.bin'].sha256 = crypto.createHash('sha256').update(CONTENT).digest('hex');
    saveAssetsLockfile(root, lock);
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.success).toBe(false);
    expect(res.message).toContain('unsafe location');
    expect(fs.existsSync(argsLog)).toBe(false);
  });

  it('gives stash guidance for local storage', () => {
    const loc = setup('local');
    const res = restoreLocalAsset(root, 'data.bin');
    expect(res.message).toBe(
      `Missing blob at ${loc}. Run "zepher asset stash <path>" on a machine that has the file, or copy the blob there.`
    );
  });
});

describe('asset safety', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-asafe-'));
    fs.writeFileSync(path.join(root, 'm.bin'), 'v1');
    trackAsset(root, 'm.bin');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('a changed file never replaces the good copy', () => {
    expect(stashLocalAsset(root, 'm.bin').success).toBe(true);
    fs.writeFileSync(path.join(root, 'm.bin'), 'v2');
    expect(stashLocalAsset(root, 'm.bin').success).toBe(false);
    expect(restoreLocalAsset(root, 'm.bin').success).toBe(true);
    expect(fs.readFileSync(path.join(root, 'm.bin'), 'utf-8')).toBe('v1');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf-8')).toContain('.zepher/assets/blobs/');
  });

  it('stops at a damaged list instead of starting a new one', () => {
    const file = path.join(root, '.zepher', 'assets.lock.yaml');
    const damaged = fs.readFileSync(file, 'utf-8') + '<<<<<<< HEAD\n';
    fs.writeFileSync(file, damaged);
    expect(() => trackAsset(root, 'm.bin')).toThrow('damaged');
    expect(fs.readFileSync(file, 'utf-8')).toBe(damaged);
  });

  it.each(['../stolen', '.zepher/assets/blobs/../../../stolen', '.git/hooks/pre-commit', '.zepher/assets/blobs/..'])('will not stash to %s', (location) => {
    const lock = loadAssetsLockfile(root);
    lock.assets['m.bin'].location = location;
    saveAssetsLockfile(root, lock);
    expect(stashLocalAsset(root, 'm.bin').message).toContain('unsafe location');
  });
});

describe('getAssetStatuses', () => {
  it('reports blob presence', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-astatus-'));
    try {
      fs.writeFileSync(path.join(root, 'a.bin'), 'a');
      trackAsset(root, 'a.bin', { tag: 'v1' });
      stashLocalAsset(root, 'a.bin');
      fs.writeFileSync(path.join(root, 'b.bin'), 'b');
      trackAsset(root, 'b.bin', {});
      const byPath = Object.fromEntries(getAssetStatuses(root).map(s => [s.path, s]));
      expect(byPath['a.bin']).toMatchObject({ blobPresent: true, tag: 'v1' });
      expect(byPath['b.bin'].blobPresent).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
