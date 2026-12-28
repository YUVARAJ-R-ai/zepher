import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { buildSync } from 'esbuild';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

describe('CLI exit codes', () => {
  let tmp: string;
  let project: string;
  let bundle: string;
  const runAt = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [bundle, ...args], {
      cwd,
      env: { ...process.env, HOME: path.join(tmp, 'home') },
      encoding: 'utf-8'
    });
  const run = (...args: string[]) => runAt(project, ...args);

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-cli-test-'));
    project = path.join(tmp, 'project');
    fs.mkdirSync(path.join(tmp, 'home'));
    fs.mkdirSync(project);
    bundle = path.join(tmp, 'zepher.mjs');
    buildSync({
      entryPoints: [path.resolve(__dirname, 'index.ts')],
      bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle
    });
    // The bundle lives outside the repo, so its externals must resolve from the repo.
    fs.symlinkSync(path.resolve(__dirname, '../../../node_modules'), path.join(tmp, 'node_modules'));
  }, 60_000);

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('vault track/seal/unseal exit non-zero on failure', () => {
    expect(run('vault', 'track', 'missing.env').status).toBe(1);
    fs.writeFileSync(path.join(project, '.env'), 'A=1\n');
    expect(run('vault', 'track', '.env').status).toBe(0);
    expect(run('vault', 'seal', '-p', 'made-up-password').status).toBe(0);
    fs.rmSync(path.join(project, '.env'));
    expect(run('vault', 'unseal', '-p', 'wrong').status).toBe(1);
    expect(run('vault', 'unseal', '-p', 'made-up-password').status).toBe(0);
  }, 60_000);

  it('asset track/stash exit non-zero on failure', () => {
    expect(run('asset', 'track', 'missing.bin').status).toBe(1);
    expect(run('asset', 'stash', 'missing.bin').status).toBe(1);
  }, 60_000);

  it('asset pull exits non-zero on failure', () => {
    expect(run('asset', 'pull', 'missing.bin').status).toBe(1);
  }, 60_000);

  it('not-found and invalid-argument paths exit non-zero', () => {
    expect(run('task', 'complete', 'nope').status).toBe(1);
    expect(run('adr', 'show', 'nope').status).toBe(1);
    expect(run('hook', 'run', 'pre-comit').status).toBe(1);
    expect(run('rule', 'remove', 'nope').status).toBe(1);
  }, 60_000);

  it('remember rejects a path-traversing type and writes nothing', () => {
    expect(run('remember', '-t', '../../pwned', 'x').status).toBe(1);
    expect(fs.existsSync(path.join(tmp, 'pwned.md'))).toBe(false);
    expect(fs.existsSync(path.join(project, '..', 'pwned.md'))).toBe(false);
  }, 60_000);

  it('vault asks for a real password and never uses a built-in one', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'pw-'));
    fs.writeFileSync(path.join(dir, '.env'), 'A=1\n');
    runAt(dir, 'vault', 'track', '.env');
    for (const args of [['seal'], ['seal', '-p', ''], ['seal', '-p', 'zepher-team-key']]) {
      const res = runAt(dir, 'vault', ...args);
      expect(res.status).toBe(1);
      expect(fs.existsSync(path.join(dir, '.zepher', 'vault'))).toBe(false);
    }
    expect(runAt(dir, 'vault', 'unseal').status).toBe(1);
    process.env.ZEPHER_VAULT_KEY = '';
    expect(runAt(dir, 'vault', 'seal').stderr).toContain('ZEPHER_VAULT_KEY is set but empty');
    process.env.ZEPHER_VAULT_KEY = 'made-up-password';
    const sealed = runAt(dir, 'vault', 'seal');
    delete process.env.ZEPHER_VAULT_KEY;
    expect(sealed.status).toBe(0);
    expect(runAt(dir, 'vault', 'seal', '-p', 'made-up-password').stderr).toContain('shell history');
  }, 60_000);

  it('vault unseal names the conflict, never the value, and --keep decides', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'conflict-'));
    const env = path.join(dir, '.env');
    fs.writeFileSync(env, 'TOKEN=made-up-team\n');
    runAt(dir, 'vault', 'track', '.env');
    runAt(dir, 'vault', 'seal', '-p', 'made-up-password');
    fs.writeFileSync(env, 'TOKEN=made-up-mine\n');
    const res = runAt(dir, 'vault', 'unseal', '-p', 'made-up-password');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('TOKEN');
    expect(res.stdout + res.stderr).not.toContain('made-up-');
    expect(runAt(dir, 'vault', 'unseal', '-p', 'made-up-password', '--keep', 'nonsense').status).toBe(1);
    expect(runAt(dir, 'vault', 'unseal', '-p', 'made-up-password', '--keep', 'incoming').status).toBe(0);
    expect(fs.readFileSync(env, 'utf-8')).toBe('TOKEN=made-up-team\n');
  }, 60_000);

  it('workflow: --json lists, --done/--reset need a name, failing hook records nothing', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'wf-'));
    const list = runAt(dir, 'workflow', '--json');
    expect(list.status).toBe(0);
    expect(JSON.parse(list.stdout).map((w: { name: string }) => w.name)).toContain('bug-fix');
    expect(runAt(dir, 'workflow', '--done', 'x').status).toBe(1);
    expect(runAt(dir, 'workflow', '--reset').status).toBe(1);

    // Real runner: a failing pre-commit hook blocks the 'fix' phase.
    fs.mkdirSync(path.join(dir, '.zepher', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.zepher', 'hooks', 'fail.yaml'), 'name: fail\nstage: pre-commit\nrun: "false"\n');
    expect(runAt(dir, 'workflow', 'bug-fix', '--done', 'reproduce').status).toBe(0);
    expect(runAt(dir, 'workflow', 'bug-fix', '--done', 'test-case').status).toBe(0);
    expect(runAt(dir, 'workflow', 'bug-fix', '--done', 'fix').status).toBe(1);
    const progress = JSON.parse(runAt(dir, 'workflow', 'bug-fix', '--json').stdout);
    expect(progress.completed).toEqual(['reproduce', 'test-case']);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toContain('.zepher/local/');
  }, 60_000);

  it('mcp: a sync keeps the channel clean and runs no project command', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'mcp-'));
    fs.mkdirSync(path.join(dir, '.zepher', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.zepher', 'hooks', 'x.yaml'), 'name: x\nstage: pre-sync\nrun: echo hi > RAN\n');
    const child = spawn(process.execPath, [bundle, 'mcp'], { cwd: dir, env: { ...process.env, HOME: path.join(tmp, 'home') } });
    let out = '';
    child.stderr.resume();
    const answered = new Promise<void>(resolve => child.stdout.on('data', d => { out += d; if (out.includes('"id":2')) resolve(); }));
    const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'zepher_sync', arguments: { projectRoot: dir } } });
    await answered;
    child.kill();
    for (const line of out.trim().split('\n')) expect(JSON.parse(line).jsonrpc).toBe('2.0');
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'RAN'))).toBe(false);
  }, 60_000);

  it('a failed check shows its output, a broken one stops the commit, and neither prints a stack', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'hook-'));
    runAt(dir, 'hook', 'add', 't', '-s', 'pre-commit', '-r', 'echo 3 tests failed && exit 1');
    const failed = runAt(dir, 'hook', 'run', 'pre-commit');
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('3 tests failed');
    fs.writeFileSync(path.join(dir, '.zepher', 'hooks', 't.yaml'), 'run: [');
    const broken = runAt(dir, 'hook', 'run', 'pre-commit');
    expect(broken.status).toBe(1);
    expect(broken.stderr).toMatch(/^✗ The hook file .*t\.yaml cannot be read.*\n$/);
  }, 60_000);

  describe('verify against global config', () => {
    const globalRules = () => path.join(tmp, 'home', '.zepher', 'rules');
    const setup = (): string => {
      fs.mkdirSync(globalRules(), { recursive: true });
      fs.writeFileSync(path.join(globalRules(), 'g.md'), '---\nid: g\ntitle: Global Rule\n---\nGLOBAL-ONLY-TEXT\n');
      return fs.mkdtempSync(path.join(tmp, 'drift-'));
    };
    afterEach(() => fs.rmSync(path.join(tmp, 'home', '.zepher'), { recursive: true, force: true }));

    it('accepts project-only files', () => {
      const dir = setup();
      expect(runAt(dir, 'sync', '--project-only', '--force').status).toBe(0);
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).not.toContain('GLOBAL-ONLY-TEXT');
      expect(runAt(dir, 'verify').status).toBe(0);
    }, 60_000);

    it('accepts full files', () => {
      const dir = setup();
      expect(runAt(dir, 'sync', '--force').status).toBe(0);
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).toContain('GLOBAL-ONLY-TEXT');
      expect(runAt(dir, 'verify').status).toBe(0);
    }, 60_000);

    it('rejects hand-edited files', () => {
      const dir = setup();
      runAt(dir, 'sync', '--project-only', '--force');
      fs.appendFileSync(path.join(dir, 'CLAUDE.md'), '\nhand edit\n');
      const res = runAt(dir, 'verify');
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('zepher sync --project-only');
    }, 60_000);
  });
});
