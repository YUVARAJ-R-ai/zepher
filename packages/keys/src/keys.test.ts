import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  approveFolder, backup, getStatus, keysDir, listKeys, parseAgents, putKeys, readEnvValues, removeKey, repair, resolveValues,
  restore, runWithValues, Scope, setAgents, setup, toKeyError, uninstall
} from './index.js';
import { agentMayUse, detectAgent } from './agents.js';

const SECRET = 'made-up-value-4711';
const GLOBAL: Scope = { global: true };
const posix = process.platform !== 'win32';

describe('key manager', () => {
  let base: string;
  let home: string;
  let project: string;
  const inKeys = (...s: string[]) => path.join(keysDir(), ...s);
  const here = (): Scope => ({ folder: project });
  const put = (scope: Scope, name: string, value: string, mode: 'add' | 'replace' = 'add') => putKeys(scope, new Map([[name, value]]), mode);
  const values = (names?: string[], extra = {}) => resolveValues({ folder: project, names, ...extra });
  const code = (p: Promise<unknown>) => p.then(() => 'ok', e => toKeyError(e).code);
  const projectStore = () => inKeys('projects', fs.readdirSync(inKeys('projects')).find(f => f.endsWith('.json'))!);
  const makeProject = (name: string) => {
    const dir = path.join(base, name);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    return dir;
  };

  beforeEach(async () => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-keys-')));
    home = path.join(base, 'home');
    fs.mkdirSync(home);
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    project = makeProject('app');
    await setup({ keyring: false });
  });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(base, { recursive: true, force: true }); });

  it('setup twice changes nothing, and never replaces a lost main key', async () => {
    const before = fs.readFileSync(inKeys('config.json'), 'utf-8') + fs.readFileSync(inKeys('master.key'), 'utf-8');
    expect(await setup({ keyring: false })).toEqual({ created: false, holder: 'file' });
    expect(fs.readFileSync(inKeys('config.json'), 'utf-8') + fs.readFileSync(inKeys('master.key'), 'utf-8')).toBe(before);
    fs.rmSync(inKeys('master.key'));
    expect(await code(setup({ keyring: false }))).toBe('not_found');
    expect(fs.existsSync(inKeys('master.key'))).toBe(false);
  });

  it('project keys win over global ones, and global ones must be named', async () => {
    await put(GLOBAL, 'A', 'global-a');
    await put(GLOBAL, 'B', 'global-b');
    await put(here(), 'A', 'project-a');
    expect(await values()).toEqual({ A: 'project-a' });
    expect(await values(['A', 'B'])).toEqual({ A: 'project-a', B: 'global-b' });
    expect(await values(['A'], { globalOnly: true })).toEqual({ A: 'global-a' });
  });

  it('add, replace and remove guard against mistakes', async () => {
    await put(here(), 'A', 'one');
    expect(await code(put(here(), 'A', 'two'))).toBe('already_exists');
    expect(await put(here(), 'A', 'one')).toMatchObject({ unchanged: ['A'] });
    expect(await code(put(here(), 'B', 'two', 'replace'))).toBe('not_found');
    expect(await code(put(here(), 'B', '  '))).toBe('usage');
    await put(here(), 'A', 'two', 'replace');
    expect(await values()).toEqual({ A: 'two' });
    await removeKey(here(), 'A');
    expect(listKeys().keys).toEqual([]);
    expect(await code(putKeys(here(), new Map([['C', 'x'], ['D', '']]), 'add'))).toBe('usage');
    expect(listKeys().keys).toEqual([]);
  });

  it.runIf(posix)('stores values locked, in files only the user can read', async () => {
    await put(here(), 'A', SECRET);
    for (const file of [inKeys('config.json'), inKeys('master.key'), projectStore()]) {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(file, 'utf-8')).not.toContain(SECRET);
    }
    expect(fs.statSync(keysDir()).mode & 0o777).toBe(0o700);
    fs.chmodSync(inKeys('master.key'), 0o644);
    expect(await code(values())).toBe('not_allowed');
  });

  it('names a missing key and returns nothing', async () => {
    await put(here(), 'A', SECRET);
    const err = await values(['A', 'NOPE']).catch(toKeyError);
    expect(err).toMatchObject({ code: 'not_found' });
    expect((err as Error).message).toContain('NOPE');
    expect((err as Error).message).not.toContain(SECRET);
  });

  it('refuses an entry that was swapped, changed or cut, and names it', async () => {
    await put(here(), 'A', 'one');
    await put(here(), 'B', 'two');
    const store = JSON.parse(fs.readFileSync(projectStore(), 'utf-8'));
    for (const locked of [store.keys.B.locked, 'garbage', store.keys.A.locked.slice(0, 200)]) {
      fs.writeFileSync(projectStore(), JSON.stringify({ ...store, keys: { ...store.keys, A: { ...store.keys.A, locked } } }));
      const err = await values(['A']).catch(toKeyError);
      expect(err).toMatchObject({ code: 'damaged' });
      expect((err as Error).message).toContain('A');
    }
  });

  it('one damaged project does not affect global keys or other projects', async () => {
    await put(GLOBAL, 'G', 'g');
    await put(here(), 'A', 'a');
    const damaged = projectStore();
    const other = makeProject('other');
    await put({ folder: other }, 'O', 'o');
    fs.writeFileSync(damaged, '{"cut');
    expect(await resolveValues({ folder: other, names: ['O', 'G'] })).toEqual({ O: 'o', G: 'g' });
    const list = listKeys();
    expect(list.keys.map(k => k.name)).toEqual(['G', 'O']);
    expect(list.problems).toMatchObject([{ code: 'damaged', scope: 'project' }]);
    expect(await code(values(['G']))).toBe('damaged'); // The project might override G: do not guess.
    expect(await code(put(here(), 'B', 'b'))).toBe('damaged');
    expect(fs.readFileSync(damaged, 'utf-8')).toBe('{"cut');
  });

  it('repair goes back to the last good copy and keeps the damaged one', async () => {
    await put(here(), 'A', 'a');
    await put(here(), 'B', 'b');
    fs.writeFileSync(projectStore(), '');
    expect((await repair()).repaired).toHaveLength(1);
    expect(await values()).toEqual({ A: 'a' });
    expect(fs.readdirSync(inKeys('projects')).some(f => f.includes('.damaged-'))).toBe(true);
  });

  it.each(['config.json', 'global.json'])('a newer %s is refused and left alone', async file => {
    await put(GLOBAL, 'A', 'a');
    const newer = JSON.stringify({ ...JSON.parse(fs.readFileSync(inKeys(file), 'utf-8')), version: 2 });
    fs.writeFileSync(inKeys(file), newer);
    expect(await code(put(GLOBAL, 'B', 'b'))).toBe('newer_version');
    expect(await code(repair())).toBe('newer_version');
    expect(fs.readFileSync(inKeys(file), 'utf-8')).toBe(newer);
  });

  it.each(['renameSync', 'fsyncSync', 'openSync'] as const)('a failure in %s leaves the old keys usable', async step => {
    await put(here(), 'A', 'old');
    vi.spyOn(fs, step).mockImplementation(() => { throw Object.assign(new Error(SECRET), { code: 'ENOSPC' }); });
    const err = await put(here(), 'A', 'new', 'replace').catch(toKeyError);
    vi.restoreAllMocks();
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    expect((err as Error).message).toContain('disk is full');
    expect(await values()).toEqual({ A: 'old' });
    expect(fs.readdirSync(inKeys('projects')).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a folder must be approved before it can use a known project ID', async () => {
    await put(here(), 'A', 'a');
    const copy = makeProject('copy');
    fs.cpSync(path.join(project, '.zepher'), path.join(copy, '.zepher'), { recursive: true });
    expect(await code(resolveValues({ folder: copy }))).toBe('not_allowed');
    expect(await code(put({ folder: copy }, 'B', 'b'))).toBe('not_allowed');
    await approveFolder(copy);
    expect(await resolveValues({ folder: copy })).toEqual({ A: 'a' });
  });

  it('finds the project again when its ID file is lost, and refuses a bad ID', async () => {
    await put(here(), 'A', 'a');
    fs.rmSync(path.join(project, '.zepher'), { recursive: true });
    expect(await values()).toEqual({ A: 'a' });
    fs.mkdirSync(path.join(project, '.zepher'));
    fs.writeFileSync(path.join(project, '.zepher', 'keys.json'), JSON.stringify({ version: 1, projectId: '../../global' }));
    expect(await code(values())).toBe('damaged');
  });

  it('agent rules: nobody by default, then only who was allowed', async () => {
    await put(here(), 'A', 'a');
    expect(await code(values(undefined, { agent: 'claude-code' }))).toBe('not_allowed');
    await setAgents(here(), 'A', parseAgents('claude'));
    expect(await values(undefined, { agent: 'claude-code' })).toEqual({ A: 'a' });
    expect(await code(values(undefined, { agent: 'cursor' }))).toBe('not_allowed');
    expect(agentMayUse(['all'], 'anything')).toBe(true);
    expect(agentMayUse(['claude'], 'claudette')).toBe(false);
    expect(detectAgent({ CLAUDECODE: '1' })).toBe('claude-code');
    expect(detectAgent({})).toBeUndefined();
  });

  it('backup restores everything on a new computer, and only what is missing on this one', async () => {
    await put(GLOBAL, 'G', 'g');
    await put(here(), 'A', 'a');
    const file = path.join(base, 'keys.age');
    expect(await code(backup(file, 'short'))).toBe('usage');
    await backup(file, 'long made-up password');
    expect(fs.readFileSync(file, 'utf-8')).toContain('BEGIN AGE ENCRYPTED FILE');
    expect(await code(backup(file, 'long made-up password'))).toBe('already_exists');
    expect(await code(restore(file, 'wrong password', { keyring: false }))).toBe('wrong_password');

    await put(here(), 'B', 'later');
    fs.rmSync(inKeys('master.key'));
    fs.writeFileSync(inKeys('global.json'), 'broken');
    expect(await restore(file, 'long made-up password', { keyring: false })).toEqual({ restored: ['global'], kept: ['app'] });
    expect(await values(['A', 'B', 'G'])).toEqual({ A: 'a', B: 'later', G: 'g' });

    fs.rmSync(keysDir(), { recursive: true });
    await restore(file, 'long made-up password', { keyring: false });
    expect(await values(['A', 'G'])).toEqual({ A: 'a', G: 'g' });

    fs.rmSync(keysDir(), { recursive: true });
    await setup({ keyring: false });
    expect(await code(restore(file, 'long made-up password', { keyring: false }))).toBe('already_exists');
  }, 60_000);

  it('uninstall leaves projects and .env files as they were', async () => {
    fs.writeFileSync(path.join(project, '.env'), 'X=1\n');
    const withZepher = makeProject('uses-zepher');
    fs.mkdirSync(path.join(withZepher, '.zepher'));
    fs.writeFileSync(path.join(withZepher, '.zepher', 'config.yaml'), 'a: 1\n');
    fs.mkdirSync(path.join(home, '.zepher', 'rules'));
    await put(here(), 'A', 'a');
    await put({ folder: withZepher }, 'A', 'a');
    expect((await uninstall()).removed).toBe(true);
    expect(fs.readdirSync(project).sort()).toEqual(['.env', '.git']);
    expect(fs.readdirSync(path.join(withZepher, '.zepher'))).toEqual(['config.yaml']);
    expect(fs.readdirSync(path.join(home, '.zepher'))).toEqual(['rules']);
    expect((await uninstall()).removed).toBe(false);
  });

  it('status reports plain keys, old keys, vaults and backup by name only', async () => {
    fs.writeFileSync(path.join(project, '.env'), `API_KEY=${SECRET}\nPORT=1\nEMPTY_TOKEN=\n`);
    fs.writeFileSync(path.join(project, '.env.example'), 'API_KEY=put-yours-here\n');
    fs.mkdirSync(path.join(project, '.zepher'));
    fs.writeFileSync(path.join(project, '.zepher', 'vault.yaml'), 'version: "1.0"\nitems:\n  - path: .env\n    type: secret\n');
    await put(here(), 'A', SECRET);
    const store = JSON.parse(fs.readFileSync(projectStore(), 'utf-8'));
    store.keys.A.changedAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(projectStore(), JSON.stringify(store));
    const status = await getStatus(base);
    expect(status).toMatchObject({
      state: 'unlocked', holder: 'file', counts: { global: 0, project: 1 }, backup: { madeAt: null, outOfDate: true },
      plainKeys: [{ project: 'app', file: path.join(project, '.env'), count: 1 }],
      oldKeys: [{ name: 'A', scope: 'project' }], vaults: [{ folder: project, outOfDate: ['.env'], problem: null }], problems: []
    });
    expect(JSON.stringify(status) + JSON.stringify(listKeys())).not.toContain(SECRET);
    fs.rmSync(project, { recursive: true });
    expect((await getStatus(base)).plainKeys).toEqual([]);
  });

  it('reads .env values like dotenv and points out unclear ones', () => {
    const env = readEnvValues('A=plain # note\nB="two\\nlines" # x\nC=\'$raw\'\nexport D=d\nE=\nF=a#b\nG=${A}/x\nH="multi\nline"\n');
    expect(Object.fromEntries(env.values)).toEqual({ A: 'plain', B: 'two\nlines', C: '$raw', D: 'd', F: 'a#b', G: '${A}/x', H: 'multi\nline' });
    expect(env.empty).toEqual(['E']);
    expect(env.unclear).toEqual(['F', 'G']);
  });

  it('stops a program that runs too long', async () => {
    const res = await runWithValues([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {}, { cwd: base, output: 'ignore', timeoutMs: 300 });
    expect(res.timedOut).toBe(true);
  });
});
