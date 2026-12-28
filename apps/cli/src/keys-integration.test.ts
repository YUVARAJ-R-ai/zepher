import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { makeSandbox, User } from './testing/sandbox.js';

const SECRET = 'made-up-Value/4711+xyz';
const linux = process.platform === 'linux';
let box: ReturnType<typeof makeSandbox>;
let without: ReturnType<typeof makeSandbox>;
beforeAll(() => {
  box = makeSandbox();
  without = makeSandbox(['@zepher/keys']); // As if the keys package was not installed.
}, 60_000);
afterAll(() => { box.remove(); without.remove(); });

/** Stand-ins for busctl and secret-tool that keep one entry in a file. */
const fakeKeyring = (u: User) => {
  const dir = path.join(u.base, 'bin');
  const entry = path.join(u.base, 'entry');
  const locked = path.join(u.base, 'locked');
  const down = path.join(u.base, 'down');
  fs.mkdirSync(dir);
  const script = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script('busctl', `[ -e ${down} ] && exit 1; [ -e ${locked} ] && echo "b true" || echo "b false"`);
  script('gdbus', 'exit 1');
  script('secret-tool', `echo "$@" >> ${u.base}/calls; case $1 in store) cat > ${entry};; lookup) [ -e ${entry} ] && cat ${entry};; clear) rm -f ${entry};; esac`);
  return { env: { PATH: `${dir}:${process.env.PATH}` }, entry, locked, down, calls: path.join(u.base, 'calls') };
};

describe.concurrent('login keyring', () => {
  it.runIf(linux)('holds the main key, and nothing falls back to a file when it is locked, down or empty', async () => {
    const u = box.user();
    const k = fakeKeyring(u);
    expect(JSON.parse((await u.run(['key', 'setup', '--json'], '', k.env)).stdout)).toMatchObject({ created: true, holder: 'linux-keyring' });
    expect(fs.readFileSync(k.entry, 'utf-8')).toMatch(/^AGE-SECRET-KEY-1/);
    expect(fs.readFileSync(k.calls, 'utf-8')).not.toContain('AGE-SECRET-KEY'); // Not in the process list.
    expect((await u.run(['key', 'add', 'A'], 'x', k.env)).status).toBe(0);
    const state = async () => JSON.parse((await u.run(['key', 'status', '--json'], '', k.env)).stdout).state;
    expect(await state()).toBe('unlocked');

    fs.writeFileSync(k.locked, '');
    fs.rmSync(k.calls);
    expect(await state()).toBe('locked');
    expect((await u.run(['key', 'add', 'B'], 'x', k.env)).status).toBe(4);
    expect((await u.run(['run', '--', 'true'], '', k.env)).status).toBe(125);
    expect((await u.run(['key', 'uninstall', '--yes', '--no-backup'], '', k.env)).status).toBe(4);
    expect(fs.existsSync(k.calls)).toBe(false); // A locked keyring is never asked: that would open a window.
    fs.rmSync(k.locked);

    fs.writeFileSync(k.down, '');
    expect(await state()).toBe('keyring_unavailable');
    expect((await u.run(['key', 'add', 'B'], 'x', k.env)).status).toBe(11);
    fs.rmSync(k.down);

    fs.renameSync(k.entry, `${k.entry}.away`);
    expect(await state()).toBe('main_key_missing');
    expect((await u.run(['key', 'setup'], '', k.env)).status).toBe(5);
    fs.renameSync(`${k.entry}.away`, k.entry);
    expect(fs.existsSync(path.join(u.keys, 'master.key'))).toBe(false);

    expect((await u.run(['key', 'uninstall', '--yes', '--no-backup'], '', k.env)).status).toBe(0);
    expect(fs.existsSync(k.entry)).toBe(false);
  }, 60_000);

  it.runIf(linux)('setup uses a protected file when there is no keyring, and says so', async () => {
    const u = box.user();
    const k = fakeKeyring(u);
    fs.writeFileSync(k.down, '');
    expect((await u.run(['key', 'setup'], '', k.env)).stdout).toContain('protected file');
  }, 60_000);
});

