import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { makeSandbox, User } from './testing/sandbox.js';

let box: ReturnType<typeof makeSandbox>;
beforeAll(() => { box = makeSandbox(); }, 60_000);
afterAll(() => box.remove());

/** Two or more people sharing one project folder, each with their own home and key. */
const team = async (...names: string[]) => {
  const people = names.map(() => box.user());
  const project = people[0].project;
  const as = (u: User) => (args: string[], env = {}) => u.run(args, '', env, project);
  const ids: string[] = [];
  for (const u of people) {
    await u.run(['key', 'setup', '--no-keyring']);
    ids.push((await u.run(['key', 'id'])).stdout.trim());
  }
  const env = path.join(project, '.env');
  fs.writeFileSync(env, 'TOKEN=made-up-1\n');
  await as(people[0])(['vault', 'track', '.env']);
  expect((await as(people[0])(['vault', 'seal'], { ZEPHER_VAULT_KEY: 'old-shared-password' })).status).toBe(0);
  const canOpen = async (u: User) => {
    fs.rmSync(env, { force: true });
    return (await as(u)(['vault', 'unseal'])).status === 0 && fs.existsSync(env);
  };
  return { run: people.map(as), people, ids, project, env, canOpen, access: path.join(project, '.zepher', 'vault-access.json') };
};

describe.concurrent('vault members', () => {
  it('each opens with their own key, and removing one needs nothing from the others', async () => {
    const t = await team('ann', 'bob', 'eve');
    const [ann, bob, eve] = t.people;
    expect(t.ids[0]).toMatch(/^age1/);
    expect((await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1], '--me', 'ann'], { ZEPHER_VAULT_KEY: 'old-shared-password' })).status).toBe(0);
    expect(await t.canOpen(eve)).toBe(false);
    expect((await t.run[1](['vault', 'member', 'add', 'eve', t.ids[2]])).status).toBe(0);
    for (const u of [ann, bob, eve]) expect(await t.canOpen(u)).toBe(true);
    const oldAccess = fs.readFileSync(t.access, 'utf-8');

    expect((await t.run[0](['vault', 'member', 'remove', 'eve'])).status).toBe(0);
    expect(await t.canOpen(eve)).toBe(false);
    expect(await t.canOpen(bob)).toBe(true);
    const newAccess = fs.readFileSync(t.access, 'utf-8');
    fs.writeFileSync(t.access, oldAccess); // Eve kept the old member file: it must not open the new vault.
    expect(await t.canOpen(eve)).toBe(false);
    fs.writeFileSync(t.access, newAccess);

    expect(await t.canOpen(bob)).toBe(true);
    fs.writeFileSync(t.env, 'TOKEN=made-up-2\n');
    expect((await t.run[1](['vault', 'seal'])).status).toBe(0);
    expect(await t.canOpen(ann)).toBe(true);
    expect(fs.readFileSync(t.env, 'utf-8')).toBe('TOKEN=made-up-2\n');
    expect((await t.run[0](['vault', 'member', 'list'])).stdout).toMatch(/ann[\s\S]*bob/);
  }, 60_000);

  it('refuses mistakes and leaves the vault as it was', async () => {
    const t = await team('ann', 'bob');
    const pw = { ZEPHER_VAULT_KEY: 'old-shared-password' };
    expect((await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1]], { ZEPHER_VAULT_KEY: 'wrong' })).status).toBe(1);
    expect(fs.existsSync(t.access)).toBe(false);
    const secret = await t.run[0](['vault', 'member', 'add', 'bob', 'AGE-SECRET-KEY-1MADEUP'], pw);
    expect(secret.status).toBe(1);
    expect(secret.stderr).not.toContain('MADEUP');
    expect((await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1]], { ...pw, CLAUDECODE: '1' })).status).toBe(1);
    expect((await t.run[0](['vault', 'unseal'], pw)).status).toBe(0);
    await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1]], pw);
    expect((await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1]])).status).toBe(1);
    expect((await t.run[0](['vault', 'member', 'remove', 'owner'])).status).toBe(1);
    expect((await t.run[0](['vault', 'seal', '-p', 'x'])).status).toBe(1);
    expect((await t.run[0](['vault', 'reseal', '-p', 'x'])).status).toBe(1);
    fs.writeFileSync(t.access, '{"cut');
    expect((await t.run[0](['vault', 'seal'], pw)).status).toBe(1); // Never back to a password by itself.
  }, 60_000);

  it('finishes a removal that was cut off', async () => {
    const t = await team('ann', 'bob', 'eve');
    await t.run[0](['vault', 'member', 'add', 'bob', t.ids[1]], { ZEPHER_VAULT_KEY: 'old-shared-password' });
    await t.run[0](['vault', 'member', 'add', 'eve', t.ids[2]]);
    const vault = path.join(t.project, '.zepher');
    const before = path.join(t.people[0].base, 'before');
    fs.cpSync(vault, before, { recursive: true });
    const old = JSON.parse(fs.readFileSync(t.access, 'utf-8'));
    await t.run[0](['vault', 'member', 'remove', 'eve']);
    const after = JSON.parse(fs.readFileSync(t.access, 'utf-8'));
    expect(after.previous).toBeUndefined();
    // As a power cut leaves it: the new member file is there, the vault is still locked the old way.
    fs.rmSync(vault, { recursive: true });
    fs.cpSync(before, vault, { recursive: true });
    fs.writeFileSync(t.access, JSON.stringify({ ...after, previous: old.locked }));
    expect(await t.canOpen(t.people[1])).toBe(true);
    expect(JSON.parse(fs.readFileSync(t.access, 'utf-8')).previous).toBeUndefined();
    expect(await t.canOpen(t.people[0])).toBe(true);
    expect(await t.canOpen(t.people[2])).toBe(false);
  }, 60_000);
});
