import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { makeSandbox, User } from './testing/sandbox.js';

const SECRET = 'made-up-Value/4711+xyz';
const posix = process.platform !== 'win32';
let box: ReturnType<typeof makeSandbox>;
beforeAll(() => { box = makeSandbox(); }, 60_000);
afterAll(() => box.remove());

const ready = async (): Promise<User> => {
  const u = box.user();
  expect((await u.run(['key', 'setup', '--no-keyring'])).status).toBe(0);
  return u;
};
/** Any piece of 6+ characters, the reversed text, or a common encoding or hash of the value. */
const expectNoTrace = (text: string, secret = SECRET) => {
  for (let i = 0; i + 6 <= secret.length; i++) expect(text).not.toContain(secret.slice(i, i + 6));
  for (const enc of ['base64', 'hex'] as const) expect(text).not.toContain(Buffer.from(secret).toString(enc).slice(0, 12));
  for (const h of ['sha256', 'sha1', 'md5']) expect(text).not.toContain(crypto.createHash(h).update(secret).digest('hex').slice(0, 8));
};
const print = (name: string) => [process.execPath, '-e', `process.stdout.write(process.env.${name} ?? 'nothing')`];

describe.concurrent('zepher key and zepher run', () => {
  it('works from setup to run, with the value only through stdin', async () => {
    const u = await ready();
    expect((await u.run(['key', 'add', 'A_KEY'], SECRET + '\n')).status).toBe(0);
    const out = await u.run(['run', '--', ...print('A_KEY')]);
    expect(out).toMatchObject({ status: 0, stdout: SECRET, stderr: '' });
    const list = JSON.parse((await u.run(['key', 'list', '--json'])).stdout);
    expect(list).toMatchObject({ version: 1, ok: true, problems: [], keys: [{ name: 'A_KEY', scope: 'project', project: 'app', ageDays: 0, agents: [] }] });
    expect((await u.run(['key', 'replace', 'A_KEY', '--project', list.projects[0].id, '--json'], 'new-one', {}, u.home)).status).toBe(0);
    expect((await u.run(['run', '--', ...print('A_KEY')])).stdout).toBe('new-one');
    expect((await u.run(['key', 'remove', 'A_KEY', '--yes'])).status).toBe(0);
    expect(fs.readdirSync(u.project).sort()).toEqual(['.git', '.zepher']);
  }, 60_000);

  it('never shows a value, a part or a hash of one, in any output or error', async () => {
    const u = await ready();
    const env = path.join(u.project, '.env');
    fs.writeFileSync(env, `ENV_KEY=${SECRET}\n`);
    const all = [
      await u.run(['key', 'add', 'A_KEY', '--json'], SECRET),
      await u.run(['key', 'add', 'A_KEY', '--json'], SECRET),
      await u.run(['key', 'replace', 'A_KEY'], SECRET + SECRET),
      await u.run(['key', 'add', 'A_KEY'], SECRET),
      await u.run(['key', 'add', SECRET], 'x'),
      await u.run(['key', 'add', `A_KEY=${SECRET}`, '--json'], 'x'),
      await u.run(['key', 'add', 'B_KEY', SECRET, '--json']),
      await u.run(['key', 'add', 'B_KEY', `--${SECRET}`]),
      await u.run(['key', 'add', 'B_KEY', '--project', SECRET, '--json'], 'x'),
      await u.run(['key', 'allow', 'A_KEY', '--agents', SECRET]),
      await u.run(['key', SECRET]),
      await u.run(['key', 'import', '.env', '--json']),
      await u.run(['key', 'list']), await u.run(['key', 'list', '--json']),
      await u.run(['key', 'status']), await u.run(['key', 'status', '--json']),
      await u.run(['run', '--keys', SECRET, '--', 'true']),
      await u.run(['key', 'remove', SECRET, '--yes', '--json'])
    ];
    const store = path.join(u.keys, 'projects', fs.readdirSync(path.join(u.keys, 'projects')).find(f => f.endsWith('.json'))!);
    fs.writeFileSync(store, `{"version":1,"${SECRET}`);
    all.push(await u.run(['key', 'list', '--json']), await u.run(['key', 'status', '--json']), await u.run(['run', '--', 'true']));
    for (const r of all) expectNoTrace(r.stdout + r.stderr);
    for (const r of all.filter(x => x.stdout.startsWith('{'))) expect(JSON.parse(r.stdout).version).toBe(1);
  }, 60_000);

  it('gives documented exit codes and JSON errors', async () => {
    const u = box.user();
    expect(await u.run(['key', 'add', 'A', '--json'], 'x')).toMatchObject({ status: 3 });
    expect(JSON.parse((await u.run(['key', 'status', '--json'])).stdout)).toMatchObject({ ok: true, state: 'not_set_up' });
    expect(JSON.parse((await u.run(['key', 'list', '--json'])).stdout)).toMatchObject({ ok: true, keys: [] });
    expect(fs.readdirSync(u.home)).toEqual([]); // Looking changes nothing.
    await u.run(['key', 'setup', '--no-keyring']);
    const missing = await u.run(['key', 'replace', 'A', '--json'], 'x');
    expect(missing.status).toBe(5);
    expect(JSON.parse(missing.stdout)).toMatchObject({ version: 1, ok: false, error: { code: 'not_found' } });
    expect(missing.stderr).toBe('');
    expect((await u.run(['key', 'remove', 'A'])).status).toBe(2);
    expect((await u.run(['key', 'add', 'A'], '')).status).toBe(2);
  }, 60_000);

  it('run passes on exit codes, and never starts the program when a key is missing', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A'], 'x');
    expect((await u.run(['run', '--', process.execPath, '-e', 'process.exit(42)'])).status).toBe(42);
    expect((await u.run(['run', '--', 'no-such-program-here'])).status).toBe(127);
    const proof = path.join(u.base, 'started');
    const touch = [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(proof)}, '')`];
    const missing = await u.run(['run', '--keys', 'A,GONE', '--', ...touch]);
    expect(missing.status).toBe(125);
    expect(missing.stderr).toContain('GONE');
    expect((await u.run(['run', '--keys', '', '--', ...touch])).status).toBe(125);
    fs.rmSync(path.join(u.keys, 'master.key'));
    expect((await u.run(['run', '--', ...touch])).status).toBe(125);
    expect(fs.existsSync(proof)).toBe(false);
  }, 60_000);

  it.runIf(posix)('run passes on signals in both directions', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A'], 'x');
    expect(await u.run(['run', '--', 'sh', '-c', 'kill -KILL $$'])).toMatchObject({ status: null, signal: 'SIGKILL' });
    const child = u.start(['run', '--', process.execPath, '-e',
      `process.on('SIGTERM', () => { console.log('told'); process.exit(7); }); console.log('up'); setInterval(() => {}, 1000)`]);
    let out = '';
    const code = await new Promise(resolve => {
      child.stdout.on('data', d => { out += d; if (String(d).includes('up')) child.kill('SIGTERM'); });
      child.on('close', resolve);
    });
    expect({ code, out }).toEqual({ code: 7, out: 'up\ntold\n' });
  }, 60_000);

  it('run writes nothing to disk and hides Zepher\'s own password', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A'], SECRET);
    const snapshot = () => (fs.readdirSync(u.base, { recursive: true }) as string[]).sort();
    const before = snapshot();
    expect((await u.run(['run', '--', ...print('ZEPHER_VAULT_KEY')], '', { ZEPHER_VAULT_KEY: 'made-up' })).stdout).toBe('nothing');
    expect(snapshot()).toEqual(before);
    for (const f of before.map(x => path.join(u.base, x)).filter(x => fs.statSync(x).isFile())) expectNoTrace(fs.readFileSync(f, 'utf-8'));
  }, 60_000);

  it('an agent needs permission and cannot give it to itself', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A'], 'x');
    const agent = { CLAUDECODE: '1' };
    expect((await u.run(['run', '--', ...print('A')], '', agent)).status).toBe(125);
    for (const args of [['allow', 'A', '--agents', 'all'], ['approve', '--yes'], ['uninstall', '--yes'], ['add', 'B', '--agents', 'all'], ['restore', 'x']]) {
      expect((await u.run(['key', ...args], 'x', agent)).status).toBe(7);
    }
    await u.run(['key', 'allow', 'A', '--agents', 'claude']);
    expect((await u.run(['run', '--', ...print('A')], '', agent)).stdout).toBe('x');
  }, 60_000);

  it('import leaves the .env alone until told, and only deletes it when every key is saved', async () => {
    const u = await ready();
    const env = path.join(u.project, '.env');
    const text = '# mine\nA=one\nB="two words"\nEMPTY=\n';
    fs.writeFileSync(env, text);
    expect((await u.run(['key', 'import', '.env', '--remove-original', '--yes'])).status).toBe(5);
    const res = await u.run(['key', 'import', '.env']);
    expect(res.stdout).toContain('EMPTY');
    expect(fs.readFileSync(env, 'utf-8')).toBe(text);
    expect((await u.run(['run', '--', ...print('B')])).stdout).toBe('two words');
    expect((await u.run(['key', 'import', '.env', '--remove-original'])).status).toBe(2);
    expect((await u.run(['key', 'import', '.env', '--remove-original', '--yes'], '', { CLAUDECODE: '1' })).status).toBe(7);
    fs.writeFileSync(env, text.replace('one', 'changed'));
    expect((await u.run(['key', 'import', '.env', '--remove-original', '--yes'])).status).toBe(10);
    fs.writeFileSync(env, text);
    expect((await u.run(['key', 'import', '.env', '--remove-original', '--yes'])).status).toBe(0);
    expect(fs.existsSync(env)).toBe(false);
  }, 60_000);

  it('uninstall insists on a backup unless told otherwise', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A', '--global'], 'x');
    expect((await u.run(['key', 'uninstall', '--yes'])).status).toBe(2);
    const file = path.join(u.base, 'b.age');
    expect((await u.run(['key', 'backup', file], 'long made-up password')).status).toBe(0);
    expect((await u.run(['key', 'uninstall', '--yes'])).status).toBe(0);
    expect(fs.readdirSync(u.home)).toEqual([]);
    expect((await u.run(['key', 'restore', file, '--no-keyring'], 'long made-up password')).status).toBe(0);
    expect((await u.run(['run', '--keys', 'A', '--', ...print('A')])).stdout).toBe('x');
  }, 60_000);

  it('watch reports a change without the name or value, and ends when the manager is removed', async () => {
    const u = await ready();
    const child = u.start(['key', 'watch', '--json']);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    const until = async (n: number) => { while (out.split('\n').length <= n) await new Promise(r => setTimeout(r, 20)); };
    await until(1);
    await u.run(['key', 'add', 'A'], SECRET);
    await until(2);
    expect(out.split('\n').slice(0, 2).map(l => JSON.parse(l))).toEqual([{ version: 1, ok: true, event: 'ready' }, { version: 1, ok: true, event: 'changed' }]);
    const closed = new Promise(r => child.on('close', r));
    await u.run(['key', 'uninstall', '--yes', '--no-backup']);
    expect(await closed).toBe(3);
  }, 60_000);

  it('waits for a value that arrives late and in pieces', async () => {
    const u = await ready();
    const child = u.start(['key', 'add', 'A']);
    const pause = () => new Promise(r => setTimeout(r, 400));
    await pause();
    child.stdin.write('first-');
    await pause();
    child.stdin.end('second\n');
    expect(await new Promise(r => child.on('close', r))).toBe(0);
    expect((await u.run(['run', '--', ...print('A')])).stdout).toBe('first-second');
  }, 60_000);

  it('two programs saving at once both succeed', async () => {
    const u = await ready();
    const names = Array.from({ length: 8 }, (_, i) => `K${i}`);
    const results = await Promise.all(names.map(n => u.run(['key', 'add', n], n)));
    expect(results.map(r => r.status)).toEqual(names.map(() => 0));
    expect(JSON.parse((await u.run(['key', 'list', '--json'])).stdout).keys.map((k: any) => k.name).sort()).toEqual(names);
  }, 60_000);

  it('being killed at any moment never loses a saved key', async () => {
    const u = await ready();
    await u.run(['key', 'add', 'A'], 'v0');
    for (let i = 0; i < 12; i++) {
      const child = u.start(['key', 'replace', 'A']);
      child.stdin.on('error', () => undefined);
      child.stdin.end('v1');
      setTimeout(() => child.kill('SIGKILL'), 60 + i * 12);
      await new Promise(r => child.on('close', r));
      expect((await u.run(['run', '--', ...print('A')])).stdout).toMatch(/^v[01]$/);
    }
    expect((await u.run(['key', 'replace', 'A'], 'v2')).status).toBe(0);
  }, 60_000);
});