describe.concurrent('agents (MCP)', () => {
  const connect = async (bin: string, u: User) => {
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [bin, 'mcp'], cwd: u.project, stderr: 'ignore',
      env: { ...process.env as Record<string, string>, HOME: u.home, USERPROFILE: u.home }
    }));
    const call = async (name: string, args: object = {}) => {
      const res = await client.callTool({ name, arguments: { projectRoot: u.project, ...args } });
      return { isError: Boolean(res.isError), text: (res.content as { text: string }[])[0].text };
    };
    return { client, call };
  };

  it('can see names and run a command, but never get a value', async () => {
    const u = box.user();
    await u.run(['key', 'setup', '--no-keyring']);
    await u.run(['key', 'add', 'A'], SECRET);
    const other = path.join(u.base, 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    await u.run(['key', 'add', 'OTHER_PROJECT_KEY'], 'x', {}, other);
    const { client, call } = await connect(box.bin, u);
    const proof = path.join(u.base, 'proof');
    const command = [process.execPath, '-e',
      `const v = process.env.A; require('fs').writeFileSync(${JSON.stringify(proof)}, String(v.length)); console.log(v, Buffer.from(v).toString('base64')); console.error(v); process.exit(3)`];

    const refused = await call('zepher_run_with_keys', { command });
    expect(refused).toMatchObject({ isError: true });
    expect(fs.existsSync(proof)).toBe(false);
    await u.run(['key', 'allow', 'A', '--agents', 'claude']);
    const ran = await call('zepher_run_with_keys', { command, keys: ['A'] });
    expect(JSON.parse(ran.text)).toMatchObject({ exitCode: 3, signal: null, timedOut: false });
    expect(fs.readFileSync(proof, 'utf-8')).toBe(String(SECRET.length));

    const list = await call('zepher_key_list');
    expect(JSON.parse(list.text)).toEqual([{ name: 'A', scope: 'project', ageDays: 0, agents: ['claude'] }]);
    const all = [refused, ran, list, await call('zepher_key_status'),
      await call('zepher_run_with_keys', { command: 'echo' }), await call('zepher_run_with_keys', { command: ['no-such-program'] }),
      await call('zepher_run_with_keys', { command, keys: [SECRET] }), await call('zepher_run_with_keys', { command, keys: ['NOPE'] })];
    for (const r of all) for (let i = 0; i + 6 <= SECRET.length; i++) expect(r.text).not.toContain(SECRET.slice(i, i + 6));
    expect(all.slice(4).every(r => r.isError)).toBe(true);
    await client.close();
  }, 60_000);

  it('memory, tasks and MCP keep working when the keys package is missing', async () => {
    const u = without.user();
    expect((await u.run(['task', 'create', 'still here'])).status).toBe(0);
    expect((await u.run(['remember', 'plain fact'])).status).toBe(0);
    const { client, call } = await connect(without.bin, u);
    expect((await call('zepher_task_list')).text).toContain('still-here');
    expect((await call('zepher_search_memory', { query: 'plain' })).text).toContain('plain fact');
    expect(await call('zepher_key_list')).toEqual({ isError: true, text: 'Error: Keys unavailable: the key manager could not be loaded.' });
    await client.close();
  }, 60_000);

  it('projects without keys get no new files', async () => {
    const u = box.user();
    const before = fs.readdirSync(u.project);
    await u.run(['key', 'list']);
    await u.run(['key', 'status']);
    await u.run(['run', '--', 'true']);
    expect(fs.readdirSync(u.project)).toEqual(before);
    expect(fs.readdirSync(u.home)).toEqual([]);
  }, 60_000);
});

describe('fake zepher for the panel', () => {
  const fake = (mode: string, args: string[], env = {}) =>
    spawnSync(path.resolve(__dirname, '../../../docs/os-rise/fake-zepher'), args, { encoding: 'utf-8', input: 'x', timeout: 2000, env: { ...process.env, FAKE_ZEPHER: mode, ...env } });
  /** Field names, all the way down, so the fake cannot drift from the real thing. */
  const shape = (v: any): any => Array.isArray(v) ? (v.length > 0 ? [shape(v[0])] : [])
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k])])) : null;

  it('has the same fields as the real command', async () => {
    const u = box.user();
    await u.run(['key', 'setup', '--no-keyring']);
    fs.writeFileSync(path.join(u.project, '.env'), 'API_KEY=x1\n');
    await u.run(['vault', 'track', '.env']);
    await u.run(['key', 'add', 'G', '--global', '--agents', 'claude'], 'x');
    await u.run(['key', 'add', 'A'], 'x');
    for (const f of [path.join(u.keys, 'global.json'), ...fs.readdirSync(path.join(u.keys, 'projects')).filter(x => x.endsWith('.json')).map(x => path.join(u.keys, 'projects', x))]) {
      fs.writeFileSync(f, fs.readFileSync(f, 'utf-8').replace(/"changedAt": "[^"]+"/g, '"changedAt": "2020-01-01T00:00:00.000Z"'));
    }
    for (const args of [['key', 'list', '--json'], ['key', 'status', '--json']]) {
      expect(shape(JSON.parse(fake('ok', args).stdout))).toEqual(shape(JSON.parse((await u.run(args)).stdout)));
    }
  }, 60_000);

  it.each(['ok', 'empty', 'not_set_up', 'locked', 'main_key_missing', 'keyring_unavailable', 'damaged', 'busy'])('%s gives readable JSON', mode => {
    for (const cmd of ['list', 'status']) expect(JSON.parse(fake(mode, ['key', cmd, '--json']).stdout)).toMatchObject({ version: 1, ok: true });
  });

  it.each([['old', 1], ['newer', 9], ['missing', 127], ['noout', 0], ['badjson', 0], ['wrongversion', 0]])('%s exits with %i', (mode, status) => {
    expect(fake(mode as string, ['key', 'status', '--json']).status).toBe(status);
  });

  it.each([['locked', 4], ['not_set_up', 3], ['busy', 8], ['damaged', 6], ['keyring_unavailable', 11], ['main_key_missing', 5], ['ok', 0]])('adding while %s exits with %i', (mode, status) => {
    expect(fake(mode as string, ['key', 'add', 'A', '--json']).status).toBe(status);
  });

  it('can crash and can hang', () => {
    expect(fake('crash', ['key', 'list', '--json']).signal).toBe('SIGSEGV');
    expect(fake('slow', ['key', 'list', '--json']).signal).toBe('SIGTERM'); // Ended by our own 2 second limit.
  });
});
