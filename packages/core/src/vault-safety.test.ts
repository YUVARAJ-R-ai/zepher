import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  trackVaultFile, sealVault, unsealVault, resealVault, encryptPayload,
  loadVaultConfig, saveVaultConfig, loadVaultLockfile, saveVaultLockfile, getVaultItemStatuses, OLD_DEFAULT_PASSPHRASE
} from './vault.js';
import { reconcileEnvFiles } from './env-file.js';

const PW = 'made-up-password';
const posix = process.platform !== 'win32';

describe('vault safety', () => {
  let base: string;
  let root: string;
  const p = (...s: string[]) => path.join(root, ...s);
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(p(rel)), { recursive: true });
    fs.writeFileSync(p(rel), text);
  };
  const read = (rel: string) => fs.readFileSync(p(rel), 'utf-8');
  /** Writes a vault the way 0.3.1 did: lossy names, and a fingerprint of the plain file. */
  const legacyVault = (files: Record<string, string>, password: string) => {
    const lock = loadVaultLockfile(root);
    for (const [rel, text] of Object.entries(files)) {
      put(rel, text);
      trackVaultFile(root, rel);
      const name = rel.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') + '.enc';
      put(`.zepher/vault/${name}`, JSON.stringify({ ...encryptPayload(text, password, rel), checksum: 'f'.repeat(64) }));
      lock.files[rel] = { path: rel, sha256: 'f'.repeat(64), sealedAt: '2026-01-01T00:00:00.000Z', envelopeFile: `.zepher/vault/${name}` };
    }
    saveVaultLockfile(root, lock);
  };

  beforeEach(() => {
    // One level down, so an escape attempt lands in a folder this test owns.
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-vsafe-'));
    root = path.join(base, 'project');
    fs.mkdirSync(root);
  });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(base, { recursive: true, force: true }); });

  it.each([['empty', ''], ['blank', '  '], ['missing', undefined], ['public', 'zepher-team-key']])('refuses to seal with a %s password', (_n, pw) => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    const res = sealVault(root, pw as string);
    expect(res.sealedCount).toBe(0);
    expect(res.errors).toHaveLength(1);
    expect(fs.existsSync(p('.zepher/vault'))).toBe(false);
  });

  it('unseal without a password does not fall back to the public one', () => {
    legacyVault({ '.env': 'A=1\n' }, OLD_DEFAULT_PASSPHRASE);
    fs.rmSync(p('.env'));
    expect(unsealVault(root, undefined as unknown as string).errors).toHaveLength(1);
    expect(fs.existsSync(p('.env'))).toBe(false);
  });

  it.each([OLD_DEFAULT_PASSPHRASE, ''])('re-locks an old vault made with password "%s", after backing it up', (old) => {
    legacyVault({ '.env': 'A=1\n', 'b.env': 'B=2\n' }, old);
    expect(resealVault(root, [OLD_DEFAULT_PASSPHRASE, ''], PW)).toEqual({ resealedCount: 2, errors: [] });
    fs.rmSync(p('.env'));
    expect(unsealVault(root, old).unsealedCount).toBe(0);
    expect(unsealVault(root, PW).errors).toEqual([]);
    expect(read('.env')).toBe('A=1\n');
    const backup = fs.readdirSync(p('.zepher/local')).find(f => f.startsWith('vault-backup-'))!;
    expect(fs.readdirSync(p('.zepher/local', backup, 'vault')).sort()).toEqual(['b_env.enc', 'env.enc']);
    expect(read('.zepher/vault.lock.yaml')).not.toContain('sha256');
  });

  it('re-locking changes nothing when one file does not open, or when it is stopped halfway', () => {
    legacyVault({ '.env': 'A=1\n' }, PW);
    legacyVault({ 'b.env': 'B=2\n' }, 'another');
    expect(resealVault(root, [PW], 'new-password').resealedCount).toBe(0);
    legacyVault({ 'b.env': 'B=2\n' }, PW);
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).endsWith('vault.lock.yaml')) throw new Error('power cut');
      rename(a, b);
    });
    expect(resealVault(root, [PW], 'new-password').errors).toHaveLength(1);
    vi.restoreAllMocks();
    expect(unsealVault(root, PW)).toMatchObject({ unsealedCount: 2, errors: [] });
  });

  it('keeps a/.env and a.env apart', () => {
    put('a/.env', 'K=slash\n');
    put('a.env', 'K=dot\n');
    trackVaultFile(root, 'a/.env');
    trackVaultFile(root, 'a.env');
    sealVault(root, PW);
    fs.rmSync(p('a/.env'));
    fs.rmSync(p('a.env'));
    expect(unsealVault(root, PW).errors).toEqual([]);
    expect(read('a/.env')).toBe('K=slash\n');
    expect(read('a.env')).toBe('K=dot\n');
  });

  it('reads old envelope names, and never restores one file into another', () => {
    legacyVault({ 'a/.env': 'K=slash\n', 'a.env': 'K=dot\n' }, PW);
    fs.rmSync(p('a/.env'));
    fs.rmSync(p('a.env'));
    const res = unsealVault(root, PW);
    expect(read('a.env')).toBe('K=dot\n');
    expect(fs.existsSync(p('a/.env'))).toBe(false);
    expect(res.errors.join()).toContain('a/.env');
  });

  it('reports conflicts by name, writes nothing, then does what was chosen', () => {
    put('.env', '# top\nA=team\nB=2\n\n# new one\nN=9\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    const mine = '# my note\nB=2\n\n# about A\nexport A=mine\nZ=1\n';
    put('.env', mine);

    const asked = unsealVault(root, PW);
    expect(asked).toEqual({ unsealedCount: 0, errors: [], conflicts: [{ path: '.env', keys: ['A'] }] });
    expect(JSON.stringify(asked)).not.toContain('team');
    expect(read('.env')).toBe(mine);

    expect(unsealVault(root, PW, () => 'local').unsealedCount).toBe(1);
    expect(read('.env')).toBe(mine + '# new one\nN=9\n');
    expect(getVaultItemStatuses(root)[0].state).toBe('dirty');

    unsealVault(root, PW, () => 'incoming');
    expect(read('.env')).toBe('# my note\nB=2\n\n# about A\nA=team\nZ=1\n# new one\nN=9\n');
  });

  it('keeps multi-line values whole when merging', () => {
    const pem = 'PEM="-----BEGIN X-----\nabc=\n# not a comment\n-----END X-----"\n';
    expect(reconcileEnvFiles('A=1\n', pem).merged).toBe('A=1\n' + pem);
    expect(reconcileEnvFiles(pem + 'A=1\n', pem.replace('abc', 'xyz')).conflicts).toEqual(['PEM']);
    expect(reconcileEnvFiles(pem + 'A=1\n', pem.replace('abc', 'xyz'), () => 'incoming').merged).toBe(pem.replace('abc', 'xyz') + 'A=1\n');
  });

  it.runIf(posix)('writes private files as 600', () => {
    put('.env', 'A=1\n');
    put('s.json', '{}');
    trackVaultFile(root, '.env');
    trackVaultFile(root, 's.json');
    sealVault(root, PW);
    fs.chmodSync(p('.env'), 0o644);
    fs.rmSync(p('s.json'));
    unsealVault(root, PW);
    expect(fs.statSync(p('.env')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(p('s.json')).mode & 0o777).toBe(0o600);
  });

  it('does not overwrite an edited file that is not an .env', () => {
    put('s.json', '{"v":1}');
    trackVaultFile(root, 's.json');
    sealVault(root, PW);
    put('s.json', '{"v":"mine"}');
    expect(unsealVault(root, PW).conflicts).toEqual([{ path: 's.json', keys: [] }]);
    expect(read('s.json')).toBe('{"v":"mine"}');
    unsealVault(root, PW, () => 'incoming');
    expect(read('s.json')).toBe('{"v":1}');
  });

  it.each(['vault.yaml', 'vault.lock.yaml'])('refuses to touch a damaged or newer %s', (file) => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    put('b.env', 'B=1\n');
    for (const bad of ['items: [ {', '', 'version: "2.0"\nitems: []\nfiles: {}\n']) {
      put(`.zepher/${file}`, bad);
      if (file === 'vault.yaml') expect(trackVaultFile(root, 'b.env').success).toBe(false);
      expect(sealVault(root, PW).errors).toHaveLength(1);
      expect(read(`.zepher/${file}`)).toBe(bad);
    }
  });

  it.each(['../escaped.json', '/tmp/zepher-escaped.json', 'a/../../escaped.json', '.git/hooks/x'])('will not write to %s', (evil) => {
    put('s.json', '{}');
    trackVaultFile(root, 's.json');
    sealVault(root, PW);
    const lock = loadVaultLockfile(root);
    const entry = lock.files['s.json'];
    put(entry.envelopeFile, JSON.stringify(encryptPayload('x', PW, evil)));
    saveVaultLockfile(root, { version: '1.0', files: { [evil]: { ...entry, path: evil } } });
    expect(unsealVault(root, PW)).toMatchObject({ unsealedCount: 0 });
    expect(fs.existsSync(path.resolve(root, evil))).toBe(false);
  });

  it.runIf(posix)('will not write through a linked folder that leads outside', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-outside-'));
    put('d/s.json', '{}');
    trackVaultFile(root, 'd/s.json');
    sealVault(root, PW);
    fs.rmSync(p('d'), { recursive: true });
    fs.symlinkSync(outside, p('d'));
    expect(unsealVault(root, PW).errors).toHaveLength(1);
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.rmSync(outside, { recursive: true });
  });

  it('stores no fingerprint of the secret in files that get shared', () => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    const entry = loadVaultLockfile(root).files['.env'];
    expect(entry.sha256).toBeUndefined();
    expect(JSON.parse(read(entry.envelopeFile)).checksum).toBeUndefined();
    expect(read('.gitignore')).toContain('.zepher/local/');
    expect(getVaultItemStatuses(root)[0].state).toBe('sync');
  });

  it('will not seal over a version you have not opened yet', () => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    const lock = loadVaultLockfile(root);
    lock.files['.env'].sealedAt = '2030-01-01T00:00:00.000Z'; // a teammate's seal arrived through git
    saveVaultLockfile(root, lock);
    expect(getVaultItemStatuses(root)[0].state).toBe('dirty');
    put('.env', 'A=2\n');
    expect(sealVault(root, PW)).toMatchObject({ sealedCount: 0 });
    unsealVault(root, PW, () => 'local');
    expect(sealVault(root, PW).sealedCount).toBe(1);
  });

  it('will not seal files outside the project, by path or by link', () => {
    fs.writeFileSync(path.join(base, 'private.txt'), 'made-up private text');
    put('ok.env', 'A=1\n');
    trackVaultFile(root, 'ok.env');
    expect(trackVaultFile(root, '../private.txt').success).toBe(false);
    if (posix) fs.symlinkSync(path.join(base, 'private.txt'), p('innocent.txt'));
    const config = loadVaultConfig(root);
    config.items.push({ path: '../private.txt', type: 'secret' });
    if (posix) config.items.push({ path: 'innocent.txt', type: 'secret' });
    saveVaultConfig(root, config);
    const res = sealVault(root, PW);
    expect(res.sealedCount).toBe(1);
    expect(res.errors).toHaveLength(posix ? 2 : 1);
    expect(fs.readdirSync(p('.zepher/vault'))).toHaveLength(1);
  });

  it('a fresh copy of the project cannot seal an old file over the shared one', () => {
    put('.env', 'A=team\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    fs.rmSync(p('.zepher/local'), { recursive: true }); // Never shared, so a fresh clone has none.
    expect(sealVault(root, PW)).toMatchObject({ sealedCount: 1, errors: [] }); // Same content: nothing to lose.
    fs.rmSync(p('.zepher/local'), { recursive: true });
    put('.env', 'A=mine\n');
    const res = sealVault(root, PW);
    expect(res.sealedCount).toBe(0);
    expect(res.errors.join()).toContain('vault unseal');
    unsealVault(root, PW, () => 'local');
    expect(sealVault(root, PW).sealedCount).toBe(1);
  });

  it('sealing never changes the password by accident, and a new one must be long', () => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    expect(sealVault(root, 'short').errors.join()).toContain('at least 12');
    expect(sealVault(root, PW).sealedCount).toBe(1);
    expect(sealVault(root, 'another-long-password')).toMatchObject({ sealedCount: 0 });
    expect(resealVault(root, [PW], 'short')).toMatchObject({ resealedCount: 0 });
    expect(unsealVault(root, PW).errors).toEqual([]);
  });

  it('a vault that already has a short password keeps working', () => {
    legacyVault({ '.env': 'A=1\n' }, 'short');
    expect(sealVault(root, 'short')).toEqual({ sealedCount: 1, errors: [] });
  });

  it('sealing repairs a missing locked copy', () => {
    put('.env', 'A=1\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    fs.rmSync(p('.zepher/vault'), { recursive: true });
    expect(sealVault(root, PW)).toEqual({ sealedCount: 1, errors: [] });
  });

  it('leaves a project without a vault untouched', () => {
    sealVault(root, PW);
    unsealVault(root, PW);
    resealVault(root, [PW], 'other');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('survives a full disk: the old vault still opens and no scraps are left', () => {
    put('.env', 'A=old\n');
    trackVaultFile(root, '.env');
    sealVault(root, PW);
    put('.env', 'A=new\n');
    vi.spyOn(fs, 'fsyncSync').mockImplementation(() => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); });
    expect(sealVault(root, PW)).toMatchObject({ sealedCount: 0, errors: ['Failed to seal .env: unexpected problem (ENOSPC)'] });
    vi.restoreAllMocks();
    fs.rmSync(p('.env'));
    expect(unsealVault(root, PW).unsealedCount).toBe(1);
    expect(read('.env')).toBe('A=old\n');
    expect(fs.readdirSync(p('.zepher/vault'))).toHaveLength(1);
  });
});
